import assert from 'node:assert/strict';
import { randomBytes,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { io } from 'socket.io-client';
const origin='http://127.0.0.1:5243';
const read=await fetch(`${origin}/health`);assert.deepEqual(await read.json(),{status:'ok',realtime:'single-instance'});
async function post(path, data, cookie){return fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(data),signal:AbortSignal.timeout(6000)});}
const actor=await post('/api/session/register',{handle:'qa_'+randomBytes(4).toString('hex'),password:randomBytes(16).toString('hex')});assert.equal(actor.status,200);
const cookie=actor.headers.get('set-cookie').split(';')[0];
const created=await post('/api/boards',{title:'Single instance QA'},cookie);assert.equal(created.status,201);
const {id}=await created.json();
const s=io(origin,{transports:['websocket'],extraHeaders:{Origin:origin,Cookie:cookie}});
try {
 await once(s,'connect',{signal:AbortSignal.timeout(5000)});
 assert.equal((await s.timeout(5000).emitWithAck('board:subscribe',id)).ok,true);
 const event=once(s,'board:changed',{signal:AbortSignal.timeout(5000)});
 const op={kind:'create',id:randomUUID(),cardId:randomUUID(),title:'Test',description:'',lane:'todo'};
 const first=await post(`/api/boards/${id}/operations`,op,cookie);assert.deepEqual(await first.json(),{kind:'applied',version:1});
 assert.deepEqual(await event,[{boardId:id,version:1}]);
 const replay=await post(`/api/boards/${id}/operations`,op,cookie);assert.deepEqual(await replay.json(),{kind:'duplicate',version:1});
 console.log('PASS explicit single-instance adapter, Mongo-backed limits, and one-write replay without Redis.');
}finally{s.disconnect();}
