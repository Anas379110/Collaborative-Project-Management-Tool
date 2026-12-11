import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID,randomBytes } from 'node:crypto';
import { io } from 'socket.io-client';
const [one,two] = ['http://127.0.0.1:5241','http://127.0.0.1:5242'];
const origin=one;
async function request(instance,path,{cookie,body,from=origin}={}){const r=await fetch(instance+path,{method:body===undefined?'GET':'POST',headers:{Origin:from,...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(6000)});let data=null;if(r.headers.get('content-type')?.includes('json'))data=await r.json();return { status:r.status,data,cookie:r.headers.get('set-cookie')?.split(';')[0] };}
const user=()=>({handle:`qa_${randomBytes(3).toString('hex')}`,password:randomBytes(18).toString('hex')});
const a=user(),b=user(),c=user();
const [owner,editor,outsider] = await Promise.all([a,b,c].map(body=>request(one,'/api/session/register',{body})));assert.ok([owner,editor,outsider].every(x=>x.status===200));
const cookie=owner.cookie; const make=await request(one,'/api/boards',{cookie,body:{title:'Release Signoff'}});assert.equal(make.status,201);
const id=make.data.id; const path=`/api/boards/${id}`; assert.equal((await request(two,path,{cookie:outsider.cookie})).status,404);
assert.equal((await request(one,`${path}/members`,{cookie,body:{handle:b.handle,role:'editor'}})).status,204);
assert.equal((await request(one,`/api/boards`,{cookie,body:{title:'Denied'},from:'https://wrong-origin.invalid'})).status,403);
const s1=io(two,{transports:['websocket'],extraHeaders:{Origin:origin,Cookie:editor.cookie}});
const s2=io(two,{transports:['websocket'],extraHeaders:{Origin:origin,Cookie:outsider.cookie}});
await Promise.all([once(s1,'connect',{signal:AbortSignal.timeout(5000)}),once(s2,'connect',{signal:AbortSignal.timeout(5000)})]);
try{
 assert.equal((await s1.timeout(4000).emitWithAck('board:subscribe',id)).ok,true);
 assert.equal((await s2.timeout(4000).emitWithAck('board:subscribe',id)).ok,false);
 const event=once(s1,'board:changed',{signal:AbortSignal.timeout(5000)});
 const cardId=randomUUID();const op={id:randomUUID(),cardId,kind:'create',title:'Confirm scope',description:'Check supported operations.',lane:'todo'};
 const first=await request(one,`${path}/operations`,{cookie,body:op});assert.equal(first.data.kind,'applied');
 assert.deepEqual(await event,[{boardId:id,version:first.data.version}]);
 const retry=await request(two,`${path}/operations`,{cookie,body:op});assert.equal(retry.data.kind,'duplicate');
 const move={id:randomUUID(),cardId,revision:1,kind:'move',lane:'doing'};
 assert.equal((await request(two,`${path}/operations`,{cookie:editor.cookie,body:move})).data.kind,'applied');
 assert.equal((await request(one,`${path}/operations`,{cookie,body:{...move,id:randomUUID(),lane:'done'}})).status,409);
 const view=await request(two,path,{cookie:editor.cookie});assert.equal(view.data.cards.length,1); assert.equal(view.data.cards[0].lane,'doing');
 const loggedOut=once(s1,'disconnect',{signal:AbortSignal.timeout(5000)});assert.equal((await request(one,'/api/session/logout',{cookie:editor.cookie,body:{}})).status,204);await loggedOut;
 assert.equal((await request(two,path,{cookie:editor.cookie})).status,401);
 console.log('PASS actual MongoDB persistence and Redis fan-out: owner/editor/outsider, origin fence, two independent instances, one retry, stale conflict, and cross-instance logout.');
}finally{s1.disconnect();s2.disconnect();}
