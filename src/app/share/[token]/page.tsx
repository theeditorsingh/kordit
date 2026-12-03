/**
 * Read-only public view of a board, opened from a share link (/share/<token>).
 * No sign-in needed. Shows columns and cards only: no members, assignees,
 * comments, attachments or activity. Revoking the link makes this a 404.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import styles from './share.module.css';

type Props = { params: Promise<{ token: string }> };

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

export const dynamic = 'force-dynamic';

async function loadBoard(token: string) {
  if (!TOKEN.test(token)) return null;
  return prisma.board.findUnique({
    where: { shareToken: token },
    select: {
      title: true,
      color: true,
      isArchived: true,
      columns: { select: { id: true, title: true, color: true }, orderBy: { order: 'asc' } },
      cards: {
        select: {
          id: true, columnId: true, title: true, description: true, priority: true, labels: true,
          checklist: true, dueDate: true, completedAt: true, coverColor: true,
        },
        orderBy: { order: 'asc' },
      },
    },
  });
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const board = await loadBoard((await params).token);
  return {
    title: board ? `${board.title} · Kordit` : 'Board not found · Kordit',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

const PRIORITY_LABEL: Record<string, string> = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' };

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export default async function SharedBoardPage({ params }: Props) {
  const board = await loadBoard((await params).token);
  if (!board || board.isArchived) notFound();

  const byColumn = new Map<string, typeof board.cards>();
  for (const card of board.cards) {
    const cards = byColumn.get(card.columnId) ?? [];
    cards.push(card);
    byColumn.set(card.columnId, cards);
  }

  return (
    <div className={styles.page}>
      <header className={styles.header} style={{ borderTopColor: board.color }}>
        <div>
          <h1 className={styles.title}>{board.title}</h1>
          <p className={styles.sub}>Read-only view shared from Kordit · {board.cards.length} card{board.cards.length === 1 ? '' : 's'}</p>
        </div>
        <Link href="/login" className={styles.cta}>Open Kordit</Link>
      </header>

      <main className={styles.columns}>
        {board.columns.map((col) => {
          const cards = byColumn.get(col.id) ?? [];
          return (
            <section key={col.id} className={styles.column} aria-label={col.title}>
              <h2 className={styles.columnTitle}>
                <span className={styles.dot} style={{ background: col.color }} />
                {col.title}
                <span className={styles.count}>{cards.length}</span>
              </h2>
              <ul className={styles.cards}>
                {cards.map((card) => {
                  const labels = list<{ name?: string; color?: string }>(card.labels).filter((l) => l?.name);
                  const checklist = list<{ done?: boolean }>(card.checklist);
                  const done = checklist.filter((i) => i?.done).length;
                  const overdue = card.dueDate && !card.completedAt && card.dueDate < new Date();
                  return (
                    <li key={card.id} className={`${styles.card} ${card.completedAt ? styles.completed : ''}`}>
                      {card.coverColor && /^#[0-9a-fA-F]{6}$/.test(card.coverColor) && (
                        <div className={styles.cover} style={{ background: card.coverColor }} />
                      )}
                      {labels.length > 0 && (
                        <div className={styles.labels}>
                          {labels.map((l, i) => (
                            <span key={i} className={styles.label} style={{ background: /^#[0-9a-fA-F]{3,8}$/.test(l.color ?? '') ? l.color : '#5e6c84' }}>{l.name}</span>
                          ))}
                        </div>
                      )}
                      <div className={styles.cardTitle}>{card.title}</div>
                      {card.description && (
                        <details className={styles.desc}>
                          <summary>Description</summary>
                          <p>{card.description.slice(0, 2000)}</p>
                        </details>
                      )}
                      <div className={styles.meta}>
                        {card.completedAt && <span className={styles.badgeDone}>Done</span>}
                        {PRIORITY_LABEL[card.priority] && <span className={`${styles.badge} ${styles[`p_${card.priority}`]}`}>{PRIORITY_LABEL[card.priority]}</span>}
                        {card.dueDate && (
                          <span className={`${styles.badge} ${overdue ? styles.overdue : ''}`}>
                            Due {card.dueDate.toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}
                          </span>
                        )}
                        {checklist.length > 0 && <span className={styles.badge}>{done}/{checklist.length}</span>}
                      </div>
                    </li>
                  );
                })}
                {cards.length === 0 && <li className={styles.empty}>No cards</li>}
              </ul>
            </section>
          );
        })}
      </main>
    </div>
  );
}
