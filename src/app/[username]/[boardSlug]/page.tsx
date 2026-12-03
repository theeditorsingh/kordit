'use client';
import { useBoardContext } from '@/context/BoardContext';
import AppShell from '@/components/AppShell';
import { SkeletonBoard, SkeletonListView } from '@/components/Skeleton';
import EmptyState from '@/components/EmptyState';
import { doneProgress } from '@/components/TopProgressBar';
import { useState, useEffect, use, Suspense, lazy, useSyncExternalStore } from 'react';
import { Card, ViewMode } from '@/types';
import { useSession } from 'next-auth/react';
import { CardFilters, NO_FILTERS, cardMatchesFilters, cardMatchesSearch, hasActiveFilters } from '@/utils/search';
import { getDoneCardIds } from '@/utils/columns';
import CardOpener from '@/components/CardOpener';

const Board = lazy(() => import('@/components/Board'));
const TableView = lazy(() => import('@/components/TableView'));
const CalendarView = lazy(() => import('@/components/CalendarView'));
const TimelineView = lazy(() => import('@/components/TimelineView'));
const OnboardingTour = lazy(() => import('@/components/OnboardingTour'));

const noopSubscribe = () => () => {};

/** The view in the address bar (?view=table), so a reload or shared link keeps it */
function viewFromUrl(): ViewMode {
  const v = new URLSearchParams(window.location.search).get('view');
  return v === 'table' || v === 'calendar' || v === 'timeline' ? v : 'board';
}

export default function BoardPage({ params }: { params: Promise<{ username: string, boardSlug: string }> }) {
  const { state, activeBoard, setActiveBoardId } = useBoardContext();
  // null until the user picks a view; until then the address bar decides
  const [chosenView, setViewState] = useState<ViewMode | null>(null);
  const urlView = useSyncExternalStore(noopSubscribe, viewFromUrl, () => 'board' as ViewMode);
  const view = chosenView ?? urlView;
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<CardFilters>(NO_FILTERS);
  const { data: session } = useSession();
  // Browser-only parts (localStorage, window) render after hydration
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  // Unwrap params for Next.js 15+
  const unwrappedParams = use(params);

  useEffect(() => {
    doneProgress();
  }, []);

  // The command palette can switch the view
  useEffect(() => {
    const onSetView = (e: Event) => {
      const next = (e as CustomEvent<{ view?: ViewMode }>).detail?.view;
      if (next === 'board' || next === 'table' || next === 'calendar' || next === 'timeline') setView(next);
    };
    window.addEventListener('kordit:set-view', onSetView);
    return () => window.removeEventListener('kordit:set-view', onSetView);
  }, []);

  function setView(next: ViewMode) {
    setViewState(next);
    const url = new URL(window.location.href);
    if (next === 'board') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    window.history.replaceState(window.history.state, '', url);
  }

  const boardFromSlug = state.boards.find(b => b.slug === unwrappedParams.boardSlug);

  // Quick filters: one test handed to whichever view is showing
  const filtersOn = hasActiveFilters(filters);
  const doneCardIds = activeBoard ? getDoneCardIds(activeBoard) : new Set<string>();
  const cardFilter = filtersOn
    ? (card: Card) => cardMatchesFilters(card, filters, { userId: session?.user?.id, doneCardIds })
    : undefined;
  const boardCards = activeBoard ? Object.values(activeBoard.cards) : [];
  const shownCount = boardCards.filter((c) => cardMatchesSearch(c, search) && (!cardFilter || cardFilter(c))).length;

  // Sync URL slug to Context
  useEffect(() => {
    const boardFromUrl = state.boards.find(b => b.slug === unwrappedParams.boardSlug);
    if (boardFromUrl && boardFromUrl.id !== state.activeBoardId) {
      setActiveBoardId(boardFromUrl.id);
    }
  }, [unwrappedParams.boardSlug, state.boards, state.activeBoardId, setActiveBoardId]);


  if (!mounted) {
    return (
      <div className="app-layout">
        <div style={{ height: 52, background: 'var(--bg-surface)', borderBottom: '1px solid var(--border)' }} />
        <div className="app-body">
          <div style={{ width: 240, background: 'var(--bg-surface)', borderRight: '1px solid var(--border-subtle)' }} />
          <main className="main-content">
            <SkeletonBoard />
          </main>
        </div>
      </div>
    );
  }

  return (
    <AppShell nav={{ view, setView, search, setSearch, filters, setFilters, filterCounts: { shown: shownCount, total: boardCards.length } }}>
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {state.boards.length > 0 && !boardFromSlug ? (
            <div style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <EmptyState
                variant="no-results"
                title="Board not found"
                description="This board doesn't exist, was archived, or you don't have access to it. Pick another board from the sidebar."
              />
            </div>
          ) : !activeBoard ? (
            <div style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <EmptyState variant="no-boards" />
            </div>
          ) : view === 'board' ? (
            <Suspense fallback={<SkeletonBoard />}>
              <Board board={activeBoard} search={search} cardFilter={cardFilter} />
            </Suspense>
          ) : view === 'table' ? (
            <Suspense fallback={<SkeletonListView />}>
              <TableView board={activeBoard} search={search} cardFilter={cardFilter} />
            </Suspense>
          ) : view === 'timeline' ? (
            <Suspense fallback={<SkeletonListView />}>
              <TimelineView board={activeBoard} search={search} cardFilter={cardFilter} />
            </Suspense>
          ) : (
            <Suspense fallback={<SkeletonBoard />}>
              <CalendarView board={activeBoard} search={search} cardFilter={cardFilter} />
            </Suspense>
          )}
          </div>

      <Suspense fallback={null}>
        <OnboardingTour />
      </Suspense>
      {activeBoard && boardFromSlug?.id === activeBoard.id && <CardOpener key={activeBoard.id} board={activeBoard} />}
    </AppShell>
  );
}
