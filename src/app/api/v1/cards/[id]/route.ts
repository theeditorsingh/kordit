/**
 * GET    /api/v1/cards/:id  read a card (any board role)
 * PATCH  /api/v1/cards/:id  change fields; { columnId, position? } moves it (position defaults to the end)
 * DELETE /api/v1/cards/:id  delete it
 * Auth: Authorization: Bearer kdt_…
 */
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ApiError, apiRoute, readJson } from '@/lib/apiAuth';
import { verifyBoardRead } from '@/lib/boardAccess';
import { deleteCard, moveCard, serializeCard, updateCard } from '@/lib/cardService';
import type { Actor } from '@/lib/boardAccess';
import { pickCardUpdates } from '../fields';

type Ctx = { params: Promise<{ id: string }> };

/** The card, if the actor can see its board; otherwise a 404 (so ids cannot be probed). */
async function findCard(id: string, actor: Actor) {
  const card = id.length <= 64 ? await prisma.card.findUnique({ where: { id } }) : null;
  if (!card) throw new ApiError(404, 'Card not found');
  try { await verifyBoardRead(card.boardId, actor.id); } catch { throw new ApiError(404, 'Card not found'); }
  return card;
}

export const GET = apiRoute<Ctx>(async (_req, actor, ctx) => {
  const card = await findCard((await ctx.params).id, actor);
  return NextResponse.json({ card: serializeCard(card) });
});

export const PATCH = apiRoute<Ctx>(async (req, actor, ctx) => {
  const card = await findCard((await ctx.params).id, actor);
  const body = await readJson(req);

  if (typeof body.columnId === 'string' && (body.columnId !== card.columnId || body.position !== undefined)) {
    let position = Number(body.position);
    if (!Number.isFinite(position)) position = await prisma.card.count({ where: { columnId: body.columnId } });
    await moveCard(actor, card.id, body.columnId, position);
  }

  const updates = pickCardUpdates(body);
  if (Object.keys(updates).length) await updateCard(actor, card.boardId, card.id, updates);

  const fresh = await prisma.card.findUnique({ where: { id: card.id } });
  return NextResponse.json({ card: fresh ? serializeCard(fresh) : null });
});

export const DELETE = apiRoute<Ctx>(async (_req, actor, ctx) => {
  const card = await findCard((await ctx.params).id, actor);
  await deleteCard(actor, card.boardId, card.id);
  return new NextResponse(null, { status: 204 });
});
