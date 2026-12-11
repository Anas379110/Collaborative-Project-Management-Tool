import type { Collection } from 'mongodb';
import type { Board } from '../domain/board.ts';
import type { BoardStore } from '../domain/board-store.ts';

export type StoredBoard = Omit<Board, 'id'> & { _id: string; title: string };
export class MongoBoardStore implements BoardStore {
  private readonly collection: Collection<StoredBoard>;
  constructor(collection: Collection<StoredBoard>) { this.collection = collection; }
  async load(id: string): Promise<Board | null> {
    const doc = await this.collection.findOne({ _id: id });
    return doc ? { id: doc._id, version: doc.version, members: doc.members, cards: doc.cards, receipts: doc.receipts } : null;
  }
  async compareAndSwap(next: Board, priorVersion: number): Promise<boolean> {
    return (await this.collection.updateOne({ _id: next.id, version: priorVersion },
      { $set: { version: next.version, cards: next.cards, receipts: next.receipts } })).matchedCount === 1;
  }
}
