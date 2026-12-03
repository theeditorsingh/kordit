/**
 * POST /api/v1/cards: create a card.
 * Body: { boardId, columnId?, title, description?, priority?, dueDate?, startDate?,
 *         labels?, assigneeIds?, checklist?, customFields?, recurrence?, estimateMinutes? }
 * columnId defaults to the board's first column.
 * Auth: Authorization: Bearer kdt_… (members and admins; guests are read-only)
 */
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ApiError, apiRoute, readJson } from '@/lib/apiAuth';
import { createCard, serializeCard, updateCard } from '@/lib/cardService';
import { pickCardUpdates } from './fields';

export const POST = apiRoute<unknown>(async (req, actor) => {
  const body = await readJson(req);
  const boardId = typeof body.boardId === 'string' ? body.boardId : '';
  if (!boardId) throw new ApiError(400, 'boardId is required');
  if (typeof body.title !== 'string' || !body.title.trim()) throw new ApiError(400, 'title is required');

  let columnId = typeof body.columnId === 'string' ? body.columnId : '';
  if (!columnId) {
    const first = await prisma.column.findFirst({ where: { boardId }, orderBy: { order: 'asc' }, select: { id: true } });
    if (!first) throw new ApiError(400, 'The board has no columns');
    columnId = first.id;
  }

  let card = await createCard(actor, boardId, columnId, {
    title: body.title,
    description: typeof body.description === 'string' ? body.description : undefined,
    priority: typeof body.priority === 'string' ? body.priority : undefined,
    dueDate: typeof body.dueDate === 'string' || body.dueDate === null ? body.dueDate : undefined,
    startDate: typeof body.startDate === 'string' || body.startDate === null ? body.startDate : undefined,
    labels: body.labels,
    assigneeIds: body.assigneeIds,
  });

  // Fields createCard does not take are applied as a follow-up change
  const handled = new Set(['title', 'description', 'priority', 'dueDate', 'startDate', 'labels', 'assigneeIds']);
  const rest = Object.fromEntries(Object.entries(pickCardUpdates(body)).filter(([key]) => !handled.has(key)));
  if (Object.keys(rest).length) card = await updateCard(actor, boardId, card.id, rest);

  return NextResponse.json({ card: serializeCard(card) }, { status: 201 });
});
