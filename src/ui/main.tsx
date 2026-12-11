import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import { lanes, type Card, type Lane, type Operation } from '../domain/board.ts';
import { clear, drop, getState, pending, persist, projectedLane, putState, type BoardView, type QueueItem } from './offline.ts';
import './style.css';

type User = { id: string; handle: string };
type Summary = { id: string; title: string; version: number; role: BoardView['role'] };
type Language = 'en'|'ar';
const copy = {
  en:{product:'Fieldboard', tagline:'A workspace that moves with your team', kicker:'COLLABORATIVE KANBAN', signIn:'Sign in', register:'Create account', handle:'Username', password:'Password', signOut:'Sign out', loading:'Loading workspace', boards:'Your boards', createBoard:'New board', boardName:'Board name', create:'Create', addCard:'Add card', cancel:'Cancel', save:'Save', edit:'Edit card', title:'Title', description:'Description', move:'Move to', online:'Connected', offline:'Offline', queued:'Queued changes', pending:'Waiting to sync', conflict:'An offline change conflicts with the server version', dismiss:'Keep server version', invite:'Add collaborator', role:'Role', viewer:'Viewer', editor:'Editor', owner:'Owner', empty:'Nothing here yet', err:'Could not complete the request. Check your connection or inputs.', unavailable:'Open this board online once before using it offline.', signOutBlocked:'Connect to the internet before signing out.', todo:'To do', doing:'In progress', done:'Done', select:'Select or create a board to get started.', synced:'Synced board version', accountHint:'Use at least 12 characters for a password.', syncNow:'Sync now', privacy:'An offline copy is kept only in this browser. Sign out to clear it.'},
  ar:{product:'Fieldboard', tagline:'مساحة عمل تواكب فريقك', kicker:'لوحة كانبان تشاركية', signIn:'تسجيل الدخول', register:'إنشاء حساب', handle:'اسم المستخدم', password:'كلمة المرور', signOut:'تسجيل الخروج', loading:'جارٍ تحميل مساحة العمل', boards:'لوحاتك', createBoard:'لوحة جديدة', boardName:'اسم اللوحة', create:'إنشاء', addCard:'إضافة بطاقة', cancel:'إلغاء', save:'حفظ', edit:'تحرير البطاقة', title:'العنوان', description:'الوصف', move:'نقل إلى', online:'متصل', offline:'غير متصل', queued:'تعديلات بانتظار المزامنة', pending:'بانتظار المزامنة', conflict:'تعديل دون اتصال يتعارض مع النسخة المحفوظة', dismiss:'الاحتفاظ بنسخة الخادم', invite:'إضافة متعاون', role:'الصلاحية', viewer:'مشاهد', editor:'محرر', owner:'مالك', empty:'لا توجد بطاقات هنا', err:'تعذر إتمام الطلب. تحقق من الاتصال أو المدخلات.', unavailable:'افتح اللوحة مرة واحدة أثناء الاتصال كي تعمل دون اتصال.', signOutBlocked:'اتصل بالإنترنت قبل تسجيل الخروج.', todo:'المهام القادمة', doing:'قيد التنفيذ', done:'مكتملة', select:'اختر لوحة أو أنشئ واحدة للبدء.', synced:'إصدار اللوحة المُزامن', accountHint:'استخدم 12 حرفاً على الأقل لكلمة المرور.', syncNow:'مزامنة الآن', privacy:'تُحفظ النسخة دون اتصال في هذا المتصفح فقط. سجّل الخروج لمسحها.'}
};
async function api<T>(path: string, data?: unknown): Promise<T> {
  const result = await fetch('/api'+path, data === undefined ? { cache:'no-store' } : { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
  if (!result.ok) throw Object.assign(new Error('Request failed'), { status:result.status });
  return result.status === 204 ? undefined as T : result.json() as Promise<T>;
}
const status = (error: unknown) => (error as {status?:number})?.status;

function App() {
  const [lang, setLang] = useState<Language>(() => localStorage.getItem('fieldboard-lang')==='ar'?'ar':'en');
  const [user, setUser] = useState<User|null|undefined>();
  const [authorize, setAuthorize] = useState<'login'|'register'>('login');
  const [boards, setBoards] = useState<Summary[]>([]);
  const [board, setBoard] = useState<BoardView>();
  const [selected, setSelected] = useState('');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [connected, setConnected] = useState(navigator.onLine);
  const [alert, setAlert] = useState<'err'|'unavailable'|'signOutBlocked'|''>('');
  const [editor, setEditor] = useState<{lane:Lane; card?:Card}>();
  const lock = useRef(false);
  const t = copy[lang];

  useEffect(()=>{document.documentElement.lang=lang; document.documentElement.dir=lang==='ar'?'rtl':'ltr'; localStorage.setItem('fieldboard-lang',lang);},[lang]);
  useEffect(()=>{
    void (async()=>{
      try { const actor=await api<User>('/session'); const old=await getState<User>('identity'); if (old && old.id!==actor.id) await clear(); await putState('identity',actor); setUser(actor); }
      catch(e) { if(status(e)===401){await clear();setUser(null);} else setUser(await getState<User>('identity')??null); }
    })().catch(()=>setUser(null));
    const on=()=>{setConnected(true);};const off=()=>{setConnected(false);};
    window.addEventListener('online',on);window.addEventListener('offline',off);
    return()=>{window.removeEventListener('online',on);window.removeEventListener('offline',off);};
  },[]);

  async function refreshBoards(actor:User) {
    let list:Summary[];
    try{list=await api('/boards');await putState(`lists:${actor.id}`,list);}
    catch(e){if(status(e)===401){await clear();setUser(null);return;} list=await getState<Summary[]>(`lists:${actor.id}`)??[];}
    setBoards(list); const last=await getState<string>(`selected:${actor.id}`);setSelected(current=>list.some(b=>b.id===current)?current:list.some(b=>b.id===last)?last!:list[0]?.id??'');
  }
  async function refreshBoard(actor:User, boardId:string) {
    try{const value=await api<BoardView>(`/boards/${boardId}`); await putState(`board:${actor.id}:${boardId}`,value);return value;}
    catch(e){ if(status(e)===401){await clear();setUser(null);return undefined;} if(status(e)===404)return undefined;
      return getState<BoardView>(`board:${actor.id}:${boardId}`); }
  }
  async function loadQueue(actor:User, boardId:string) { setQueue((await pending()).filter(v=>v.actorId===actor.id&&v.boardId===boardId)); }
  async function sync(actor:User, boardId:string) {
    if(lock.current||!navigator.onLine)return;
    lock.current=true;
    try{
      for(const item of await pending()){
        if(item.actorId!==actor.id||item.boardId!==boardId||item.conflict)continue;
        try{await api(`/boards/${boardId}/operations`,item.operation);await drop(item.id);}
        catch(e){if([400,404,409].includes(status(e)??0)){await persist({...item,conflict:true});break;}if(status(e)===401){await clear();setUser(null);}break;}
      }
      setBoard(await refreshBoard(actor,boardId));await loadQueue(actor,boardId);
    }catch{setAlert('err');}finally{lock.current=false;}
  }
  useEffect(()=>{if(user)void refreshBoards(user).catch(()=>setAlert('err'));},[user,connected]);
  useEffect(()=>{
    if(!user||!selected){setBoard(undefined);setQueue([]);return;}
    const actor=user, boardId=selected;let active=true;
    setAlert('');setEditor(undefined);setBoard(undefined);setQueue([]);
    void putState(`selected:${actor.id}`,boardId).catch(()=>setAlert('err'));
    const update=()=>{void refreshBoard(actor,boardId).then(value=>{if(active)setBoard(value);}).catch(()=>setAlert('err'));};
    update();void loadQueue(actor,boardId).catch(()=>setAlert('err'));
    if(connected)void sync(actor,boardId);
    const socket=io({transports:['websocket'],autoConnect:connected});
    socket.on('connect',()=>socket.emit('board:subscribe',boardId,(answer:{ok:boolean})=>{if(answer.ok)update();}));
    socket.on('board:changed',({boardId:changed}:{boardId:string})=>{if(changed===boardId)update();});
    return()=>{active=false;socket.disconnect();};
  },[user,selected,connected]);

  async function enqueue(operation:Operation) {
    if(!user||!board||board.role==='viewer')return;
    try{await persist({id:operation.id, boardId:board.id,actorId:user.id,operation,added:Date.now(),conflict:false});await loadQueue(user,board.id);void sync(user,board.id);}
    catch{setAlert('err');}
  }
  async function login(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();setAlert(''); const form=new FormData(e.currentTarget);
    try{const actor=await api<User>(`/session/${authorize}`,Object.fromEntries(form));const old=await getState<User>('identity');if(old&&old.id!==actor.id)await clear();await putState('identity',actor);setUser(actor);}
    catch{setAlert('err');}
  }
  async function logout(){try{await api('/session/logout',{});await clear();setUser(null);setBoards([]);setSelected('');}catch{setAlert('signOutBlocked');}}
  async function createBoard(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!user)return;const form=e.currentTarget;try{const n=await api<{id:string}>('/boards',Object.fromEntries(new FormData(form)));form.reset();await refreshBoards(user);setSelected(n.id);}catch{setAlert('err');}}
  async function invite(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!board)return;const form=e.currentTarget;try{await api(`/boards/${board.id}/members`,Object.fromEntries(new FormData(form)));form.reset();setAlert('');}catch{setAlert('err');}}
  async function saveCard(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!editor)return;const data=new FormData(e.currentTarget);const title=String(data.get('title')),description=String(data.get('description'));const edit=editor.card;await enqueue(edit?{id:crypto.randomUUID(),kind:'edit',cardId:edit.id,revision:edit.revision,title,description}:{id:crypto.randomUUID(),kind:'create',cardId:crypto.randomUUID(),lane:editor.lane,title,description});setEditor(undefined);}
  const move=(card:Card,lane:Lane)=>{if(card.lane!==lane)void enqueue({id:crypto.randomUUID(),kind:'move',cardId:card.id,lane,revision:card.revision});};
  const canEdit=board&&board.role!=='viewer';
  return <>
    <header className="top"><a className="brand" href="/">◈ {t.product}</a><div className="controls"><span className={`status ${connected?'good':''}`} role="status">{connected?t.online:t.offline}</span><button onClick={()=>setLang(lang==='en'?'ar':'en')} lang={lang==='en'?'ar':'en'}>{lang==='en'?'العربية':'English'}</button>{user&&<button onClick={()=>void logout()}>{t.signOut}</button>}</div></header>
    <main>
      {alert&&<p className="notice error" role="alert">{t[alert]}</p>}
      {user===undefined&&<div className="panel intro" role="status">{t.loading}…</div>}
      {user===null&&<section className="intro panel"><div><p className="eyebrow">{t.kicker}</p><h1>{t.tagline}</h1><p>{t.privacy}</p></div><form onSubmit={login}><h2>{authorize==='login'?t.signIn:t.register}</h2><label>{t.handle}<input name="handle" required minLength={3} maxLength={24} autoComplete="username" dir="ltr" /></label><label>{t.password}<input name="password" required type="password" minLength={12} maxLength={128} autoComplete={authorize==='login'?'current-password':'new-password'}/></label>{authorize==='register'&&<small>{t.accountHint}</small>}<button className="primary">{authorize==='login'?t.signIn:t.register}</button><button type="button" onClick={()=>setAuthorize(authorize==='login'?'register':'login')}>{authorize==='login'?t.register:t.signIn}</button></form></section>}
      {user&&<div className="workspace"><aside className="panel sidebar"><p className="eyebrow" dir="ltr">@{user.handle}</p><h2>{t.boards}</h2><nav aria-label={t.boards}>{boards.map(item=><button key={item.id} aria-current={item.id===selected?'page':undefined} onClick={()=>setSelected(item.id)}>{item.title}</button>)}</nav><form onSubmit={createBoard}><label>{t.createBoard}<input name="title" maxLength={120} required placeholder={t.boardName}/></label><button disabled={!connected} className="primary">{t.create}</button></form></aside>
      <section className="board">
      {!board&&<p className="panel notice">{selected?t.unavailable:t.select}</p>}
      {board&&<><div className="boardhead"><div><p className="eyebrow">{t[board.role]}</p><h1>{board.title}</h1><small>{t.synced}: {board.version}</small></div><div>{queue.length>0&&<p className="notice" role="status">{t.queued}: {queue.length} <button onClick={()=>void sync(user,board.id)} disabled={!connected}>{t.syncNow}</button></p>}</div></div>
      {board.role==='owner'&&<details className="panel invite"><summary>{t.invite}</summary><form onSubmit={invite}><label>{t.handle}<input name="handle" required maxLength={24}/></label><label>{t.role}<select name="role"><option value="editor">{t.editor}</option><option value="viewer">{t.viewer}</option></select></label><button disabled={!connected}>{t.invite}</button></form></details>}
      {queue.filter(q=>q.conflict).map(item=><p className="notice error" key={item.id} role="alert">{t.conflict} <button onClick={()=>void drop(item.id).then(()=>loadQueue(user,board.id))}>{t.dismiss}</button></p>)}
      <div className="columns">{lanes.map(lane=>{const cards=projectedLane(board.cards,queue,lane);return <section className="lane panel" key={lane} onDragOver={e=>{if(canEdit)e.preventDefault();}} onDrop={e=>{if(!canEdit)return;const id=e.dataTransfer.getData('text/plain');const c=lanes.flatMap(l=>projectedLane(board.cards,queue,l)).find(x=>x.id===id);if(c)move(c,lane);}}><div className="lanehead"><h2>{t[lane]}</h2><span>{cards.length}</span></div>{cards.length===0&&<p className="empty">{t.empty}</p>}{cards.map(card=><article className="card" draggable={!!canEdit} onDragStart={e=>e.dataTransfer.setData('text/plain',card.id)} key={card.id}><h3>{card.title}</h3>{card.description&&<p>{card.description}</p>}{queue.some(q=>!q.conflict&&q.operation.cardId===card.id)&&<small>{t.pending}</small>}{canEdit&&<div className="card-actions"><button onClick={()=>setEditor({lane,card})}>{t.edit}</button><label>{t.move}<select value={lane} onChange={e=>move(card,e.target.value as Lane)}>{lanes.map(l=><option key={l} value={l}>{t[l]}</option>)}</select></label></div>}</article>)}{canEdit&&<button className="add" onClick={()=>setEditor({lane})}>+ {t.addCard}</button>}</section>;})}</div></>}
      </section></div>}
      {editor&&<section role="dialog" aria-label={editor.card?t.edit:t.addCard} className="overlay"><form className="panel editor" onSubmit={saveCard}><h2>{editor.card?t.edit:t.addCard}</h2><label>{t.title}<input autoFocus name="title" required maxLength={120} defaultValue={editor.card?.title}/></label><label>{t.description}<textarea name="description" maxLength={2000} defaultValue={editor.card?.description}/></label><div className="controls"><button className="primary">{t.save}</button><button type="button" onClick={()=>setEditor(undefined)}>{t.cancel}</button></div></form></section>}
    </main>
  </>;
}
createRoot(document.querySelector('#root')!).render(<App/>);
if('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(()=>undefined);
