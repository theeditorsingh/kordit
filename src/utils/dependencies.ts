import type { Board, Card, CardRelation } from '@/types';

export interface CardLinks {
  /** Cards that must be finished before this one */
  blockedBy: { relation: CardRelation; card: Card }[];
  /** Cards waiting on this one */
  blocks: { relation: CardRelation; card: Card }[];
  /** Plain links, either direction */
  related: { relation: CardRelation; card: Card }[];
}

/** A card's links, with the other card resolved (links to deleted cards are skipped). */
export function cardLinks(board: Board, cardId: string): CardLinks {
  const out: CardLinks = { blockedBy: [], blocks: [], related: [] };
  for (const relation of board.relations ?? []) {
    if (relation.type === 'blocks') {
      if (relation.toCardId === cardId && board.cards[relation.fromCardId]) out.blockedBy.push({ relation, card: board.cards[relation.fromCardId] });
      if (relation.fromCardId === cardId && board.cards[relation.toCardId]) out.blocks.push({ relation, card: board.cards[relation.toCardId] });
    } else if (relation.fromCardId === cardId || relation.toCardId === cardId) {
      const otherId = relation.fromCardId === cardId ? relation.toCardId : relation.fromCardId;
      if (board.cards[otherId]) out.related.push({ relation, card: board.cards[otherId] });
    }
  }
  return out;
}

/** Ids of the board's cards that are waiting on at least one unfinished card. */
export function blockedCardIds(board: Board): Set<string> {
  const blocked = new Set<string>();
  for (const r of board.relations ?? []) {
    if (r.type !== 'blocks') continue;
    const blocker = board.cards[r.fromCardId];
    if (blocker && !blocker.completedAt && board.cards[r.toCardId]) blocked.add(r.toCardId);
  }
  return blocked;
}

/** Number of unfinished cards blocking this one */
export function openBlockerCount(board: Board, cardId: string): number {
  return cardLinks(board, cardId).blockedBy.filter((l) => !l.card.completedAt).length;
}
