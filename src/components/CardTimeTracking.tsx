'use client';
import { useEffect, useState } from 'react';
import { Timer, Play, Square, Plus, X } from 'lucide-react';
import type { Board, TimeEntry } from '@/types';
import { useBoardContext } from '@/context/BoardContext';
import { useBoardRole } from '@/hooks/useBoardRole';
import {
  addTimeEntryAction, deleteTimeEntryAction, getTimeEntriesAction, startTimerAction, stopTimerAction,
} from '@/actions/boardActions';
import { formatElapsed, formatMinutes, isTempId, parseDuration } from '@/utils/time';
import styles from './CardExtras.module.css';

interface Props {
  board: Board;
  cardId: string;
  /** Planned effort, edited in the card form and saved with it */
  estimateMinutes: number;
  onEstimateChange: (minutes: number) => void;
}

export default function CardTimeTracking({ board, cardId, estimateMinutes, onEstimateChange }: Props) {
  const { dispatch, notifyError } = useBoardContext();
  const { canEdit, isAdmin, userId } = useBoardRole(board);
  const [fetched, setEntries] = useState<TimeEntry[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [logText, setLogText] = useState('');
  const [estimateText, setEstimateText] = useState(estimateMinutes ? formatMinutes(estimateMinutes) : '');
  const [busy, setBusy] = useState(false);
  const saved = !isTempId(cardId);
  const spent = board.cards[cardId]?.timeSpentMinutes ?? 0;
  const entries = saved ? fetched : [];

  useEffect(() => {
    if (!saved) return;
    let cancelled = false;
    getTimeEntriesAction(board.id, cardId)
      .then((list) => { if (!cancelled) setEntries(list); })
      .catch(() => { if (!cancelled) setEntries([]); });
    return () => { cancelled = true; };
  }, [board.id, cardId, saved]);

  const running = entries?.find((e) => !e.endedAt && e.userId === userId) ?? null;
  const othersRunning = entries?.filter((e) => !e.endedAt && e.userId !== userId) ?? [];

  // Tick once a second while my timer runs
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  function setTotal(total: number) {
    dispatch({ type: 'PATCH_CARD_LOCAL', boardId: board.id, cardId, patch: { timeSpentMinutes: total } });
  }

  async function reload() {
    setEntries(await getTimeEntriesAction(board.id, cardId));
  }

  async function start() {
    setBusy(true);
    try {
      await startTimerAction(board.id, cardId);
      await reload();
      setNow(Date.now());
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't start the timer.");
    } finally { setBusy(false); }
  }

  async function stop() {
    if (!running) return;
    setBusy(true);
    try {
      const { total } = await stopTimerAction(board.id, running.id);
      setTotal(total);
      await reload();
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't stop the timer.");
    } finally { setBusy(false); }
  }

  async function logTime() {
    const minutes = parseDuration(logText);
    if (!minutes) { notifyError('Enter time like 45m, 1h 30m or 1:30.'); return; }
    setBusy(true);
    try {
      const { total } = await addTimeEntryAction(board.id, cardId, minutes);
      setTotal(total);
      setLogText('');
      await reload();
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't log the time.");
    } finally { setBusy(false); }
  }

  async function removeEntry(entry: TimeEntry) {
    try {
      const { total } = await deleteTimeEntryAction(board.id, entry.id);
      setTotal(total);
      setEntries((list) => (list ?? []).filter((e) => e.id !== entry.id));
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't remove the entry.");
    }
  }

  function commitEstimate() {
    if (!estimateText.trim()) { onEstimateChange(0); return; }
    const minutes = parseDuration(estimateText);
    if (minutes === null) { notifyError('Enter an estimate like 3h or 1h 30m.'); return; }
    onEstimateChange(minutes);
    setEstimateText(minutes ? formatMinutes(minutes) : '');
  }

  const runningMs = running ? now - new Date(running.startedAt).getTime() : 0;
  const shownSpent = spent + Math.floor(runningMs / 60000);
  const percent = estimateMinutes > 0 ? Math.min(100, (shownSpent / estimateMinutes) * 100) : 0;
  const over = estimateMinutes > 0 && shownSpent > estimateMinutes;
  const finished = (entries ?? []).filter((e) => e.endedAt);

  if (!saved) return null;

  return (
    <div className={styles.section}>
      <div className={styles.sectionHead}>
        <span><Timer size={14} /> Time</span>
        <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}>
          {formatMinutes(shownSpent)}{estimateMinutes > 0 ? ` of ${formatMinutes(estimateMinutes)}` : ' logged'}
        </span>
      </div>

      {estimateMinutes > 0 && (
        <div className={styles.timeBar} role="progressbar" aria-label="Time used of estimate" aria-valuemin={0} aria-valuemax={estimateMinutes} aria-valuenow={shownSpent}>
          <div className={`${styles.timeBarFill} ${over ? styles.timeBarOver : ''}`} style={{ width: `${over ? 100 : percent}%` }} />
        </div>
      )}

      {canEdit && (
        <div className={styles.timeRow} style={{ marginBottom: 8 }}>
          {running ? (
            <>
              <span className={`${styles.timer} ${styles.timerRunning}`} aria-live="off">{formatElapsed(runningMs)}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={stop} disabled={busy}><Square size={12} /> Stop</button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost btn-sm" onClick={start} disabled={busy}><Play size={12} /> Start timer</button>
          )}
        </div>
      )}

      {canEdit && (
        <div className={styles.timeRow}>
          <input className={`input ${styles.smallInput}`} placeholder="e.g. 45m" value={logText} aria-label="Time to log"
            onChange={(e) => setLogText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); logTime(); } }} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={logTime} disabled={busy || !logText.trim()}><Plus size={12} /> Log</button>
          <span style={{ flex: 1 }} />
          <label className={styles.fileSub} htmlFor={`est-${cardId}`}>Estimate</label>
          <input id={`est-${cardId}`} className={`input ${styles.smallInput}`} placeholder="e.g. 3h" value={estimateText}
            onChange={(e) => setEstimateText(e.target.value)} onBlur={commitEstimate}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />
        </div>
      )}

      {othersRunning.length > 0 && (
        <p className={styles.muted}>{othersRunning.map((e) => e.user?.name || e.user?.username || 'Someone').join(', ')} {othersRunning.length === 1 ? 'is' : 'are'} tracking time on this now.</p>
      )}

      {finished.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary className={styles.fileSub} style={{ cursor: 'pointer' }}>{finished.length} entr{finished.length === 1 ? 'y' : 'ies'}</summary>
          <ul className={styles.entryList}>
            {finished.map((e) => (
              <li key={e.id} className={styles.entry}>
                <span>
                  {e.user?.name || e.user?.username || 'Someone'} · {new Date(e.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                  {e.note ? ` · ${e.note}` : ''}
                </span>
                <strong>{formatMinutes(e.minutes)}</strong>
                {canEdit && (e.userId === userId || isAdmin) && (
                  <button type="button" className={styles.iconBtn} onClick={() => removeEntry(e)} aria-label="Remove entry" title="Remove entry"><X size={12} /></button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
