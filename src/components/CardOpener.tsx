'use client';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import type { Board } from '@/types';

const CardModal = dynamic(() => import('./CardModal'), { ssr: false });

/** Ask the board page to open a card (search results, dependencies, notifications). */
export function requestOpenCard(cardId: string) {
  window.dispatchEvent(new CustomEvent('kordit:open-card', { detail: { cardId } }));
}

/**
 * Opens a card from a link (?card=<id>) or a `kordit:open-card` event, whatever
 * view the board is in and whether or not the card is completed.
 * Rendered after mount with `key={board.id}`, so each board reads the link afresh.
 */
export default function CardOpener({ board }: { board: Board }) {
  const [cardId, setCardId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('card'));

  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ cardId?: string }>).detail?.cardId;
      if (id) setCardId(id);
    };
    window.addEventListener('kordit:open-card', onOpen);
    return () => window.removeEventListener('kordit:open-card', onOpen);
  }, []);

  const card = cardId ? board.cards[cardId] : undefined;
  const column = cardId ? board.columns.find((c) => c.cardIds.includes(cardId)) : undefined;
  if (!card || !column) return null;

  return (
    <CardModal
      key={card.id}
      card={card}
      board={board}
      columnId={column.id}
      onClose={() => {
        setCardId(null);
        const url = new URL(window.location.href);
        if (url.searchParams.has('card')) {
          url.searchParams.delete('card');
          window.history.replaceState(window.history.state, '', url);
        }
      }}
    />
  );
}
