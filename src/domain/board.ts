export const lanes = ['todo', 'doing', 'done'] as const;
export type Lane = (typeof lanes)[number];
export type BoardRole = 'owner' | 'editor' | 'viewer';

export type Card = Readonly<{
  id: string;
  title: string;
  description: string;
  lane: Lane;
  revision: number;
}>;

type Receipt = Readonly<{ id: string; actorId: string; version: number }>;
export type Board = Readonly<{
  id: string;
  version: number;
  members: ReadonlyArray<Readonly<{ actorId: string; role: BoardRole }>>;
  cards: ReadonlyArray<Card>;
  receipts: ReadonlyArray<Receipt>;
}>;

type Target = { id: string; cardId: string };
export type Operation =
  | (Target & { kind: 'create'; title: string; description: string; lane: Lane })
  | (Target & { kind: 'edit'; title: string; description: string; revision: number })
  | (Target & { kind: 'move'; lane: Lane; revision: number });

export type ApplyResult =
  | { kind: 'applied'; board: Board }
  | { kind: 'duplicate'; version: number }
  | { kind: 'conflict'; currentRevision: number }
  | { kind: 'forbidden' | 'invalid' | 'missing' };

const idFormat = /^[A-Za-z0-9_-]{12,80}$/;
const receiptWindow = 200;
const maxCards = 300;

function validText(title: unknown, description: unknown): boolean {
  return typeof title === 'string' && title.trim().length > 0 && title.length <= 120 &&
    typeof description === 'string' && description.length <= 2000;
}

export function applyOperation(board: Board, actorId: string, operation: Operation): ApplyResult {
  const role = board.members.find((member) => member.actorId === actorId)?.role;
  if (role !== 'owner' && role !== 'editor') return { kind: 'forbidden' };
  if (!operation || typeof operation.id !== 'string' || !idFormat.test(operation.id) ||
      typeof operation.cardId !== 'string' || !idFormat.test(operation.cardId) ||
      !['create', 'edit', 'move'].includes(operation.kind)) return { kind: 'invalid' };
  if (operation.kind !== 'move' && !validText(operation.title, operation.description)) return { kind: 'invalid' };
  if (operation.kind !== 'edit' && !lanes.includes(operation.lane)) return { kind: 'invalid' };
  if (operation.kind !== 'create' && (!Number.isSafeInteger(operation.revision) || operation.revision < 1)) {
    return { kind: 'invalid' };
  }
  const receipt = board.receipts.find((entry) => entry.actorId === actorId && entry.id === operation.id);
  if (receipt) return { kind: 'duplicate', version: receipt.version };
  const card = board.cards.find((item) => item.id === operation.cardId);
  let next: Card;
  if (operation.kind === 'create') {
    if (card) return { kind: 'conflict', currentRevision: card.revision };
    if (board.cards.length >= maxCards) return { kind: 'invalid' };
    next = { id: operation.cardId, title: operation.title.trim(), description: operation.description,
      lane: operation.lane, revision: 1 };
  } else {
    if (!card) return { kind: 'missing' };
    if (card.revision !== operation.revision) return { kind: 'conflict', currentRevision: card.revision };
    next = operation.kind === 'edit'
      ? { ...card, title: operation.title.trim(), description: operation.description, revision: card.revision + 1 }
      : { ...card, lane: operation.lane, revision: card.revision + 1 };
  }
  const version = board.version + 1;
  return { kind: 'applied', board: { ...board, version,
    cards: card ? board.cards.map((entry) => entry.id === card.id ? next : entry) : [...board.cards, next],
    receipts: [...board.receipts.slice(1 - receiptWindow), { id: operation.id, actorId, version }],
  } };
}
