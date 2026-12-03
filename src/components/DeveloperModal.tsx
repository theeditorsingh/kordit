'use client';
/**
 * "API & webhooks": personal API tokens for the REST API, and outgoing webhooks
 * for the open board (board admins only).
 */
import { useCallback, useEffect, useState } from 'react';
import { X, Copy, Check, Trash2, Plus, Send, Loader2, KeyRound, Webhook as WebhookIcon } from 'lucide-react';
import { useBoardContext } from '@/context/BoardContext';
import { useConfirm } from './ConfirmDialog';
import { useBoardRole } from '@/hooks/useBoardRole';
import type { Board } from '@/types';
import {
  createApiTokenAction, deleteApiTokenAction, listApiTokensAction,
  createWebhookAction, deleteWebhookAction, listWebhooksAction, testWebhookAction, updateWebhookAction,
} from '@/actions/developerActions';
import styles from './AppDialogs.module.css';

const EVENTS = ['card.created', 'card.updated', 'card.moved', 'card.completed', 'card.deleted', 'comment.added'];

interface TokenRow { id: string; name: string; prefix: string; lastUsedAt: Date | null; createdAt: Date }
interface HookRow { id: string; url: string; events: unknown; isActive: boolean; lastStatus: number | null; lastSentAt: Date | null }

function when(d: Date | string | null) {
  return d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
}

function errorText(e: unknown) {
  return e instanceof Error ? e.message : 'Something went wrong.';
}

function CopyBox({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={styles.secret}>
      <code aria-label={label}>{value}</code>
      <button
        className="btn btn-ghost btn-sm"
        onClick={async () => { await navigator.clipboard.writeText(value).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function TokensTab() {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  useEffect(() => {
    listApiTokensAction().then(setTokens).catch((e) => { setError(errorText(e)); setTokens([]); });
  }, []);

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const { token, ...row } = await createApiTokenAction(name);
      setTokens((t) => [row, ...(t ?? [])]);
      setFresh(token);
      setName('');
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  }

  async function remove(t: TokenRow) {
    if (!(await confirm(`Apps using “${t.name}” will stop working.`, { title: 'Delete token?', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deleteApiTokenAction(t.id);
      setTokens((list) => (list ?? []).filter((x) => x.id !== t.id));
    } catch (e) { setError(errorText(e)); }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <>
      <p className={styles.hint}>
        A token lets scripts and tools such as Zapier use Kordit as you, with your board roles. Keep it secret.
      </p>
      <div className={styles.inline}>
        <input className="input" placeholder="Token name, e.g. Zapier" value={name} maxLength={60}
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <button className="btn btn-primary" onClick={create} disabled={!name.trim() || busy}>
          {busy ? <Loader2 size={14} className={styles.spin} /> : <Plus size={14} />} Create token
        </button>
      </div>
      {fresh && (
        <>
          <p className={styles.hint}><strong>Copy this token now.</strong> It will not be shown again.</p>
          <CopyBox value={fresh} label="New API token" />
        </>
      )}
      {error && <div className={styles.error} role="alert">{error}</div>}
      {tokens === null ? <Loader2 size={18} className={styles.spin} /> : tokens.length === 0 ? (
        <p className={styles.hint}>No tokens yet.</p>
      ) : tokens.map((t) => (
        <div className={styles.row} key={t.id}>
          <KeyRound size={16} style={{ color: 'var(--text-muted)' }} />
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>{t.name}</span>
            <span className={styles.rowDetail}>{t.prefix}… · created {when(t.createdAt)} · last used {when(t.lastUsedAt)}</span>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={() => remove(t)} aria-label={`Delete token ${t.name}`} title="Delete"><Trash2 size={15} /></button>
        </div>
      ))}
      <div className={styles.section}>Example</div>
      <pre className={styles.pre}>{`curl ${origin}/api/v1/boards \\
  -H "Authorization: Bearer kdt_…"`}</pre>
      <p className={styles.hint}>
        Endpoints: <code>GET /api/v1/boards</code>, <code>GET /api/v1/boards/:id</code>, <code>POST /api/v1/cards</code>,
        {' '}<code>GET/PATCH/DELETE /api/v1/cards/:id</code>. Up to 600 requests an hour.
      </p>
    </>
  );
}

function WebhooksTab({ board }: { board: Board }) {
  const { isAdmin } = useBoardRole(board);
  const [hooks, setHooks] = useState<HookRow[] | null>(null);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();

  const load = useCallback(() => {
    listWebhooksAction(board.id).then(setHooks).catch((e) => { setError(errorText(e)); setHooks([]); });
  }, [board.id]);

  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  if (!isAdmin) return <p className={styles.hint}>Only board admins can manage webhooks for “{board.title}”.</p>;

  async function create() {
    if (!url.trim() || busy) return;
    setBusy('create'); setError('');
    try {
      const { secret, ...row } = await createWebhookAction(board.id, url.trim(), events);
      setHooks((h) => [...(h ?? []), row]);
      setFresh(secret);
      setUrl(''); setEvents([]);
    } catch (e) { setError(errorText(e)); }
    setBusy(null);
  }

  async function toggle(h: HookRow) {
    try {
      const row = await updateWebhookAction(board.id, h.id, { isActive: !h.isActive });
      if (row) setHooks((list) => (list ?? []).map((x) => (x.id === h.id ? row : x)));
    } catch (e) { setError(errorText(e)); }
  }

  async function test(h: HookRow) {
    setBusy(h.id); setError('');
    try {
      await testWebhookAction(board.id, h.id);
      load();
    } catch (e) { setError(errorText(e)); }
    setBusy(null);
  }

  async function remove(h: HookRow) {
    if (!(await confirm(h.url, { title: 'Delete webhook?', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await deleteWebhookAction(board.id, h.id);
      setHooks((list) => (list ?? []).filter((x) => x.id !== h.id));
    } catch (e) { setError(errorText(e)); }
  }

  return (
    <>
      <p className={styles.hint}>
        Kordit sends a signed POST to your HTTPS address when cards on “{board.title}” change.
        Check the <code>X-Kordit-Signature</code> header (HMAC-SHA256 of <code>timestamp.body</code> with your secret).
      </p>
      <div className={styles.inline}>
        <input className="input" type="url" placeholder="https://example.com/hooks/kordit" value={url}
          onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <button className="btn btn-primary" onClick={create} disabled={!url.trim() || busy === 'create'}>
          {busy === 'create' ? <Loader2 size={14} className={styles.spin} /> : <Plus size={14} />} Add webhook
        </button>
      </div>
      <div className={styles.events} role="group" aria-label="Events to send">
        {EVENTS.map((ev) => (
          <label key={ev}>
            <input type="checkbox" checked={events.includes(ev)}
              onChange={(e) => setEvents((cur) => (e.target.checked ? [...cur, ev] : cur.filter((x) => x !== ev)))} />
            {ev}
          </label>
        ))}
        <span>{events.length === 0 ? '(none ticked = all events)' : ''}</span>
      </div>
      {fresh && (
        <>
          <p className={styles.hint}><strong>Copy the signing secret now.</strong> It will not be shown again.</p>
          <CopyBox value={fresh} label="Webhook signing secret" />
        </>
      )}
      {error && <div className={styles.error} role="alert">{error}</div>}
      {hooks === null ? <Loader2 size={18} className={styles.spin} /> : hooks.length === 0 ? (
        <p className={styles.hint}>No webhooks on this board yet.</p>
      ) : hooks.map((h) => {
        const ev = Array.isArray(h.events) && h.events.length ? (h.events as string[]).join(', ') : 'all events';
        const ok = h.lastStatus !== null && h.lastStatus >= 200 && h.lastStatus < 300;
        return (
          <div className={styles.row} key={h.id} style={{ opacity: h.isActive ? 1 : 0.6 }}>
            <WebhookIcon size={16} style={{ color: 'var(--text-muted)' }} />
            <div className={styles.rowMain}>
              <span className={styles.rowTitle} title={h.url}>{h.url}</span>
              <span className={styles.rowDetail}>{ev} · last sent {when(h.lastSentAt)}</span>
            </div>
            {h.lastStatus !== null && (
              <span className={`${styles.status} ${ok ? styles.statusOk : styles.statusBad}`} title="Last response status">
                {h.lastStatus === 0 ? 'no reply' : h.lastStatus}
              </span>
            )}
            <button className="btn btn-ghost btn-sm" onClick={() => toggle(h)} title={h.isActive ? 'Pause' : 'Resume'}>
              {h.isActive ? 'Pause' : 'Resume'}
            </button>
            <button className="btn btn-ghost btn-icon" onClick={() => test(h)} disabled={busy === h.id} aria-label="Send a test delivery" title="Send test">
              {busy === h.id ? <Loader2 size={15} className={styles.spin} /> : <Send size={15} />}
            </button>
            <button className="btn btn-ghost btn-icon" onClick={() => remove(h)} aria-label="Delete webhook" title="Delete"><Trash2 size={15} /></button>
          </div>
        );
      })}
    </>
  );
}

export default function DeveloperModal({ onClose }: { onClose: () => void }) {
  const { activeBoard } = useBoardContext();
  const [tab, setTab] = useState<'tokens' | 'webhooks'>('tokens');

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal-box ${styles.box}`} style={{ maxWidth: 640 }} role="dialog" aria-modal="true" aria-labelledby="dev-title"
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <div className={styles.header}>
          <h2 id="dev-title">API &amp; webhooks</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className={styles.tabs} role="tablist">
          <button role="tab" aria-selected={tab === 'tokens'} className={`${styles.tab} ${tab === 'tokens' ? styles.tabActive : ''}`} onClick={() => setTab('tokens')}>API tokens</button>
          <button role="tab" aria-selected={tab === 'webhooks'} className={`${styles.tab} ${tab === 'webhooks' ? styles.tabActive : ''}`} onClick={() => setTab('webhooks')}>Webhooks</button>
        </div>
        <div className={styles.body}>
          {tab === 'tokens' ? <TokensTab /> : activeBoard ? <WebhooksTab board={activeBoard} /> : (
            <p className={styles.hint}>Open a board first: webhooks belong to a board.</p>
          )}
        </div>
      </div>
    </div>
  );
}
