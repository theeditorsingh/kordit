'use client';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import dynamic from 'next/dynamic';
import { CalendarRange, ChevronDown, ChevronRight, LocateFixed, Ban } from 'lucide-react';
import type { Board, Card } from '@/types';
import { useBoardContext } from '@/context/BoardContext';
import { useBoardRole } from '@/hooks/useBoardRole';
import { cardMatchesSearch } from '@/utils/search';
import { blockedCardIds } from '@/utils/dependencies';
import { addDays, cardSpan, daysBetween, draggedDates, startOfDay } from '@/utils/timeline';
import styles from './TimelineView.module.css';

const CardModal = dynamic(() => import('./CardModal'), { ssr: false });

type Zoom = 'day' | 'week' | 'month';
const DAY_WIDTH: Record<Zoom, number> = { day: 44, week: 18, month: 6 };
const PRIORITY_COLORS: Record<string, string> = { urgent: '#FF5630', high: '#FF991F', medium: '#0052CC', low: '#36B37E' };

interface Props { board: Board; search: string; cardFilter?: (card: Card) => boolean; }

interface Drag {
  cardId: string;
  mode: 'move' | 'start' | 'end';
  startX: number;
  delta: number;
  moved: boolean;
}

export default function TimelineView({ board, search, cardFilter }: Props) {
  const { updateCard } = useBoardContext();
  const { canEdit } = useBoardRole(board);
  const [zoom, setZoom] = useState<Zoom>('week');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [openCard, setOpenCard] = useState<{ card: Card; columnId: string } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [showUnscheduled, setShowUnscheduled] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dayWidth = DAY_WIDTH[zoom];
  const today = startOfDay(new Date());

  const visible = (card: Card) => cardMatchesSearch(card, search) && (!cardFilter || cardFilter(card));
  const blocked = useMemo(() => blockedCardIds(board), [board]);

  // Rows: one group per column, cards in column order
  const groups = board.columns.map((col) => ({
    column: col,
    cards: col.cardIds.map((id) => board.cards[id]).filter((c): c is Card => !!c && visible(c)),
  }));
  const scheduled = groups.flatMap((g) => g.cards.filter((c) => cardSpan(c)));
  const unscheduled = groups.flatMap((g) => g.cards.filter((c) => !cardSpan(c)).map((card) => ({ card, columnId: g.column.id })));

  // Visible range: a little before the earliest card (or today) to a little after the latest.
  // Recomputed only when card dates, the zoom or the day change.
  const scheduleKey = scheduled.map((c) => `${c.id}${c.startDate}${c.dueDate}`).join('|');
  const todayMs = today.getTime();
  const range = useMemo(() => {
    let min = addDays(today, -7);
    let max = addDays(today, 35);
    for (const c of scheduled) {
      const s = cardSpan(c)!;
      if (s.start < min) min = s.start;
      if (s.end > max) max = s.end;
    }
    const pad = zoom === 'month' ? 30 : zoom === 'week' ? 14 : 4;
    const start = addDays(min, -pad);
    // Start on a Monday so week lines line up
    const monday = addDays(start, -((start.getDay() + 6) % 7));
    return { start: monday, days: daysBetween(monday, addDays(max, pad)) + 1 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleKey, zoom, todayMs]);

  // Open scrolled to today
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, daysBetween(range.start, today) * dayWidth - el.clientWidth / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, board.id]);

  function scrollToToday() {
    const el = scrollRef.current;
    if (el) el.scrollTo({ left: Math.max(0, daysBetween(range.start, today) * dayWidth - el.clientWidth / 3), behavior: 'smooth' });
  }

  // Header: months on top, then days or week numbers
  const days = Array.from({ length: range.days }, (_, i) => addDays(range.start, i));
  const months: { label: string; from: number; span: number }[] = [];
  days.forEach((d, i) => {
    const label = d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (months.length && months[months.length - 1].label === label) months[months.length - 1].span++;
    else months.push({ label, from: i, span: 1 });
  });

  // ── Dragging ─────────────────────────────────────────────────────────────
  function beginDrag(e: ReactPointerEvent, cardId: string, mode: Drag['mode']) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!canEdit) {
      // Read-only: a press just opens the card
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ cardId, mode, startX: e.clientX, delta: 0, moved: false });
  }

  function onPointerMove(e: ReactPointerEvent) {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const delta = Math.round(dx / dayWidth);
    if (delta !== drag.delta || (!drag.moved && Math.abs(dx) > 4)) {
      setDrag({ ...drag, delta, moved: drag.moved || Math.abs(dx) > 4 });
    }
  }

  function endDrag(card: Card, columnId: string) {
    if (!drag) { setOpenCard({ card, columnId }); return; }
    const finished = drag;
    setDrag(null);
    if (!finished.moved) { setOpenCard({ card, columnId }); return; }
    const next = draggedDates(card, finished.mode, finished.delta);
    if (!next) return;
    const patch: Partial<Card> = {};
    if (next.startDate !== (card.startDate ?? null)) patch.startDate = next.startDate;
    if (next.dueDate !== (card.dueDate ?? null)) patch.dueDate = next.dueDate;
    if (Object.keys(patch).length) updateCard(board.id, { ...card, ...patch }, patch);
  }

  function spanFor(card: Card) {
    const span = cardSpan(card)!;
    if (drag?.cardId !== card.id || !drag.moved) return span;
    const dates = draggedDates(card, drag.mode, drag.delta);
    return dates ? cardSpan({ startDate: dates.startDate, dueDate: dates.dueDate }) ?? span : span;
  }

  const width = range.days * dayWidth;
  const todayLeft = daysBetween(range.start, today) * dayWidth;

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <div className={styles.zoom} role="group" aria-label="Zoom">
          {(['day', 'week', 'month'] as Zoom[]).map((z) => (
            <button key={z} type="button" className={`${styles.zoomBtn} ${zoom === z ? styles.zoomOn : ''}`} aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {z === 'day' ? 'Days' : z === 'week' ? 'Weeks' : 'Months'}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={scrollToToday}><LocateFixed size={14} /> Today</button>
        <span className={styles.hint}>
          {canEdit ? 'Drag a bar to move it, or its ends to change dates.' : 'Read-only.'} Cards need a start or due date to appear.
        </span>
      </div>

      <div className={styles.scroller} ref={scrollRef}>
        <div className={styles.grid} style={{ width: `calc(${width}px + var(--name-w))` }}>
          {/* Header */}
          <div className={styles.headRow}>
            <div className={styles.nameHead}>Card</div>
            <div className={styles.timeHead} style={{ width }}>
              <div className={styles.monthRow}>
                {months.map((m) => (
                  <div key={m.from} className={styles.month} style={{ left: m.from * dayWidth, width: m.span * dayWidth }}>
                    <span>{m.label}</span>
                  </div>
                ))}
              </div>
              <div className={styles.dayRow}>
                {days.map((d, i) => {
                  const isMonday = d.getDay() === 1;
                  const label = zoom === 'day' ? String(d.getDate()) : zoom === 'week' && isMonday ? String(d.getDate()) : '';
                  return (
                    <div key={i} className={`${styles.day} ${d.getDay() === 0 || d.getDay() === 6 ? styles.weekend : ''} ${isMonday ? styles.weekStart : ''}`} style={{ width: dayWidth }}>
                      {label}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Body */}
          <div className={styles.body}>
            <div className={styles.todayLine} style={{ left: `calc(var(--name-w) + ${todayLeft + dayWidth / 2}px)` }} aria-hidden="true" />
            {groups.map(({ column, cards }) => {
              const rows = cards.filter((c) => cardSpan(c));
              const isCollapsed = collapsed.has(column.id);
              return (
                <div key={column.id}>
                  <button
                    type="button"
                    className={styles.groupRow}
                    onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(column.id)) n.delete(column.id); else n.add(column.id); return n; })}
                    aria-expanded={!isCollapsed}
                  >
                    {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    <span className={styles.groupDot} style={{ background: column.color }} />
                    {column.title}
                    <span className={styles.groupCount}>{rows.length}</span>
                  </button>
                  {!isCollapsed && rows.map((card) => {
                    const span = spanFor(card);
                    const left = daysBetween(range.start, span.start) * dayWidth;
                    const barWidth = (daysBetween(span.start, span.end) + 1) * dayWidth;
                    const color = card.completedAt ? '#8993A4' : PRIORITY_COLORS[card.priority] ?? column.color;
                    const isBlocked = blocked.has(card.id);
                    return (
                      <div key={card.id} className={styles.row}>
                        <button type="button" className={`${styles.name} ${card.completedAt ? styles.nameDone : ''}`} onClick={() => setOpenCard({ card, columnId: column.id })} title={card.title}>
                          {isBlocked && <Ban size={12} className={styles.blockedIcon} aria-label="Blocked" />}
                          {card.title}
                        </button>
                        <div className={styles.lane} style={{ width }}>
                          <div
                            className={`${styles.bar} ${isBlocked ? styles.barBlocked : ''} ${drag?.cardId === card.id && drag.moved ? styles.barDragging : ''} ${canEdit ? '' : styles.barReadOnly}`}
                            style={{ left, width: Math.max(barWidth, 6), background: color }}
                            onPointerDown={(e) => beginDrag(e, card.id, 'move')}
                            onPointerMove={onPointerMove}
                            onPointerUp={() => endDrag(card, column.id)}
                            onPointerCancel={() => setDrag(null)}
                            role="button"
                            tabIndex={0}
                            aria-label={`${card.title}: ${span.start.toLocaleDateString()} to ${span.end.toLocaleDateString()}`}
                            onKeyDown={(e) => { if (e.key === 'Enter') setOpenCard({ card, columnId: column.id }); }}
                            title={`${card.title}\n${span.start.toLocaleDateString()} – ${span.end.toLocaleDateString()}`}
                          >
                            {canEdit && <span className={`${styles.handle} ${styles.handleStart}`} onPointerDown={(e) => beginDrag(e, card.id, 'start')} onPointerMove={onPointerMove} onPointerUp={(e) => { e.stopPropagation(); endDrag(card, column.id); }} aria-hidden="true" />}
                            {barWidth >= 60 && <span className={styles.barLabel}>{card.title}</span>}
                            {canEdit && <span className={`${styles.handle} ${styles.handleEnd}`} onPointerDown={(e) => beginDrag(e, card.id, 'end')} onPointerMove={onPointerMove} onPointerUp={(e) => { e.stopPropagation(); endDrag(card, column.id); }} aria-hidden="true" />}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {scheduled.length === 0 && (
              <div className={styles.empty}>
                <CalendarRange size={28} />
                <p>No cards with dates yet. Give cards a start or due date to plan them here.</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {unscheduled.length > 0 && (
        <div className={styles.unscheduled}>
          <button type="button" className={styles.unscheduledToggle} onClick={() => setShowUnscheduled((v) => !v)} aria-expanded={showUnscheduled}>
            {showUnscheduled ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {unscheduled.length} card{unscheduled.length === 1 ? '' : 's'} without dates
          </button>
          {showUnscheduled && (
            <div className={styles.unscheduledList}>
              {unscheduled.map(({ card, columnId }) => (
                <button key={card.id} type="button" className={styles.chip} onClick={() => setOpenCard({ card, columnId })}>{card.title}</button>
              ))}
            </div>
          )}
        </div>
      )}

      {openCard && (
        <CardModal
          card={board.cards[openCard.card.id] ?? openCard.card}
          board={board}
          columnId={openCard.columnId}
          onClose={() => setOpenCard(null)}
        />
      )}
    </div>
  );
}
