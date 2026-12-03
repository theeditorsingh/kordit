/**
 * GET /api/v1/boards: the token owner's boards (not archived), with their columns.
 * Auth: Authorization: Bearer kdt_…
 */
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { apiRoute } from '@/lib/apiAuth';

export const GET = apiRoute<unknown>(async (_req, actor) => {
  const memberships = await prisma.member.findMany({
    where: { userId: actor.id, board: { isArchived: false } },
    select: {
      role: true,
      board: {
        select: {
          id: true, title: true, slug: true, color: true, createdAt: true, updatedAt: true,
          owner: { select: { username: true } },
          columns: { select: { id: true, title: true, color: true, order: true }, orderBy: { order: 'asc' } },
          _count: { select: { cards: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  return NextResponse.json({
    boards: memberships.map(({ role, board }) => ({
      id: board.id,
      title: board.title,
      slug: board.slug,
      color: board.color,
      role,
      owner: board.owner.username,
      cardCount: board._count.cards,
      columns: board.columns,
      createdAt: board.createdAt.toISOString(),
      updatedAt: board.updatedAt.toISOString(),
    })),
  });
});
