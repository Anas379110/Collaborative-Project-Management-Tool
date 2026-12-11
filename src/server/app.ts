import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import express, { type Request } from 'express';
import { MongoClient } from 'mongodb';
import { createClient } from 'redis';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { z } from 'zod';
import { saveOperation } from '../domain/board-store.ts';
import { lanes } from '../domain/board.ts';
import { MongoBoardStore, type StoredBoard } from './mongo-store.ts';

const required = (key: string) => { const s = process.env[key]; if (!s) throw new Error(`Missing ${key}`); return s; };
const env = process.env.NODE_ENV ?? 'development';
const originUrl = new URL(required('PUBLIC_ORIGIN'));
if (!['http:', 'https:'].includes(originUrl.protocol) || originUrl.username || originUrl.password) throw new Error('Invalid public origin');
const origin = originUrl.origin;
const socketOrigin = `${originUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${originUrl.host}`;
if (env === 'production' && !origin.startsWith('https://')) throw new Error('Production origin must be HTTPS');
function mongoUrl() {
  if (process.env.MONGO_URL) return process.env.MONGO_URL;
  const host = required('MONGO_HOST');
  if (!/^[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?\.mongodb\.net$/i.test(host)) throw new Error('Expected an Atlas SRV hostname');
  const user = encodeURIComponent(required('MONGO_USER'));
  const password = encodeURIComponent(required('MONGO_PASSWORD'));
  return `mongodb+srv://${user}:${password}@${host}/?retryWrites=true&w=majority`;
}
const dbClient = new MongoClient(mongoUrl(), { serverSelectionTimeoutMS: 3500, maxPoolSize: 12 });
const db = dbClient.db(required('MONGO_DB'));
const transport = process.env.REALTIME_TRANSPORT ?? 'redis';
if (!['redis', 'single-instance'].includes(transport)) throw new Error('Invalid realtime transport');
const redis = transport === 'redis' ? createClient({ url: required('REDIS_URL') }) : null;
const sub = redis?.duplicate();
for (const c of [redis, sub]) c?.on('error', () => console.error('Redis connection error'));
await dbClient.connect();
if (redis && sub) await Promise.all([redis.connect(), sub.connect()]);

type User = { _id: string; handle: string; salt: string; verifier: string };
type Session = { _id: string; userId: string; expiresAt: Date };
const users = db.collection<User>('users');
const sessions = db.collection<Session>('sessions');
const boards = db.collection<StoredBoard>('boards');
const limits = db.collection<{_id:string; count:number; expiresAt:Date}>('rate_windows');
const store = new MongoBoardStore(boards);
await Promise.all([users.createIndex({ handle: 1 }, { unique: true }),
  sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }), boards.createIndex({ 'members.actorId': 1 }), limits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })]);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? '0'));
app.use((_req, res, next) => {
  res.set({ 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ${socketOrigin}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
  next();
});
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') !== origin) return res.sendStatus(403);
  next();
});
app.use(express.json({ limit: '16kb' }));
const server = createServer(app);
const io = new Server(server, { transports: ['websocket'], maxHttpBufferSize: 8192,
  allowRequest: (req, cb) => cb(null, req.headers.origin === origin),
  ...(redis && sub ? { adapter: createAdapter(redis, sub, { key: `collab:${required('MONGO_DB')}` }) } : {}) });
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const scryptAsync = promisify(scrypt);
const derive = async (password: string, salt: string) => (await scryptAsync(password, salt, 64)) as Buffer;
const cookieName = env === 'production' ? '__Host-collab' : 'collab';
const cookieOptions = { sameSite: 'strict' as const, path: '/', httpOnly: true, secure: env === 'production' };
const day = 86400_000;
const handle = z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,24}$/);
const auth = z.object({ handle, password: z.string().min(12).max(128) });
const id = z.string().uuid();
const title = z.string().trim().min(1).max(120);
const common = { id, cardId: id };
const operation = z.discriminatedUnion('kind', [z.object({ ...common, kind: z.literal('create'), title, description: z.string().max(2000), lane: z.enum(lanes) }),
  z.object({ ...common, kind: z.literal('edit'), title, description: z.string().max(2000), revision: z.number().int().positive() }),
  z.object({ ...common, kind: z.literal('move'), lane: z.enum(lanes), revision: z.number().int().positive() })]);
const tokenFrom = (cookies: string | undefined) => cookies?.split(/;\s*/).find((p) => p.startsWith(`${cookieName}=`))?.split('=')[1];
async function checkSession(cookies: string | undefined) {
  const token = tokenFrom(cookies);
  return token && /^[a-f0-9]{64}$/.test(token) ? sessions.findOne({ _id: hash(token), expiresAt: { $gt: new Date() } }) : null;
}
const sessionOf = (req: Request) => checkSession(req.headers.cookie);
const room = (boardId: string) => `board:${boardId}`;
const rateScript = "local n=redis.call('INCR', KEYS[1]); if n==1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return n";
async function rate(key: string, cap: number, window: number) {
  if (redis) return Number(await redis.eval(rateScript, { keys: [`collab:${required('MONGO_DB')}:rate:${hash(key)}`], arguments: [String(window)] })) <= cap;
  // Keep throttling persistent in single-instance mode without making it part of UI state.
  const bucket = Math.floor(Date.now() / (window * 1000));
  const query = { _id: `${hash(key)}:${bucket}` };
  const update = { $inc: {count:1}, $setOnInsert: {expiresAt:new Date((bucket+2)*window*1000)} };
  try { return (await limits.findOneAndUpdate(query, update, {upsert:true,returnDocument:'after'}))!.count <= cap; }
  catch(e) {
    if (typeof e !== 'object' || e === null || !('code' in e) || e.code !== 11000) throw e;
    return (await limits.findOneAndUpdate(query, update, {returnDocument:'after'}))!.count <= cap;
  }
}
function boardIdOf(req: Request) { return id.safeParse(req.params.boardId); }
app.get('/health', async (_req, res) => {
  try { await Promise.all([db.command({ ping: 1 }), redis?.ping()]); res.json({ status: 'ok', realtime: transport }); }
  catch { res.status(503).json({ status: 'unavailable' }); }
});
app.post('/api/session/:action', async (req, res) => {
  const action = req.params.action;
  if (action !== 'register' && action !== 'login' && action !== 'logout') return res.sendStatus(404);
  if (action === 'logout') {
    const session = await sessionOf(req);
    if (session) { await sessions.deleteOne({ _id: session._id }); io.in(`session:${session._id}`).disconnectSockets(true); }
    res.clearCookie(cookieName, cookieOptions); return res.sendStatus(204);
  }
  const props = auth.safeParse(req.body);
  if (!props.success) return res.sendStatus(400);
  const remote = req.ip ?? 'unknown';
  if (!(await rate(`auth:ip:${remote}`, 20, 900)) || !(await rate(`auth:handle:${props.data.handle}`, 10, 900))) {
    res.set('Retry-After', '900'); return res.sendStatus(429);
  }
  let user: User | null;
  if (action === 'register') {
    const salt = randomBytes(16).toString('hex');
    user = { _id: randomUUID(), handle: props.data.handle, salt, verifier: (await derive(props.data.password, salt)).toString('hex') };
    try { await users.insertOne(user); }
    catch (error) { if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) return res.sendStatus(409); throw error; }
  } else {
    user = await users.findOne({ handle: props.data.handle });
    const guess = await derive(props.data.password, user?.salt ?? '00000000000000000000000000000000');
    if (!user || !timingSafeEqual(guess, Buffer.from(user.verifier, 'hex'))) return res.sendStatus(401);
  }
  const previous = await sessionOf(req);
  if (previous) { await sessions.deleteOne({ _id: previous._id }); io.in(`session:${previous._id}`).disconnectSockets(true); }
  const token = randomBytes(32).toString('hex');
  await sessions.insertOne({ _id: hash(token), userId: user._id, expiresAt: new Date(Date.now() + day) });
  res.cookie(cookieName, token, { ...cookieOptions, maxAge: day }).json({ id: user._id, handle: user.handle });
});
app.get('/api/session', async (req, res) => {
  const session = await sessionOf(req);
  if (!session) return res.sendStatus(401);
  const user = await users.findOne({ _id: session.userId }, { projection: { handle: 1 } });
  user ? res.json({ id: user._id, handle: user.handle }) : res.sendStatus(401);
});
app.get('/api/boards', async (req, res) => {
  const session = await sessionOf(req);
  if (!session) return res.sendStatus(401);
  const docs = await boards.find({ 'members.actorId': session.userId }, { projection: { title: 1, version: 1, members: 1 } }).limit(50).toArray();
  res.json(docs.map((doc) => ({ id: doc._id, title: doc.title, version: doc.version, role: doc.members.find((m) => m.actorId === session.userId)?.role })));
});
app.post('/api/boards', async (req, res) => {
  const session = await sessionOf(req);
  if (!session) return res.sendStatus(401);
  if (!(await rate(`create:${session.userId}`, 15, 86400))) return res.sendStatus(429);
  const parsed = title.safeParse(req.body?.title);
  if (!parsed.success) return res.sendStatus(400);
  const _id = randomUUID();
  await boards.insertOne({ _id, title: parsed.data, version: 0, members: [{ actorId: session.userId, role: 'owner' }], cards: [], receipts: [] });
  res.status(201).json({ id: _id });
});
app.get('/api/boards/:boardId', async (req, res) => {
  const [session, target] = [await sessionOf(req), boardIdOf(req)];
  if (!session) return res.sendStatus(401);
  if (!target.success) return res.sendStatus(404);
  const board = await boards.findOne({ _id: target.data, 'members.actorId': session.userId }, { projection: { receipts: 0 } });
  return board ? res.json({ id: board._id, title: board.title, cards: board.cards, version: board.version,
    role: board.members.find((m) => m.actorId === session.userId)?.role }) : res.sendStatus(404);
});
app.post('/api/boards/:boardId/members', async (req, res) => {
  const [session, target] = [await sessionOf(req), boardIdOf(req)];
  if (!session) return res.sendStatus(401);
  if (!target.success) return res.sendStatus(404);
  if (!(await rate(`members:${session.userId}`, 35, 3600))) return res.sendStatus(429);
  if (!await boards.findOne({ _id: target.data, members: { $elemMatch: { actorId: session.userId, role: 'owner' } } }, { projection: { _id: 1 } })) return res.sendStatus(404);
  const parsed = z.object({ handle, role: z.enum(['editor', 'viewer']) }).safeParse(req.body);
  if (!parsed.success) return res.sendStatus(400);
  const invited = await users.findOne({ handle: parsed.data.handle }, { projection: { _id: 1 } });
  if (!invited) return res.sendStatus(404);
  const result = await boards.updateOne({ _id: target.data, $and: [
    { members: { $elemMatch: { actorId: session.userId, role: 'owner' } } },
    { 'members.actorId': { $ne: invited._id } }, { 'members.19': { $exists: false } }
  ] }, { $push: { members: { actorId: invited._id, role: parsed.data.role } }, $inc: { version: 1 } });
  res.sendStatus(result.modifiedCount ? 204 : 409);
});
app.post('/api/boards/:boardId/operations', async (req, res) => {
  const [session, target] = [await sessionOf(req), boardIdOf(req)];
  if (!session) return res.sendStatus(401);
  if (!target.success) return res.sendStatus(404);
  if (!(await rate(`mutate:${session.userId}`, 120, 60))) return res.sendStatus(429);
  const op = operation.safeParse(req.body);
  if (!op.success) return res.sendStatus(400);
  const result = await saveOperation(store, target.data, session.userId, op.data);
  if (result.kind === 'applied') io.to(room(target.data)).emit('board:changed', { boardId: target.data, version: result.version });
  const codes = { applied: 200, duplicate: 200, conflict: 409, forbidden: 404, invalid: 400, missing: 404, busy: 503 };
  res.status(codes[result.kind]).json(result.kind === 'forbidden' ? { kind: 'missing' } : result);
});
io.use(async (socket, next) => {
  try { const session = await checkSession(socket.request.headers.cookie); if (!session) return next(new Error('unauthorized')); socket.data.sessionId = session._id; next(); }
  catch { next(new Error('unavailable')); }
});
io.on('connection', async (socket) => {
  await socket.join(`session:${socket.data.sessionId}`);
  socket.on('board:subscribe', async (value: unknown, reply: unknown) => {
    if (typeof reply !== 'function') return;
    try {
      const parsed = id.safeParse(value);
      const session = await checkSession(socket.request.headers.cookie);
      if (!parsed.success || !session || !(await rate(`socket:${session.userId}`, 60, 60))) return reply({ ok: false });
      const board = await boards.findOne({ _id: parsed.data, 'members.actorId': session.userId }, { projection: { version: 1 } });
      if (!board) return reply({ ok: false });
      for (const prior of socket.rooms) if (prior.startsWith('board:')) await socket.leave(prior);
      await socket.join(room(parsed.data)); reply({ ok: true, version: board.version });
    } catch { reply({ ok: false }); }
  });
  const expiry = setTimeout(() => socket.disconnect(true), day);
  socket.on('disconnect', () => clearTimeout(expiry));
});
app.use(express.static(resolve('dist'), { setHeaders: (res, file) => { if (file.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache'); } }));
server.listen(Number(process.env.PORT ?? '8080'), process.env.HOST ?? '0.0.0.0', () => console.log('Collaborative PM ready'));
