import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { prisma } from '@/lib/prisma';
import { consume } from '@/lib/rateLimit';

/** Short text around the first match, for showing why a result matched */
function excerpt(text: string, q: string, size = 90) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i === -1) return text.slice(0, size);
  const start = Math.max(0, i - 30);
  return (start > 0 ? '…' : '') + text.slice(start, start + size).replace(/\s+/g, ' ') + (start + size < text.length ? '…' : '');
}

/**
 * Search across every board the user belongs to: cards (title, description,
 * checklist and labels are matched in the browser for the open board; here it is
 * title and description), comments, and board titles. GET /api/search?q=…
 */
export async function GET(req: NextRequest) {
  const userId = (await getServerSession(authOptions))?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const q = (req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 100);
  if (q.length < 2) return NextResponse.json({ cards: [], comments: [], boards: [] });
  if (!(await consume(`search:${userId}`, { limit: 240, windowMs: 60 * 1000 }))) {
    return NextResponse.json({ error: 'Too many searches. Slow down a little.' }, { status: 429 });
  }

  const memberships = await prisma.member.findMany({
    where: { userId, board: { isArchived: false } },
    select: { boardId: true },
  });
  const boardIds = memberships.map((m) => m.boardId);
  if (!boardIds.length) return NextResponse.json({ cards: [], comments: [], boards: [] });

  const boardSelect = { id: true, title: true, slug: true, color: true, owner: { select: { username: true } } } as const;
  const contains = { contains: q, mode: 'insensitive' as const };

  const [cards, comments, boards] = await Promise.all([
    prisma.card.findMany({
      where: { boardId: { in: boardIds }, OR: [{ title: contains }, { description: contains }] },
      select: {
        id: true, title: true, description: true, completedAt: true, dueDate: true, priority: true,
        column: { select: { title: true, color: true } },
        board: { select: boardSelect },
      },
      // Open cards first, then the most recently changed
      orderBy: [{ completedAt: { sort: 'desc', nulls: 'first' } }, { updatedAt: 'desc' }],
      take: 25,
    }),
    prisma.comment.findMany({
      where: { content: contains, card: { boardId: { in: boardIds } } },
      select: {
        id: true, content: true, createdAt: true,
        user: { select: { name: true, username: true } },
        card: { select: { id: true, title: true, board: { select: boardSelect } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    prisma.board.findMany({
      where: { id: { in: boardIds }, title: contains },
      select: boardSelect,
      take: 10,
    }),
  ]);

  const shapeBoard = (b: { id: string; title: string; slug: string; color: string; owner: { username: string | null } }) =>
    ({ id: b.id, title: b.title, slug: b.slug, color: b.color, ownerUsername: b.owner.username });

  return NextResponse.json({
    cards: cards.map((c) => ({
      id: c.id,
      title: c.title,
      snippet: c.title.toLowerCase().includes(q.toLowerCase()) ? '' : excerpt(c.description, q),
      completed: !!c.completedAt,
      dueDate: c.dueDate?.toISOString() ?? null,
      priority: c.priority,
      column: c.column,
      board: shapeBoard(c.board),
    })),
    comments: comments.map((c) => ({
      id: c.id,
      snippet: excerpt(c.content, q),
      author: c.user.name || c.user.username || 'Someone',
      createdAt: c.createdAt.toISOString(),
      card: { id: c.card.id, title: c.card.title },
      board: shapeBoard(c.card.board),
    })),
    boards: boards.map(shapeBoard),
  });
}
