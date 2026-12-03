'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  Search, LayoutGrid, Table2, Calendar, GanttChart, Home, ListChecks, Inbox, Moon, Sun, Upload,
  FileJson, FileSpreadsheet, KeyRound, MessageSquare, SquareKanban, CornerDownLeft, CheckCircle2, Loader2, MonitorDown,
} from 'lucide-react';
import { useInstallPrompt } from '@/utils/installPrompt';
import { useBoardContext } from '@/context/BoardContext';
import { useTheme } from '@/context/ThemeContext';
import { requestOpenCard } from './CardOpener';
import { openAppDialog } from './AppDialogs';
import { downloadBoardCsv, downloadBoardJson } from '@/utils/download';
import type { ViewMode } from '@/types';
import styles from './CommandPalette.module.css';

interface BoardRef { id: string; title: string; slug: string; color: string; ownerUsername: string | null }
interface SearchResults {
  cards: { id: string; title: string; snippet: string; completed: boolean; column: { title: string; color: string }; board: BoardRef }[];
  comments: { id: string; snippet: string; author: string; card: { id: string; title: string }; board: BoardRef }[];
}

interface Item {
  id: string;
  group: string;
  icon: ReactNode;
  label: string;
  detail?: string;
  keywords?: string;
  run: () => void;
}

/** Board pages listen for this to switch view */
export function requestView(view: ViewMode) {
  window.dispatchEvent(new CustomEvent('kordit:set-view', { detail: { view } }));
}

/** Ctrl+K / ⌘K: jump to boards, cards and comments anywhere, or run a command. */
export default function CommandPalette() {
  const router = useRouter();
  const { data: session } = useSession();
  const { state, activeBoard } = useBoardContext();
  const { theme, toggleTheme } = useTheme();
  const { canInstall, install } = useInstallPrompt();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // The last server answer, and the query it was for
  const [found, setFound] = useState<{ q: string; data: SearchResults | null } | null>(null);
  const trimmedQuery = query.trim();
  const wantsServer = open && trimmedQuery.length >= 2;
  // Keep showing the previous answer while the next one loads, so the list doesn't flicker
  const results = wantsServer ? found?.data ?? null : null;
  const loading = wantsServer && found?.q !== trimmedQuery;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActive(0);
    setFound(null);
    restoreFocus.current?.focus?.();
  }, []);

  // Ctrl+K / ⌘K anywhere, also from inside text fields
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => {
          if (!v) restoreFocus.current = document.activeElement as HTMLElement | null;
          return !v;
        });
      }
    };
    const onOpen = () => { restoreFocus.current = document.activeElement as HTMLElement | null; setOpen(true); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('kordit:open-palette', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('kordit:open-palette', onOpen); };
  }, []);

  useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 0); }, [open]);

  // Server search, debounced
  useEffect(() => {
    if (!wantsServer) return;
    const q = trimmedQuery;
    const controller = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
        setFound({ q, data: res.ok ? await res.json() : null });
      } catch {
        // Offline or failed: stop the spinner (an aborted request was replaced by a newer one)
        if (!controller.signal.aborted) setFound({ q, data: null });
      }
    }, 200);
    return () => { clearTimeout(t); controller.abort(); };
  }, [trimmedQuery, wantsServer]);

  const goToBoard = useCallback((b: { slug: string; ownerUsername?: string | null }, cardId?: string) => {
    const owner = b.ownerUsername || session?.user?.username;
    if (!owner) return;
    router.push(`/${owner}/${b.slug}${cardId ? `?card=${encodeURIComponent(cardId)}` : ''}`);
  }, [router, session?.user?.username]);

  const openCard = useCallback((board: BoardRef, cardId: string) => {
    if (activeBoard?.id === board.id && window.location.pathname.endsWith(`/${board.slug}`)) requestOpenCard(cardId);
    else goToBoard(board, cardId);
  }, [activeBoard?.id, goToBoard]);

  const items = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase();
    const matches = (it: Item) => !q || `${it.label} ${it.detail ?? ''} ${it.keywords ?? ''}`.toLowerCase().includes(q);
    const out: Item[] = [];

    // Cards on the open board match right away, before the server answers
    if (activeBoard && q) {
      const local = Object.values(activeBoard.cards)
        .filter((c) => c.title.toLowerCase().includes(q))
        .slice(0, 5);
      for (const c of local) {
        const col = activeBoard.columns.find((col) => col.cardIds.includes(c.id));
        out.push({
          id: `local-${c.id}`, group: `On ${activeBoard.title}`,
          icon: c.completedAt ? <CheckCircle2 size={16} /> : <span className={styles.dot} style={{ background: col?.color }} />,
          label: c.title, detail: col?.title,
          run: () => requestOpenCard(c.id),
        });
      }
    }

    const boards = state.boards
      .filter((b) => !b.isArchived && (!q || b.title.toLowerCase().includes(q)))
      .slice(0, q ? 6 : 5)
      .map<Item>((b) => ({
        id: `board-${b.id}`, group: 'Boards', icon: <SquareKanban size={16} style={{ color: b.color }} />,
        label: b.title, detail: b.id === activeBoard?.id ? 'Open now' : undefined,
        run: () => goToBoard(b),
      }));
    out.push(...boards);

    if (results) {
      const localIds = new Set(out.map((i) => i.id.replace(/^local-/, '')));
      for (const c of results.cards) {
        if (localIds.has(c.id)) continue;
        out.push({
          id: `card-${c.id}`, group: 'Cards',
          icon: c.completed ? <CheckCircle2 size={16} /> : <span className={styles.dot} style={{ background: c.column.color }} />,
          label: c.title, detail: `${c.board.title} · ${c.column.title}${c.snippet ? ` — ${c.snippet}` : ''}`,
          run: () => openCard(c.board, c.id),
        });
      }
      for (const c of results.comments) {
        out.push({
          id: `comment-${c.id}`, group: 'Comments', icon: <MessageSquare size={16} />,
          label: c.snippet, detail: `${c.author} on “${c.card.title}” · ${c.board.title}`,
          run: () => openCard(c.board, c.card.id),
        });
      }
    }

    const commands: Item[] = [
      ...(activeBoard ? ([
        ['board', LayoutGrid, 'Board view'], ['table', Table2, 'Table view'],
        ['calendar', Calendar, 'Calendar view'], ['timeline', GanttChart, 'Timeline view'],
      ] as const).map(([view, Icon, label]) => ({
        id: `view-${view}`, group: 'Commands', icon: <Icon size={16} />, label: `Switch to ${label}`, keywords: 'view show',
        run: () => requestView(view),
      })) : []),
      { id: 'go-home', group: 'Commands', icon: <Home size={16} />, label: 'Go to Home', keywords: 'boards dashboard', run: () => router.push('/') },
      { id: 'go-tasks', group: 'Commands', icon: <ListChecks size={16} />, label: 'Go to My Tasks', keywords: 'assigned', run: () => router.push('/my-tasks') },
      { id: 'go-inbox', group: 'Commands', icon: <Inbox size={16} />, label: 'Go to Inbox', keywords: 'notifications', run: () => router.push('/inbox') },
      { id: 'import', group: 'Commands', icon: <Upload size={16} />, label: 'Import a board…', keywords: 'trello csv json upload', run: () => openAppDialog('import') },
      ...(activeBoard ? [
        { id: 'export-json', group: 'Commands', icon: <FileJson size={16} />, label: 'Export this board as JSON', keywords: 'download backup', run: () => downloadBoardJson(activeBoard) },
        { id: 'export-csv', group: 'Commands', icon: <FileSpreadsheet size={16} />, label: 'Export this board as CSV', keywords: 'download excel sheets spreadsheet', run: () => downloadBoardCsv(activeBoard) },
      ] : []),
      { id: 'developer', group: 'Commands', icon: <KeyRound size={16} />, label: 'API tokens & webhooks', keywords: 'developer integration zapier slack', run: () => openAppDialog('developer') },
      ...(canInstall ? [{ id: 'install', group: 'Commands', icon: <MonitorDown size={16} />, label: 'Install Kordit as an app', keywords: 'pwa desktop home screen offline', run: () => { void install(); } }] : []),
      { id: 'theme', group: 'Commands', icon: theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />, label: theme === 'dark' ? 'Use light theme' : 'Use dark theme', keywords: 'appearance dark light mode', run: toggleTheme },
    ];
    out.push(...commands.filter(matches).slice(0, q ? 6 : commands.length));
    return out;
  }, [query, state.boards, activeBoard, results, theme, toggleTheme, router, goToBoard, openCard, canInstall, install]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = useCallback((item: Item | undefined) => {
    if (!item) return;
    close();
    item.run();
  }, [close]);

  if (!open) return null;

  return (
    <div className={styles.overlay} onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={styles.panel} role="dialog" aria-modal="true" aria-label="Search and commands">
        <div className={styles.inputRow}>
          <Search size={18} className={styles.inputIcon} />
          <input
            ref={inputRef}
            className={styles.input}
            placeholder="Search cards, comments and boards, or type a command…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(items.length - 1, i + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); run(items[active]); }
            }}
          />
          {loading && <Loader2 size={16} className={styles.spin} aria-label="Searching" />}
          <kbd className={styles.kbd}>Esc</kbd>
        </div>
        <div
          className={styles.list}
          id="palette-list"
          role="listbox"
          ref={listRef}
          onClick={(e) => {
            const row = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
            if (row) run(items[Number(row.dataset.index)]);
          }}
        >
          {items.length === 0 ? (
            <div className={styles.empty}>{loading ? 'Searching…' : `Nothing found for “${query}”.`}</div>
          ) : items.map((item, index) => {
            // A group heading above the first item of each group
            const header = index === 0 || items[index - 1].group !== item.group ? item.group : null;
            return (
              <div key={item.id}>
                {header && <div className={styles.group}>{header}</div>}
                <div
                  id={`palette-${item.id}`}
                  role="option"
                  aria-selected={index === active}
                  data-index={index}
                  className={`${styles.item} ${index === active ? styles.itemActive : ''}`}
                  onMouseMove={() => { if (active !== index) setActive(index); }}
                >
                  <span className={styles.itemIcon}>{item.icon}</span>
                  <span className={styles.itemText}>
                    <span className={styles.itemLabel}>{item.label}</span>
                    {item.detail && <span className={styles.itemDetail}>{item.detail}</span>}
                  </span>
                  {index === active && <CornerDownLeft size={14} className={styles.enter} />}
                </div>
              </div>
            );
          })}
        </div>
        <div className={styles.footer}>
          <span><kbd className={styles.kbd}>↑</kbd><kbd className={styles.kbd}>↓</kbd> move</span>
          <span><kbd className={styles.kbd}>Enter</kbd> open</span>
          <span><kbd className={styles.kbd}>/</kbd> filters the open board</span>
        </div>
      </div>
    </div>
  );
}
