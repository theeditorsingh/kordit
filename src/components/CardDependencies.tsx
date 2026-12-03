'use client';
import { useMemo, useState } from 'react';
import { GitBranch, Plus, X, Ban } from 'lucide-react';
import type { Board, CardRelation } from '@/types';
import { useBoardContext } from '@/context/BoardContext';
import { useBoardRole } from '@/hooks/useBoardRole';
import { addCardRelationAction, removeCardRelationAction } from '@/actions/boardActions';
import { cardLinks } from '@/utils/dependencies';
import { isTempId } from '@/utils/time';
import styles from './CardExtras.module.css';

type LinkKind = 'blocked_by' | 'blocks' | 'relates';

const KINDS: { value: LinkKind; label: string }[] = [
  { value: 'blocked_by', label: 'Is blocked by' },
  { value: 'blocks', label: 'Blocks' },
  { value: 'relates', label: 'Relates to' },
];

interface Props {
  board: Board;
  cardId: string;
  /** Close this card and open another */
  onOpenCard: (cardId: string) => void;
}

export default function CardDependencies({ board, cardId, onOpenCard }: Props) {
  const { dispatch, notifyError } = useBoardContext();
  const { canEdit } = useBoardRole(board);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<LinkKind>('blocked_by');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const links = cardLinks(board, cardId);
  const saved = !isTempId(cardId);
  const total = links.blockedBy.length + links.blocks.length + links.related.length;

  const linkedIds = new Set([...links.blockedBy, ...links.blocks, ...links.related].map((l) => l.card.id));
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(board.cards)
      .filter((c) => c.id !== cardId && !linkedIds.has(c.id) && !isTempId(c.id))
      .filter((c) => !q || c.title.toLowerCase().includes(q))
      .sort((a, b) => Number(!!a.completedAt) - Number(!!b.completedAt))
      .slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.cards, cardId, query, total]);

  const setRelations = (next: CardRelation[]) => dispatch({ type: 'UPDATE_BOARD', boardId: board.id, updates: { relations: next } });

  async function add(otherId: string) {
    setBusy(true);
    try {
      const [from, to, type] =
        kind === 'blocked_by' ? [otherId, cardId, 'blocks' as const] :
        kind === 'blocks' ? [cardId, otherId, 'blocks' as const] :
        [cardId, otherId, 'relates' as const];
      const relation = await addCardRelationAction(board.id, from, to, type);
      setRelations([...(board.relations ?? []), relation]);
      setQuery('');
      setAdding(false);
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't link the cards.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(relation: CardRelation) {
    const before = board.relations ?? [];
    setRelations(before.filter((r) => r.id !== relation.id));
    try { await removeCardRelationAction(board.id, relation.id); }
    catch { setRelations(before); notifyError("Couldn't remove the link."); }
  }

  if (!canEdit && total === 0) return null;

  const openBlockers = links.blockedBy.filter((l) => !l.card.completedAt);
  const columnOf = (id: string) => board.columns.find((c) => c.cardIds.includes(id));

  const group = (title: string, items: typeof links.blocks) => items.length > 0 && (
    <div className={styles.relGroup}>
      <div className={styles.relGroupTitle}>{title}</div>
      {items.map(({ relation, card }) => {
        const col = columnOf(card.id);
        return (
          <div key={relation.id} className={styles.relItem}>
            <span className={styles.statusDot} style={{ background: card.completedAt ? '#36B37E' : col?.color ?? '#8993A4' }} title={card.completedAt ? 'Completed' : col?.title} />
            <button type="button" className={`${styles.relTitle} ${card.completedAt ? styles.relDone : ''}`} onClick={() => onOpenCard(card.id)} title={`Open "${card.title}"`}>
              {card.title}
            </button>
            {canEdit && (
              <button type="button" className={styles.iconBtn} onClick={() => remove(relation)} aria-label={`Remove link to ${card.title}`} title="Remove link">
                <X size={12} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className={styles.section}>
      <div className={styles.sectionHead}>
        <span><GitBranch size={14} /> Dependencies</span>
        {canEdit && saved && !adding && (
          <button type="button" className={styles.linkBtn} onClick={() => setAdding(true)}><Plus size={12} /> Link card</button>
        )}
      </div>

      {openBlockers.length > 0 && (
        <div className={styles.blockedBanner} role="status">
          <Ban size={14} /> Blocked by {openBlockers.length} unfinished card{openBlockers.length === 1 ? '' : 's'}
        </div>
      )}
      {group('Blocked by', links.blockedBy)}
      {group('Blocks', links.blocks)}
      {group('Related', links.related)}
      {total === 0 && !adding && <p className={styles.muted}>Link cards that must happen in order, or that belong together.</p>}

      {adding && (
        <div className={styles.formStack}>
          <div style={{ display: 'flex', gap: 6 }}>
            <select className="input" style={{ fontSize: 13, padding: '5px 8px' }} value={kind} onChange={(e) => setKind(e.target.value as LinkKind)} aria-label="Link type">
              {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            <input className="input" style={{ flex: 1, fontSize: 13, padding: '5px 8px' }} placeholder="Find a card on this board…" value={query} autoFocus
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAdding(false); } }} aria-label="Find a card" />
            <button type="button" className={styles.iconBtn} onClick={() => setAdding(false)} aria-label="Cancel"><X size={14} /></button>
          </div>
          {candidates.length === 0 ? (
            <p className={styles.muted}>No matching cards.</p>
          ) : (
            <div role="listbox" aria-label="Cards">
              {candidates.map((c) => (
                <button key={c.id} type="button" role="option" aria-selected={false} disabled={busy} className={styles.relItem} style={{ width: '100%', cursor: 'pointer', textAlign: 'left' }} onClick={() => add(c.id)}>
                  <span className={styles.statusDot} style={{ background: c.completedAt ? '#36B37E' : columnOf(c.id)?.color ?? '#8993A4' }} />
                  <span className={`${c.completedAt ? styles.relDone : ''}`} style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</span>
                  <span className={styles.fileSub}>{columnOf(c.id)?.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
