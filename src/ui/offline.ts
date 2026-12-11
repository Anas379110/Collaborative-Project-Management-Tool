import type { Card, Lane, Operation } from '../domain/board.ts';
export type BoardView = { id: string; title: string; version: number; role: 'owner'|'editor'|'viewer'; cards: Card[] };
export type QueueItem = { id: string; boardId: string; actorId: string; operation: Operation; added: number; conflict: boolean };
const DB = 'fieldboard-local-v1';
const stores = ['state', 'queue'] as const;
type Store = typeof stores[number];
function open(): Promise<IDBDatabase> { return new Promise((yes, no) => { const r=indexedDB.open(DB, 1); r.onupgradeneeded=() => { for (const s of stores) r.result.createObjectStore(s); }; r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error); }); }
async function transact<T>(store: Store, mode: IDBTransactionMode, fn: (store: IDBObjectStore)=>IDBRequest<T>): Promise<T> {
  const db=await open(); try { return await new Promise((yes,no)=>{ const tx=db.transaction(store,mode); const req=fn(tx.objectStore(store)); tx.oncomplete=()=>yes(req.result); tx.onerror=()=>no(tx.error); tx.onabort=()=>no(tx.error); }); } finally { db.close(); }
}
export const getState = <T,>(key: string): Promise<T | undefined> => transact('state', 'readonly', (s)=>s.get(key));
export const putState = <T,>(key: string, value: T) => transact('state','readwrite',(s)=>s.put(value,key));
export const pending = async () => (await transact<QueueItem[]>('queue','readonly',(s)=>s.getAll())).sort((a,b)=>a.added-b.added);
export const persist = (item: QueueItem) => transact('queue','readwrite',(s)=>s.put(item,item.id));
export const drop = (key: string) => transact('queue','readwrite',(s)=>s.delete(key));
export const clear = async () => { for (const s of stores) await transact(s,'readwrite',(st)=>st.clear()); };
export const projectedLane = (cards: Card[], queue: QueueItem[], lane: Lane): Card[] => {
  const projected: Card[] = [...cards];
  for (const item of queue) {
    if (item.conflict) continue;
    const op = item.operation, at = projected.findIndex((card)=>card.id===op.cardId);
    if (op.kind==='create' && at<0) projected.push({id:op.cardId,title:op.title,description:op.description,lane:op.lane,revision:1});
    else if (at>=0 && op.kind!=='create' && projected[at].revision===op.revision) projected[at] = op.kind==='edit'
      ? {...projected[at],title:op.title,description:op.description,revision:op.revision+1}
      : {...projected[at],lane:op.lane,revision:op.revision+1};
  }
  return projected.filter((card)=>card.lane===lane);
};
