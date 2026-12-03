/**
 * GET /api/v1/boards/:id: one board with its columns, cards, custom fields and members.
 * Query: ?completed=false leaves out completed cards.
 * Auth: Authorization: Bearer kdt_… (any board role, guests included)
 */
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ApiError, apiRoute } from '@/lib/apiAuth';
import { verifyBoardRead } from '@/lib/boardAccess';
import { serializeCard } from '@/lib/cardService';

type Ctx = { params: Promise<{ id: string }> };

export const GET = apiRoute<Ctx>(async (req, actor, ctx) => {
  const { id } = await ctx.params;
  const member = await prisma.member.findUnique({ where: { boardId_userId: { boardId: id, userId: actor.id } } });
  if (!member) throw new ApiError(404, 'Board not found');
  await verifyBoardRead(id, actor.id);

  const includeCompleted = new URL(req.url).searchParams.get('completed') !== 'false';
  const board = await prisma.board.findUnique({
    where: { id },
    select: {
      id: true, title: true, slug: true, color: true, isArchived: true, createdAt: true, updatedAt: true,
      owner: { select: { username: true } },
      columns: { select: { id: true, title: true, color: true, order: true, wipLimit: true }, orderBy: { order: 'asc' } },
      cards: { where: includeCompleted ? {} : { completedAt: null }, orderBy: [{ columnId: 'asc' }, { order: 'asc' }] },
      customFields: { select: { id: true, name: true, type: true, options: true }, orderBy: { order: 'asc' } },
      members: { select: { role: true, user: { select: { id: true, name: true, username: true } } } },
    },
  });
  if (!board) throw new ApiError(404, 'Board not found');

  return NextResponse.json({
    board: {
      id: board.id,
      title: board.title,
      slug: board.slug,
      color: board.color,
      isArchived: board.isArchived,
      owner: board.owner.username,
      role: member.role,
      columns: board.columns,
      customFields: board.customFields,
      members: board.members.map((m) => ({ id: m.user.id, name: m.user.name, username: m.user.username, role: m.role })),
      cards: board.cards.map(serializeCard),
      createdAt: board.createdAt.toISOString(),
      updatedAt: board.updatedAt.toISOString(),
    },
  });
});
