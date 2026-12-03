'use client';
/**
 * Import a board from a Trello JSON export, a CSV file or a Kordit JSON export.
 * The file is read and checked in the browser first, so the person sees what will
 * be created before anything is sent.
 */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { X, Upload, Loader2, FileUp } from 'lucide-react';
import { useBoardContext } from '@/context/BoardContext';
import { importBoardAction } from '@/actions/boardActions';
import { IMPORT_LIMITS, countImportedCards, parseImportFile, type ImportedBoard } from '@/utils/importExport';
import styles from './AppDialogs.module.css';

const MAX_FILE_BYTES = 10 * 1024 * 1024;

export default function ImportBoardModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { data: session } = useSession();
  const { syncNow, notifyInfo } = useBoardContext();
  const inputRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<ImportedBoard | null>(null);
  const [fileName, setFileName] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  async function readFile(file: File | undefined) {
    if (!file) return;
    setError('');
    setParsed(null);
    if (file.size > MAX_FILE_BYTES) { setError('That file is larger than 10 MB.'); return; }
    try {
      const board = parseImportFile(file.name, await file.text());
      if (board.columns.length === 0) {
        setError('No columns were found in that file.');
        return;
      }
      setParsed(board);
      setFileName(file.name);
      setTitle(board.title);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That file could not be read.');
    }
  }

  async function runImport() {
    if (!parsed || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await importBoardAction({ ...parsed, title: title.trim() || parsed.title });
      await syncNow();
      notifyInfo(`Imported ${result.cards} card${result.cards === 1 ? '' : 's'}.`);
      onClose();
      if (session?.user?.username) router.push(`/${session.user.username}/${result.slug}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The import failed.');
      setBusy(false);
    }
  }

  const total = parsed ? countImportedCards(parsed) : 0;
  const shownColumns = parsed ? parsed.columns.slice(0, IMPORT_LIMITS.columns) : [];
  const trimmed = parsed && (parsed.columns.length > IMPORT_LIMITS.columns || total > IMPORT_LIMITS.totalCards);

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className={`modal-box ${styles.box}`} role="dialog" aria-modal="true" aria-labelledby="import-title"
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
        <div className={styles.header}>
          <h2 id="import-title">Import a board</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close" disabled={busy}><X size={18} /></button>
        </div>
        <div className={styles.body}>
          <p className={styles.hint}>
            Choose a <strong>Trello</strong> JSON export (Board menu → Print, export and share → Export as JSON),
            a <strong>CSV</strong> file with a header row (Title, Column, Description, Priority, Due, Labels…),
            or a <strong>Kordit</strong> JSON export. A new board is created; nothing existing is changed.
          </p>

          <div
            className={`${styles.drop} ${dragging ? styles.dropActive : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); readFile(e.dataTransfer.files[0]); }}
          >
            <FileUp size={24} />
            <span>{fileName ? `Selected: ${fileName} — choose another` : 'Drop a file here, or click to choose'}</span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>.json or .csv, up to 10 MB</span>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".json,.csv,application/json,text/csv"
            hidden
            onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ''; }}
          />

          {error && <div className={styles.error} role="alert">{error}</div>}

          {parsed && (
            <>
              <label className={styles.label}>
                Board name
                <input className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <div className={styles.preview} aria-label="What will be imported">
                {shownColumns.map((col, i) => (
                  <div className={styles.previewRow} key={i}>
                    <span className={styles.dot} style={{ background: col.color || '#0052CC' }} />
                    <span>{col.title || 'Untitled'}</span>
                    <span className={styles.previewCount}>{col.cards.length} card{col.cards.length === 1 ? '' : 's'}</span>
                  </div>
                ))}
              </div>
              <p className={styles.hint}>
                {shownColumns.length} column{shownColumns.length === 1 ? '' : 's'}, {Math.min(total, IMPORT_LIMITS.totalCards)} card{total === 1 ? '' : 's'}.
                {trimmed && ` Only the first ${IMPORT_LIMITS.columns} columns and ${IMPORT_LIMITS.totalCards.toLocaleString()} cards are imported.`}
                {' '}Members, comments and attachments are not imported.
              </p>
            </>
          )}

          <div className={styles.actions}>
            <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn btn-primary" onClick={runImport} disabled={!parsed || busy}>
              {busy ? <Loader2 size={14} className={styles.spin} /> : <Upload size={14} />}
              {busy ? 'Importing…' : 'Import board'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
