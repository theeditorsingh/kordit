'use client';
import { useEffect, useRef, useState } from 'react';
import { Paperclip, Upload, Trash2, Download, ImageIcon, Loader2 } from 'lucide-react';
import type { Attachment, Board } from '@/types';
import { useBoardContext } from '@/context/BoardContext';
import { useBoardRole } from '@/hooks/useBoardRole';
import { useConfirm } from './ConfirmDialog';
import { isTempId } from '@/utils/time';
import styles from './CardExtras.module.css';

const MAX_BYTES = 4 * 1024 * 1024;
const INLINE_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function extension(name: string) {
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return ext.slice(0, 4) || 'file';
}

interface Props {
  board: Board;
  cardId: string;
  /** The cover currently chosen in the (unsaved) card form */
  coverImage: string;
  onSetCover: (url: string) => void;
}

export default function CardAttachments({ board, cardId, coverImage, onSetCover }: Props) {
  const { dispatch, notifyError } = useBoardContext();
  const { canEdit, isAdmin, userId } = useBoardRole(board);
  const confirm = useConfirm();
  const [fetched, setFiles] = useState<Attachment[] | null>(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Temporary cards (still being created) have no server id yet
  const saved = !isTempId(cardId);
  const files = saved ? fetched : [];

  useEffect(() => {
    if (!saved) return;
    let cancelled = false;
    fetch(`/api/cards/${encodeURIComponent(cardId)}/attachments`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => { if (!cancelled) setFiles(Array.isArray(list) ? list : []); })
      .catch(() => { if (!cancelled) setFiles([]); });
    return () => { cancelled = true; };
  }, [cardId, saved]);

  // Keep the paperclip count on the board in step
  function setCount(n: number) {
    dispatch({ type: 'PATCH_CARD_LOCAL', boardId: board.id, cardId, patch: { attachmentCount: n } });
  }

  async function upload(list: FileList | File[]) {
    setError('');
    const picked = Array.from(list);
    const tooBig = picked.filter((f) => f.size > MAX_BYTES);
    if (tooBig.length) setError(`${tooBig.map((f) => f.name).join(', ')}: files can be at most 4 MB.`);
    for (const file of picked.filter((f) => f.size <= MAX_BYTES)) {
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append('file', file);
        const res = await fetch(`/api/cards/${encodeURIComponent(cardId)}/attachments`, { method: 'POST', body: form });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Upload failed');
        setFiles((prev) => {
          const next = [body as Attachment, ...(prev ?? [])];
          setCount(next.length);
          return next;
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Upload failed');
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function remove(file: Attachment) {
    if (!(await confirm(`Remove "${file.name}" from this card?`, { title: 'Remove attachment', confirmLabel: 'Remove', danger: true }))) return;
    try {
      const res = await fetch(`/api/attachments/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
      setFiles((prev) => {
        const next = (prev ?? []).filter((f) => f.id !== file.id);
        setCount(next.length);
        return next;
      });
      if (coverImage === coverUrl(file.id)) onSetCover('');
    } catch (e) {
      notifyError(e instanceof Error ? e.message : "Couldn't remove the file.");
    }
  }

  const coverUrl = (id: string) => `/api/attachments/${id}?inline=1`;

  return (
    <div className={styles.section}>
      <div className={styles.sectionHead}>
        <span><Paperclip size={14} /> Attachments{files && files.length > 0 ? ` (${files.length})` : ''}</span>
        {canEdit && saved && (
          <button type="button" className={styles.linkBtn} onClick={() => inputRef.current?.click()} disabled={uploading > 0}>
            {uploading > 0 ? <Loader2 size={12} className={styles.spin} /> : <Upload size={12} />} {uploading > 0 ? 'Uploading…' : 'Add file'}
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = ''; }}
      />

      {files === null ? (
        <p className={styles.muted}>Loading…</p>
      ) : (
        <>
          {files.length > 0 && (
            <ul className={styles.fileList}>
              {files.map((file) => {
                const isImage = INLINE_IMAGES.includes(file.mimeType);
                const isCover = coverImage === coverUrl(file.id);
                return (
                  <li key={file.id} className={styles.fileItem}>
                    <span
                      className={styles.fileThumb}
                      style={isImage ? { backgroundImage: `url(${coverUrl(file.id)})` } : undefined}
                      aria-hidden="true"
                    >
                      {!isImage && extension(file.name)}
                    </span>
                    <span className={styles.fileMeta}>
                      <a
                        className={styles.fileName}
                        href={isImage ? coverUrl(file.id) : `/api/attachments/${file.id}`}
                        target={isImage ? '_blank' : undefined}
                        rel="noopener noreferrer"
                        title={file.name}
                      >
                        {file.name}
                      </a>
                      <span className={styles.fileSub}>
                        {formatBytes(file.size)} · {new Date(file.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                        {file.uploadedBy?.name ? ` · ${file.uploadedBy.name}` : ''}
                      </span>
                    </span>
                    <span className={styles.fileActions}>
                      {isImage && canEdit && (
                        <button
                          type="button"
                          className={`${styles.iconBtn} ${isCover ? styles.iconBtnOn : ''}`}
                          onClick={() => onSetCover(isCover ? '' : coverUrl(file.id))}
                          title={isCover ? 'Remove as cover' : 'Use as cover'}
                          aria-label={isCover ? `Remove ${file.name} as cover` : `Use ${file.name} as cover`}
                          aria-pressed={isCover}
                        >
                          <ImageIcon size={14} />
                        </button>
                      )}
                      <a className={styles.iconBtn} href={`/api/attachments/${file.id}`} title="Download" aria-label={`Download ${file.name}`}>
                        <Download size={14} />
                      </a>
                      {canEdit && (isAdmin || file.uploadedById === userId) && (
                        <button type="button" className={`${styles.iconBtn} ${styles.iconBtnDanger}`} onClick={() => remove(file)} title="Remove" aria-label={`Remove ${file.name}`}>
                          <Trash2 size={14} />
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {canEdit && saved && (
            <div
              className={`${styles.dropZone} ${dragOver ? styles.dropZoneActive : ''}`}
              onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
              }}
            >
              Drop files here, or use Add file. Up to 4 MB each.
            </div>
          )}
          {!saved && <p className={styles.muted}>Save the card first, then add files.</p>}
          {files.length === 0 && !canEdit && <p className={styles.muted}>No files.</p>}
        </>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
}
