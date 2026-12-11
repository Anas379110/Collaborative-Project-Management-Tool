import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOperation, type Board, type Operation } from '../src/domain/board.ts';

const blank: Board = { id: 'board-identifier', version: 0, cards: [], receipts: [],
  members: [{ actorId: 'owner', role: 'owner' }, { actorId: 'editor', role: 'editor' }, { actorId: 'reader', role: 'viewer' }] };
const create: Operation = { kind: 'create', id: 'create-unique-01', cardId: 'card-stable-id', title: ' Test card ', description: '', lane: 'todo' };
const move: Operation = { kind: 'move', id: 'move-unique-0001', cardId: create.cardId, lane: 'doing', revision: 1 };
function apply(board: Board, actor: string, op: Operation): Board {
  const result = applyOperation(board, actor, op);
  if (result.kind !== 'applied') assert.fail(`expected applied, got ${result.kind}`);
  return result.board;
}

test('owner creates a trimmed card; editor moves it without mutating the original snapshot', () => {
  const first = apply(blank, 'owner', create);
  const second = apply(first, 'editor', move);
  assert.deepEqual([first.version, first.cards[0].title, first.cards[0].lane], [1, 'Test card', 'todo']);
  assert.deepEqual([second.version, second.cards[0].revision, second.cards[0].lane], [2, 2, 'doing']);
  assert.deepEqual(blank.cards, []);
});

test('reconnection replay of an acknowledged operation is a no-op', () => {
  const state = apply(apply(blank, 'owner', create), 'editor', move);
  assert.deepEqual(applyOperation(state, 'editor', move), { kind: 'duplicate', version: 2 });
});

test('stale offline edit reports the current revision without overwriting a remote edit', () => {
  const state = apply(apply(blank, 'owner', create), 'editor', move);
  assert.deepEqual(applyOperation(state, 'owner', { kind: 'edit', id: 'offline-edit-123', cardId: create.cardId,
    title: 'offline title', description: '', revision: 1 }), { kind: 'conflict', currentRevision: 2 });
  assert.equal(state.cards[0].title, 'Test card');
});

test('nonmembers and viewers cannot mutate or receive deduplication receipts', () => {
  const state = apply(blank, 'owner', create);
  for (const actor of ['stranger', 'reader']) assert.deepEqual(applyOperation(state, actor, create), { kind: 'forbidden' });
});

test('bad inputs fail before a write; missing cards do not create new records', () => {
  for (const bad of [{ ...create, title: ' ' }, { ...create, description: 'x'.repeat(2001) },
    { ...create, id: '__' }, { ...move, revision: NaN }]) {
    assert.deepEqual(applyOperation(blank, 'owner', bad), { kind: 'invalid' });
  }
  assert.deepEqual(applyOperation(blank, 'owner', move), { kind: 'missing' });
});

import { saveOperation, type BoardStore } from '../src/domain/board-store.ts';

class ConcurrentFixture implements BoardStore {
  private value: Board = blank;
  async load(id: string): Promise<Board | null> { return id === this.value.id ? this.value : null; }
  async compareAndSwap(next: Board, expected: number): Promise<boolean> {
    if (this.value.version !== expected) return false;
    this.value = next;
    return true;
  }
}

test('concurrent retry of the same operation writes exactly once', async () => {
  const store = new ConcurrentFixture();
  const results = await Promise.all(Array.from({ length: 2 }, () => saveOperation(store, blank.id, 'owner', create)));
  assert.deepEqual(results.map((result) => result.kind).sort(), ['applied', 'duplicate']);
  assert.equal((await store.load(blank.id))?.version, 1);
});

test('optimistic concurrency retains both independent edits', async () => {
  const store = new ConcurrentFixture();
  const another = { ...create, id: 'another-edit-001', cardId: 'another-card-001' };
  const changed = await Promise.all([saveOperation(store, blank.id, 'owner', create), saveOperation(store, blank.id, 'editor', another)]);
  assert.ok(changed.every((result) => result.kind === 'applied'));
  assert.equal((await store.load(blank.id))?.cards.length, 2);
});

test('routes using the store can hide whether a board exists from nonmembers', async () => {
  const store = new ConcurrentFixture();
  const [exists, missing] = await Promise.all([
    saveOperation(store, blank.id, 'outsider', create), saveOperation(store, 'missing-board', 'outsider', create),
  ]);
  assert.deepEqual(exists, { kind: 'forbidden' });
  assert.deepEqual(exists, missing);
});
