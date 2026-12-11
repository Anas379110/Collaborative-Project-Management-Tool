import { applyOperation, type ApplyResult, type Board, type Operation } from './board.ts';

export interface BoardStore {
  load(id: string): Promise<Board | null>;
  compareAndSwap(next: Board, priorVersion: number): Promise<boolean>;
}

export type SavedMutation =
  | { kind: 'applied'; version: number }
  | Exclude<ApplyResult, { kind: 'applied' }>
  | { kind: 'busy' };

export async function saveOperation(store: BoardStore, boardId: string, actorId: string,
    operation: Operation): Promise<SavedMutation> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await store.load(boardId);
    // Do not expose whether an arbitrary unauthenticated board ID exists.
    if (!current || !current.members.some((member) => member.actorId === actorId)) return { kind: 'forbidden' };
    const candidate = applyOperation(current, actorId, operation);
    if (candidate.kind !== 'applied') return candidate;
    if (await store.compareAndSwap(candidate.board, current.version)) return { kind: 'applied', version: candidate.board.version };
  }
  return { kind: 'busy' };
}
