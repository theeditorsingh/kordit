'use server';

import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { prisma } from "@/lib/prisma";
import { requireWorkspaceRole, grantWorkspaceAccess } from "@/lib/workspace";
import { revalidatePath } from "next/cache";
import { Resend } from "resend";
import { memberInclude } from "@/lib/boardQuery";
import type { BoardOp } from "@/utils/boardOps";
import { isValidBackground, isHexColor } from "@/utils/boardBackground";
import { sanitizeColumnSettings } from "@/utils/columnSettings";
import { createNotification, createNotifications, mentionedUsernames } from "@/lib/notifications";
import { LIMITS, enforce } from "@/lib/rateLimit";
import { verifyBoardAccess } from "@/lib/boardAccess";
import {
  MAX_CARD_TITLE, MAX_DESCRIPTION, isSafeCoverImage, ID_PATTERN, PRIORITIES,
  cleanString, parseOptionalDate, cleanLabels, cleanChecklist, cleanMinutes, cleanCustomFieldValues, toFieldDefs, isId,
} from "@/lib/sanitize";
import {
  logActivity, boardMemberIds, createCard, updateCard, moveCard, deleteCard, afterBulkCompleted,
  AUTOMATION_TRIGGERS, AUTOMATION_ACTIONS, cleanAutomationConfig, serializeCard,
} from "@/lib/cardService";
import { emitBoardEvent } from "@/lib/webhooks";
import { isRecurrence } from "@/utils/recurrence";
import type { Prisma } from "@prisma/client";

function getResend() {
  return new Resend(process.env.RESEND_API_KEY);
}

async function getAuthUser() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    throw new Error("Unauthorized");
  }
  return session.user;
}

/** The browser's Date#getTimezoneOffset(), when sent along with a change */
function tzOpts(tzOffsetMinutes: unknown) {
  const n = Number(tzOffsetMinutes);
  return Number.isFinite(n) ? { tzOffsetMinutes: n } : {};
}

function generateSlug(title: string) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '') + '-' + Math.random().toString(36).substring(2, 6);
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const VISIBILITIES = ['Private', 'Workspace', 'Public'];

// Persist sensitive actions to the AuditLog table (admin-visible)
async function logAuditEvent(actorId: string, action: string, target: string, details: Record<string, unknown> = {}) {
  try {
    await prisma.auditLog.create({
      data: { actorId, action, target, details: details as Prisma.InputJsonValue }
    });
  } catch {
    // Non-fatal — audit logging should never break the main operation
  }
}

// ── Board Actions ───────────────────────────────────────────────────────────

export async function createBoardAction(title: string, customColumns?: { title: string, color: string }[], workspaceId?: string | null) {
  const user = await getAuthUser();
  const trimmedTitle = title?.trim();
  if (!trimmedTitle || trimmedTitle.length > 200) throw new Error("Board title must be 1-200 characters");
  const slug = generateSlug(trimmedTitle);

  if (customColumns !== undefined && (!Array.isArray(customColumns) || customColumns.length > 20)) {
    throw new Error("A board can start with at most 20 columns");
  }
  const columnsToCreate = customColumns
    ? customColumns.map((col, idx) => ({
        title: cleanString(col?.title, 100).trim() || 'Untitled',
        color: typeof col?.color === 'string' && isHexColor(col.color) ? col.color : '#0052CC',
        order: idx,
      }))
    : [
        { title: 'To Do', order: 0, color: '#0052CC' },
        { title: 'In Progress', order: 1, color: '#FF991F' },
        { title: 'Review', order: 2, color: '#6554C0' },
        { title: 'Done', order: 3, color: '#36B37E' },
      ];

  // A chosen workspace must be one the user belongs to; otherwise keep the original
  // behaviour and use the user's first workspace (if any).
  if (workspaceId && !(await requireWorkspaceRole(user.id, workspaceId))) {
    throw new Error("You are not a member of this workspace");
  }
  const workspaceMembership = await prisma.workspaceMember.findFirst({
    where: workspaceId ? { userId: user.id, workspaceId } : { userId: user.id },
    select: { workspaceId: true, workspace: { select: { members: { select: { userId: true, role: true } } } } },
    orderBy: { createdAt: 'asc' },
  });
  const initialMembers = workspaceMembership
    ? workspaceMembership.workspace.members.map((member) => ({ userId: member.userId, role: member.role === 'Owner' ? 'Admin' : member.role }))
    : [{ userId: user.id, role: 'Admin' }];

  const board = await prisma.board.create({
    data: {
      title: trimmedTitle,
      slug,
      ownerId: user.id,
      workspaceId: workspaceMembership?.workspaceId,
      columns: { create: columnsToCreate },
      members: { create: initialMembers }
    },
    include: {
      columns: true,
      members: memberInclude,
    }
  });

  await logActivity(board.id, user.id, 'board_created', { boardTitle: title });
  revalidatePath('/');
  return board;
}

export async function deleteBoardAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  await prisma.board.delete({ where: { id: boardId } });
  await logAuditEvent(user.id, 'board_deleted', boardId, { boardId });
  revalidatePath('/');
}

export async function updateBoardAction(boardId: string, updates: Record<string, unknown>) {
  const user = await getAuthUser();
  // Who can see the board, and which workspace holds it, are admin decisions; everything else any member may change
  const adminOnly = updates.visibility !== undefined || updates.workspaceId !== undefined;
  await verifyBoardAccess(boardId, user.id, adminOnly ? 'Admin' : undefined);

  // Moving to another workspace: the user must belong to it (null takes it out of any workspace)
  if (updates.workspaceId !== undefined) {
    if (updates.workspaceId !== null && (typeof updates.workspaceId !== 'string' || !(await requireWorkspaceRole(user.id, updates.workspaceId)))) {
      throw new Error("You are not a member of that workspace");
    }
  }
  if (updates.visibility !== undefined && (typeof updates.visibility !== 'string' || !VISIBILITIES.includes(updates.visibility))) {
    throw new Error("Invalid visibility");
  }
  if (updates.title !== undefined) {
    const title = typeof updates.title === 'string' ? updates.title.trim() : '';
    if (!title || title.length > 200) throw new Error("Board title must be 1-200 characters");
    updates = { ...updates, title };
  }

  // A background is stored as CSS, so only accept the exact shapes the picker produces
  if (updates.background !== undefined || updates.backgroundType !== undefined) {
    if (!isValidBackground(updates.backgroundType, updates.background)) throw new Error("Invalid background");
  }

  // Saved label colours: a short list of hex codes
  if (updates.labelColors !== undefined) {
    const colors = updates.labelColors;
    if (!Array.isArray(colors) || colors.length > 30 || !colors.every((c: unknown) => typeof c === 'string' && isHexColor(c))) {
      throw new Error("Invalid colours");
    }
  }

  if (updates.color !== undefined && (typeof updates.color !== 'string' || !isHexColor(updates.color))) {
    throw new Error("Invalid colour");
  }

  // Every value below was checked above
  const allowedFields = ['title', 'color', 'background', 'backgroundType', 'visibility', 'labelColors', 'workspaceId'];
  const data: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (updates[key] !== undefined) data[key] = updates[key];
  }

  if (Object.keys(data).length > 0) {
    const board = await prisma.board.update({ where: { id: boardId }, data: data as Prisma.BoardUncheckedUpdateInput, select: { workspaceId: true, visibility: true } });
    // A workspace-visible board in a workspace is open to that workspace's members
    // (the same rule the Team invite flow applies). Leaving a workspace revokes no one.
    if (('workspaceId' in data || 'visibility' in data) && board.workspaceId && board.visibility === 'Workspace') {
      await grantWorkspaceAccess(board.workspaceId, boardId);
    }
    await logActivity(boardId, user.id, 'board_updated', { fields: Object.keys(data) });
  }
}

export async function toggleBoardFavoriteAction(boardId: string) {
  const user = await getAuthUser();
  // A star is personal, so it lives on the member row and guests may use it too
  const member = await prisma.member.findUnique({
    where: { boardId_userId: { boardId, userId: user.id } }
  });
  if (!member) throw new Error("Unauthorized");
  await prisma.member.update({ where: { id: member.id }, data: { isFavorite: !member.isFavorite } });
}

export async function archiveBoardAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  await prisma.board.update({ where: { id: boardId }, data: { isArchived: true } });
  await logActivity(boardId, user.id, 'board_archived', {});
}

export async function unarchiveBoardAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  await prisma.board.update({ where: { id: boardId }, data: { isArchived: false } });
  await logActivity(boardId, user.id, 'board_unarchived', {});
  revalidatePath('/');
}

export async function getArchivedBoardsAction() {
  const user = await getAuthUser();
  const boards = await prisma.board.findMany({
    where: {
      members: { some: { userId: user.id } },
      isArchived: true,
    },
    orderBy: { createdAt: 'desc' }
  });
  return boards;
}

export async function saveBoardAsTemplateAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const board = await prisma.board.findUnique({
    where: { id: boardId },
    include: { columns: { orderBy: { order: 'asc' } } }
  });
  if (!board) throw new Error("Board not found");

  const slug = generateSlug(board.title + ' copy');
  const newBoard = await prisma.board.create({
    data: {
      title: board.title + ' (Template Copy)',
      slug,
      color: board.color,
      ownerId: user.id,
      background: board.background,
      backgroundType: board.backgroundType,
      labelColors: board.labelColors as Prisma.InputJsonValue,
      columns: {
        create: board.columns.map((col, idx) => ({
          title: col.title,
          color: col.color,
          icon: col.icon,
          wipLimit: col.wipLimit,
          settings: col.settings as Prisma.InputJsonValue,
          order: idx,
        }))
      },
      members: { create: [{ userId: user.id, role: 'Admin' }] }
    },
    include: { columns: true, members: memberInclude }
  });

  revalidatePath('/');
  return newBoard;
}

// ── Column Actions ──────────────────────────────────────────────────────────

export async function createColumnAction(boardId: string, title: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  const trimmedTitle = title?.trim();
  if (!trimmedTitle || trimmedTitle.length > 100) throw new Error("Column title must be 1-100 characters");

  const lastCol = await prisma.column.findFirst({
    where: { boardId },
    orderBy: { order: 'desc' }
  });

  const column = await prisma.column.create({
    data: { title: trimmedTitle, boardId, order: lastCol ? lastCol.order + 1 : 0 }
  });

  await logActivity(boardId, user.id, 'column_created', { columnTitle: trimmedTitle });
  return column;
}

export async function moveColumnAction(boardId: string, columnOrders: { id: string; order: number }[]) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const columnIds = columnOrders.map(c => c.id);
  const columns = await prisma.column.findMany({ where: { id: { in: columnIds } } });
  if (columns.some(c => c.boardId !== boardId)) throw new Error("Unauthorized");

  await prisma.$transaction(
    columnOrders.map(({ id, order }) =>
      prisma.column.update({ where: { id }, data: { order } })
    )
  );
}

export async function updateColumnAction(boardId: string, columnId: string, updates: Record<string, unknown>) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const column = await prisma.column.findUnique({ where: { id: columnId } });
  if (column?.boardId !== boardId) throw new Error("Unauthorized");

  const data: Prisma.ColumnUpdateInput = {};
  if (updates.title !== undefined) {
    const title = typeof updates.title === 'string' ? updates.title.trim() : '';
    if (!title || title.length > 100) throw new Error("Column title must be 1-100 characters");
    data.title = title;
  }
  if (updates.color !== undefined) {
    if (typeof updates.color !== 'string' || !isHexColor(updates.color)) throw new Error("Invalid colour");
    data.color = updates.color;
  }
  if (updates.icon !== undefined) data.icon = String(updates.icon).slice(0, 32);
  if (updates.wipLimit !== undefined) data.wipLimit = Math.max(0, Math.floor(Number(updates.wipLimit) || 0));
  if (updates.settings !== undefined) data.settings = sanitizeColumnSettings(updates.settings) as Prisma.InputJsonValue;

  if (Object.keys(data).length > 0) {
    await prisma.column.update({ where: { id: columnId }, data });
  }
}

export async function deleteColumnAction(boardId: string, columnId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const column = await prisma.column.findUnique({ where: { id: columnId } });
  if (column?.boardId !== boardId) throw new Error("Unauthorized");

  await prisma.column.delete({ where: { id: columnId } });
  if (column) {
    await logActivity(boardId, user.id, 'column_deleted', { columnTitle: column.title });
    await logAuditEvent(user.id, 'column_deleted', columnId, { columnTitle: column.title, boardId });
  }
}

// ── Card Actions ────────────────────────────────────────────────────────────

// The work happens in lib/cardService (shared with the REST API); these check the session.

export async function createCardAction(boardId: string, columnId: string, title: string, description: string = '', dueDate: string | null = null) {
  const user = await getAuthUser();
  return createCard(user, boardId, columnId, { title, description, dueDate });
}

/** `tzOffsetMinutes` is the browser's Date#getTimezoneOffset(), used when a repeating card completes */
export async function moveCardAction(cardId: string, _sourceColId: string, destColId: string, newOrder: number, tzOffsetMinutes?: number) {
  const user = await getAuthUser();
  await moveCard(user, cardId, destColId, newOrder, tzOpts(tzOffsetMinutes));
}

export async function updateCardAction(boardId: string, cardId: string, updates: Record<string, unknown>, tzOffsetMinutes?: number) {
  const user = await getAuthUser();
  await updateCard(user, boardId, cardId, updates, tzOpts(tzOffsetMinutes));
}

export async function deleteCardAction(boardId: string, cardId: string) {
  const user = await getAuthUser();
  await deleteCard(user, boardId, cardId);
}

export async function bulkDeleteCardsAction(boardId: string, cardIds: string[]) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  if (!Array.isArray(cardIds) || cardIds.length > 1000) throw new Error("Invalid request");
  await prisma.card.deleteMany({ where: { id: { in: cardIds }, boardId } });
  await logActivity(boardId, user.id, 'cards_bulk_deleted', { count: cardIds.length });
  await logAuditEvent(user.id, 'cards_bulk_deleted', boardId, { count: cardIds.length, boardId });
}

export async function bulkMoveCardsAction(boardId: string, cardIds: string[], targetColId: string, tzOffsetMinutes?: number) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  if (!Array.isArray(cardIds) || cardIds.length > 1000) throw new Error("Invalid request");

  const targetCol = await prisma.column.findUnique({ where: { id: targetColId } });
  if (targetCol?.boardId !== boardId) throw new Error("Unauthorized");

  // Find affected source columns before moving
  const cardsToMove = await prisma.card.findMany({
    where: { id: { in: cardIds }, boardId },
  });
  const sourceColIds = [...new Set(cardsToMove.map(c => c.columnId))];

  // Column setting: cards moved here are marked completed
  let newlyCompleted: string[] = [];
  if (sanitizeColumnSettings(targetCol.settings).autoComplete) {
    newlyCompleted = cardsToMove.filter((c) => !c.completedAt && c.columnId !== targetColId).map((c) => c.id);
    await prisma.card.updateMany({
      where: { id: { in: newlyCompleted }, boardId },
      data: { completedAt: new Date() }
    });
  }

  await prisma.card.updateMany({
    where: { id: { in: cardIds }, boardId },
    data: { columnId: targetColId }
  });

  // Reorder all affected columns (sources + target)
  const allAffectedColIds = [...new Set([...sourceColIds, targetColId])];
  const reorderOps = [];
  for (const colId of allAffectedColIds) {
    const colCards = await prisma.card.findMany({
      where: { columnId: colId },
      orderBy: { order: 'asc' },
    });
    reorderOps.push(
      ...colCards.map((c, idx) =>
        prisma.card.update({ where: { id: c.id }, data: { order: idx } })
      )
    );
  }
  if (reorderOps.length > 0) {
    await prisma.$transaction(reorderOps);
  }
  // Repeating cards that this move completed get their next copy
  if (newlyCompleted.length) await afterBulkCompleted(newlyCompleted, user, tzOpts(tzOffsetMinutes));
}

export async function bulkCopyCardsAction(boardId: string, cardIds: string[], targetColId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const targetCol = await prisma.column.findUnique({ where: { id: targetColId } });
  if (targetCol?.boardId !== boardId) throw new Error("Unauthorized");

  const cardsToCopy = await prisma.card.findMany({
    where: { id: { in: cardIds }, boardId }
  });

  const newCardsData = cardsToCopy.map(c => ({
    title: c.title,
    description: c.description,
    boardId: c.boardId,
    columnId: targetColId,
    order: c.order,
    priority: c.priority,
    labels: c.labels as Prisma.InputJsonValue,
    checklist: c.checklist as Prisma.InputJsonValue,
    dueDate: c.dueDate,
    startDate: c.startDate,
    assigneeIds: Array.isArray(c.assigneeIds) ? c.assigneeIds.filter((id): id is string => typeof id === 'string') : [],
    coverImage: c.coverImage,
    coverColor: c.coverColor,
    recurrence: c.recurrence,
    estimateMinutes: c.estimateMinutes,
    customFields: c.customFields as Prisma.InputJsonValue,
  }));

  if (newCardsData.length > 0) {
    await prisma.card.createMany({ data: newCardsData });
  }
}

export async function moveCardAcrossBoardsAction(cardId: string, targetBoardId: string, targetColumnId: string) {
  const user = await getAuthUser();
  const card = await prisma.card.findUnique({ where: { id: cardId } });
  if (!card) throw new Error('Card not found');
  await verifyBoardAccess(card.boardId, user.id);
  await verifyBoardAccess(targetBoardId, user.id);
  const targetColumn = await prisma.column.findUnique({ where: { id: targetColumnId } });
  if (!targetColumn || targetColumn.boardId !== targetBoardId) throw new Error('Invalid destination column');

  const [last, targetMembers] = await Promise.all([
    prisma.card.aggregate({ where: { columnId: targetColumnId }, _max: { order: true } }),
    prisma.member.findMany({ where: { boardId: targetBoardId }, select: { userId: true } }),
  ]);
  const allowed = new Set(targetMembers.map((member) => member.userId));
  const assigneeIds = Array.isArray(card.assigneeIds) ? card.assigneeIds.filter((id): id is string => typeof id === 'string' && allowed.has(id)) : [];
  const oldBoardId = card.boardId;
  const sameBoard = oldBoardId === targetBoardId;
  await prisma.$transaction([
    prisma.card.update({
      where: { id: cardId },
      data: {
        boardId: targetBoardId, columnId: targetColumnId, assigneeIds, order: (last._max.order ?? -1) + 1,
        // Field values belong to the old board's fields
        ...(sameBoard ? {} : { customFields: {} }),
      },
    }),
    // Dependencies only link cards on one board; attachments follow the card
    ...(sameBoard ? [] : [
      prisma.cardRelation.deleteMany({ where: { OR: [{ fromCardId: cardId }, { toCardId: cardId }] } }),
      prisma.attachment.updateMany({ where: { cardId }, data: { boardId: targetBoardId } }),
    ]),
  ]);
  await logActivity(oldBoardId, user.id, 'card_moved_out', { cardTitle: card.title, targetBoardId });
  await logActivity(targetBoardId, user.id, 'card_moved_in', { cardTitle: card.title, sourceBoardId: oldBoardId }, cardId);
  revalidatePath('/');
}

export async function copyCardAcrossBoardsAction(cardId: string, targetBoardId: string, targetColumnId: string) {
  const user = await getAuthUser();
  const card = await prisma.card.findUnique({ where: { id: cardId } });
  if (!card) throw new Error('Card not found');
  await verifyBoardAccess(card.boardId, user.id);
  await verifyBoardAccess(targetBoardId, user.id);
  const targetColumn = await prisma.column.findUnique({ where: { id: targetColumnId } });
  if (!targetColumn || targetColumn.boardId !== targetBoardId) throw new Error('Invalid destination column');

  const [last, targetMembers] = await Promise.all([
    prisma.card.aggregate({ where: { columnId: targetColumnId }, _max: { order: true } }),
    prisma.member.findMany({ where: { boardId: targetBoardId }, select: { userId: true } }),
  ]);
  const allowed = new Set(targetMembers.map((member) => member.userId));
  const assigneeIds = Array.isArray(card.assigneeIds) ? card.assigneeIds.filter((id): id is string => typeof id === 'string' && allowed.has(id)) : [];
  const copy = await prisma.card.create({
    data: {
      title: `${card.title} (copy)`,
      description: card.description,
      priority: card.priority,
      dueDate: card.dueDate,
      startDate: card.startDate,
      reminderAt: card.reminderAt,
      coverImage: card.coverImage,
      coverColor: card.coverColor,
      labels: card.labels as Prisma.InputJsonValue,
      checklist: card.checklist as Prisma.InputJsonValue,
      assigneeIds,
      recurrence: card.recurrence,
      estimateMinutes: card.estimateMinutes,
      ...(card.boardId === targetBoardId ? { customFields: card.customFields as Prisma.InputJsonValue } : {}),
      boardId: targetBoardId,
      columnId: targetColumnId,
      order: (last._max.order ?? -1) + 1,
    },
  });
  await logActivity(targetBoardId, user.id, 'card_copied_in', { cardTitle: card.title, sourceBoardId: card.boardId }, copy.id);
  revalidatePath('/');
  return copy.id;
}

// ── Undo / Redo ─────────────────────────────────────────────────────────────

function assertId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new Error("Invalid request");
}

/**
 * Applies the operations produced by an undo or redo (see utils/boardOps.ts).
 * Everything is checked against the board: an id either already belongs to this
 * board or does not exist yet (a deleted card/column being restored).
 * Comments on a card that was deleted and then restored are not brought back.
 */
export async function applyBoardOpsAction(boardId: string, ops: BoardOp[]) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 500) throw new Error("Invalid request");
  const fieldDefs = toFieldDefs(await prisma.customField.findMany({ where: { boardId } }));
  const minutesOr0 = (value: unknown) => { try { return cleanMinutes(value ?? 0); } catch { return 0; } };

  await prisma.$transaction(async (tx) => {
    // 1. Columns first, so restored cards have somewhere to go
    for (const op of ops) {
      if (op.type !== 'upsertColumn') continue;
      const col = op.column;
      assertId(col.id);
      const existing = await tx.column.findUnique({ where: { id: col.id } });
      if (existing && existing.boardId !== boardId) throw new Error("Unauthorized");
      const data = {
        title: String(col.title ?? '').trim().slice(0, 100) || 'Untitled',
        color: String(col.color ?? '#0052CC').slice(0, 32),
        icon: String(col.icon ?? '').slice(0, 32),
        wipLimit: Math.max(0, Math.floor(Number(col.wipLimit) || 0)),
        settings: sanitizeColumnSettings(col.settings) as Prisma.InputJsonValue,
      };
      if (existing) await tx.column.update({ where: { id: col.id }, data });
      else await tx.column.create({ data: { id: col.id, boardId, order: Math.max(0, Number(op.index) || 0), ...data } });
    }

    // 2. Cards: restore deleted ones, or put edited fields back
    for (const op of ops) {
      if (op.type !== 'upsertCard') continue;
      const card = op.card;
      assertId(card.id);
      assertId(op.columnId);
      const column = await tx.column.findUnique({ where: { id: op.columnId } });
      if (column?.boardId !== boardId) continue; // column no longer exists
      const existing = await tx.card.findUnique({ where: { id: card.id } });
      if (existing && existing.boardId !== boardId) throw new Error("Unauthorized");
      const coverImage = typeof card.coverImage === 'string' ? card.coverImage.trim() : '';
      const coverColor = typeof card.coverColor === 'string' ? card.coverColor : '';
      const data = {
        title: String(card.title ?? '').trim().slice(0, MAX_CARD_TITLE) || 'Untitled',
        description: cleanString(card.description, MAX_DESCRIPTION),
        priority: PRIORITIES.includes(card.priority) ? card.priority : 'none',
        dueDate: parseOptionalDate(card.dueDate),
        reminderAt: parseOptionalDate(card.reminderAt),
        completedAt: parseOptionalDate(card.completedAt),
        // Undo restores old values: drop anything unsafe rather than fail the whole undo
        coverImage: isSafeCoverImage(coverImage) ? coverImage : '',
        coverColor: isHexColor(coverColor) ? coverColor : '',
        labels: cleanLabels(card.labels) as Prisma.InputJsonValue,
        checklist: cleanChecklist(card.checklist) as Prisma.InputJsonValue,
        assigneeIds: await boardMemberIds(boardId, card.assigneeIds),
        startDate: parseOptionalDate(card.startDate),
        recurrence: isRecurrence(card.recurrence) ? card.recurrence : '',
        estimateMinutes: minutesOr0(card.estimateMinutes),
        customFields: cleanCustomFieldValues(card.customFields, fieldDefs) as Prisma.InputJsonValue,
        // timeSpentMinutes is kept by the time entries themselves, never restored from a snapshot
      };
      if (existing) {
        await tx.card.update({ where: { id: card.id }, data });
      } else {
        const createdAt = card.createdAt ? new Date(card.createdAt) : new Date();
        await tx.card.create({
          data: {
            id: card.id, boardId, columnId: op.columnId, order: 0, ...data,
            ...(isNaN(createdAt.getTime()) ? {} : { createdAt }),
          },
        });
      }
    }

    // 3. Removals
    for (const op of ops) {
      if (op.type === 'deleteCard') {
        assertId(op.cardId);
        await tx.card.deleteMany({ where: { id: op.cardId, boardId } });
      } else if (op.type === 'deleteColumn') {
        assertId(op.columnId);
        await tx.column.deleteMany({ where: { id: op.columnId, boardId } });
      }
    }

    // 4. Positions
    for (const op of ops) {
      if (op.type === 'setCardOrder') {
        assertId(op.columnId);
        const column = await tx.column.findUnique({ where: { id: op.columnId } });
        if (column?.boardId !== boardId || !Array.isArray(op.cardIds)) continue;
        for (let i = 0; i < op.cardIds.length; i++) {
          assertId(op.cardIds[i]);
          await tx.card.updateMany({ where: { id: op.cardIds[i], boardId }, data: { columnId: op.columnId, order: i } });
        }
      } else if (op.type === 'setColumnOrder' && Array.isArray(op.columnIds)) {
        for (let i = 0; i < op.columnIds.length; i++) {
          assertId(op.columnIds[i]);
          await tx.column.updateMany({ where: { id: op.columnIds[i], boardId }, data: { order: i } });
        }
      }
    }
  }, { timeout: 30000, maxWait: 10000 });

  await logActivity(boardId, user.id, 'undo_redo', { changes: ops.length });
}

// ── Member Actions ──────────────────────────────────────────────────────────

export async function inviteMemberAction(boardId: string, email: string, role: 'Admin' | 'Member') {
  const authUser = await getAuthUser();
  await verifyBoardAccess(boardId, authUser.id, 'Admin');

  const board = await prisma.board.findUnique({ where: { id: boardId } });
  if (!board) throw new Error("Board not found");

  email = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error("Please enter a valid email address");
  }
  if (role !== 'Admin' && role !== 'Member') throw new Error("Invalid role");
  // Each invite sends an email, so cap how many one person can send
  await enforce(`invite:${authUser.id}`, LIMITS.invites, "Too many invites. Please try again later.");

  let invitedUser = await prisma.user.findUnique({ where: { email } });

  if (!invitedUser) {
    invitedUser = await prisma.user.create({
      data: {
        email,
        name: email.split('@')[0],
        username: email.split('@')[0] + '_' + Math.random().toString(36).substring(2, 8),
      }
    });
  }

  try {
    await prisma.member.create({
      data: { boardId, userId: invitedUser.id, role }
    });
  } catch (e) {
    console.error("User is already a member", e);
  }

  await logActivity(boardId, authUser.id, 'member_invited', { email, role });
  await logAuditEvent(authUser.id, 'member_invited', boardId, { email, role });

  try {
    const appUrl = process.env.NEXTAUTH_URL || "http://localhost:3000";
    const inviteLink = `${appUrl}/login`;

    await getResend().emails.send({
      from: process.env.EMAIL_FROM || "magiclink@theeditorsingh.com",
      to: email,
      subject: `You have been invited to join the board "${board.title}"`,
      html: `<p>${escapeHtml(authUser.name || authUser.email || 'Someone')} has invited you to collaborate on the board <strong>${escapeHtml(board.title)}</strong> in Kordit.</p>
             <p>Click the link below to sign in or create an account to access the board:</p>
             <p><a href="${inviteLink}"><strong>Join Board</strong></a></p>
             <p>If you don't have an account, one has been reserved for you. Just sign in with this email!</p>`,
    });
  } catch (error) {
    console.error("Failed to send invite email", error);
    throw new Error("Failed to send invite email.");
  }

  await createNotification({
    userId: invitedUser.id,
    actorId: authUser.id,
    boardId,
    type: 'invitation',
    message: `${authUser.name || authUser.email || 'A teammate'} invited you to “${board.title}”`,
  });

  revalidatePath('/');
}

export async function removeMemberAction(boardId: string, userId: string) {
  const authUser = await getAuthUser();
  await verifyBoardAccess(boardId, authUser.id, 'Admin');

  const memberToRemove = await prisma.member.findUnique({ 
    where: { boardId_userId: { boardId, userId } } 
  });
  if (!memberToRemove) throw new Error("Member not found");

  const board = await prisma.board.findUnique({ where: { id: boardId } });
  if (board?.ownerId === userId) {
    throw new Error("Cannot remove the board owner");
  }

  await prisma.member.delete({ 
    where: { boardId_userId: { boardId, userId } } 
  });
  await logActivity(boardId, authUser.id, 'member_removed', { removedUserId: userId });
  await logAuditEvent(authUser.id, 'member_removed', boardId, { removedUserId: userId });
  revalidatePath('/');
}

// ── Comment Actions ─────────────────────────────────────────────────────────

export async function addCommentAction(boardId: string, cardId: string, content: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const card = await prisma.card.findUnique({ where: { id: cardId } });
  if (card?.boardId !== boardId) throw new Error("Unauthorized");

  content = typeof content === 'string' ? content.trim() : '';
  if (!content || content.length > 5000) throw new Error("Comment must be 1-5000 characters");

  const comment = await prisma.comment.create({
    data: { cardId, userId: user.id, content },
    include: { user: { select: { name: true, username: true, image: true } } }
  });

  const actor = user.name || user.email || 'A teammate';
  const assigneeIds = Array.isArray(card.assigneeIds)
    ? card.assigneeIds.filter((id): id is string => typeof id === 'string')
    : [];
  const usernames = mentionedUsernames(content);
  const mentionedMembers = usernames.length
    ? await prisma.member.findMany({
        where: { boardId, user: { username: { in: usernames, mode: 'insensitive' } } },
        select: { userId: true },
      })
    : [];
  const mentionedIds = new Set(mentionedMembers.map((member) => member.userId));
  const recipients = new Set([...assigneeIds, ...mentionedIds]);
  recipients.delete(user.id);
  await createNotifications([...recipients].map((userId) => ({
    userId,
    actorId: user.id,
    boardId,
    cardId,
    type: mentionedIds.has(userId) ? 'mention' : 'comment',
    message: mentionedIds.has(userId)
      ? `${actor} mentioned you on “${card.title}”`
      : `${actor} commented on “${card.title}”: ${content.slice(0, 90)}`,
  })));

  await logActivity(boardId, user.id, 'comment_added', { cardId, preview: content.substring(0, 50) }, cardId);
  emitBoardEvent(boardId, 'comment.added', {
    comment: { id: comment.id, cardId, content, createdAt: comment.createdAt.toISOString(), author: comment.user },
    card: serializeCard(card),
  });
  revalidatePath('/');
  return comment;
}

export async function deleteCommentAction(boardId: string, commentId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);

  const comment = await prisma.comment.findUnique({ where: { id: commentId } });
  if (!comment || comment.userId !== user.id) throw new Error("Unauthorized");

  await prisma.comment.delete({ where: { id: commentId } });
  revalidatePath('/');
}

// ── Automation Actions ──────────────────────────────────────────────────────

export async function createAutomationAction(
  boardId: string,
  name: string,
  trigger: string,
  condition: Record<string, unknown>,
  action: string,
  actionConfig: Record<string, unknown>
) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');

  const cleanName = cleanString(name, 100).trim();
  if (!cleanName) throw new Error("Automation name is required");
  if (!AUTOMATION_TRIGGERS.includes(trigger)) throw new Error("Invalid trigger");
  if (!AUTOMATION_ACTIONS.includes(action)) throw new Error("Invalid action");
  const clean = cleanAutomationConfig(condition, actionConfig);

  const automation = await prisma.automation.create({
    data: { boardId, name: cleanName, trigger, condition: clean.condition, action, actionConfig: clean.actionConfig }
  });

  await logActivity(boardId, user.id, 'automation_created', { name, trigger, action });
  revalidatePath('/');
  return automation;
}

export async function updateAutomationAction(boardId: string, automationId: string, updates: Record<string, unknown>) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');

  const auto = await prisma.automation.findUnique({ where: { id: automationId } });
  if (auto?.boardId !== boardId) throw new Error("Unauthorized");

  if (!updates || typeof updates !== 'object') throw new Error("Invalid request");
  const data: Prisma.AutomationUpdateInput = {};
  if (updates.name !== undefined) {
    const name = cleanString(updates.name, 100).trim();
    if (!name) throw new Error("Automation name is required");
    data.name = name;
  }
  if (updates.isActive !== undefined) data.isActive = updates.isActive === true;
  if (updates.trigger !== undefined) {
    if (typeof updates.trigger !== 'string' || !AUTOMATION_TRIGGERS.includes(updates.trigger)) throw new Error("Invalid trigger");
    data.trigger = updates.trigger;
  }
  if (updates.action !== undefined) {
    if (typeof updates.action !== 'string' || !AUTOMATION_ACTIONS.includes(updates.action)) throw new Error("Invalid action");
    data.action = updates.action;
  }
  if (updates.condition !== undefined || updates.actionConfig !== undefined) {
    const clean = cleanAutomationConfig(updates.condition ?? auto.condition, updates.actionConfig ?? auto.actionConfig);
    if (updates.condition !== undefined) data.condition = clean.condition;
    if (updates.actionConfig !== undefined) data.actionConfig = clean.actionConfig;
  }

  await prisma.automation.update({ where: { id: automationId }, data });
  revalidatePath('/');
}

export async function deleteAutomationAction(boardId: string, automationId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');

  const auto = await prisma.automation.findUnique({ where: { id: automationId } });
  if (auto?.boardId !== boardId) throw new Error("Unauthorized");

  await prisma.automation.delete({ where: { id: automationId } });
  revalidatePath('/');
}

// ── Board Label Library Actions ─────────────────────────────────────────────

export async function getBoardLabelsAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  return prisma.boardLabel.findMany({
    where: { boardId },
    orderBy: { createdAt: 'desc' },
  });
}

export async function upsertBoardLabelAction(boardId: string, name: string, color: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) throw new Error('Label name cannot be empty');
  if (trimmed.length > 50) throw new Error('Label name must be at most 50 characters');
  if (typeof color !== 'string' || !isHexColor(color)) throw new Error('Invalid colour');
  return prisma.boardLabel.upsert({
    where: { boardId_name: { boardId, name: trimmed } },
    update: { color },
    create: { boardId, name: trimmed, color },
  });
}

export async function deleteBoardLabelAction(boardId: string, labelId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  // Only the entry in the board's label list goes. Cards keep their own copy of
  // the label, so nothing already on a card changes.
  await prisma.boardLabel.deleteMany({ where: { id: labelId, boardId } });
}

// ── Custom Fields ───────────────────────────────────────────────────────────

const FIELD_TYPES = ['text', 'number', 'date', 'select', 'checkbox'];
const MAX_FIELDS_PER_BOARD = 30;

function cleanFieldOptions(type: string, options: unknown) {
  if (type !== 'select') return [];
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  return options.slice(0, 50)
    .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object')
    .map((o) => ({
      id: isId(o.id) ? o.id : crypto.randomUUID(),
      label: cleanString(o.label, 50).trim(),
      color: typeof o.color === 'string' && isHexColor(o.color) ? o.color : '#8993A4',
    }))
    .filter((o) => o.label && !seen.has(o.id) && seen.add(o.id));
}

export async function createCustomFieldAction(boardId: string, name: string, type: string, options: unknown = []) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  const cleanName = cleanString(name, 50).trim();
  if (!cleanName) throw new Error("Field name is required");
  if (!FIELD_TYPES.includes(type)) throw new Error("Invalid field type");
  const count = await prisma.customField.count({ where: { boardId } });
  if (count >= MAX_FIELDS_PER_BOARD) throw new Error(`A board can have at most ${MAX_FIELDS_PER_BOARD} fields`);
  const field = await prisma.customField.create({
    data: { boardId, name: cleanName, type, options: cleanFieldOptions(type, options), order: count },
  });
  await logActivity(boardId, user.id, 'custom_field_created', { name: cleanName, type });
  return { id: field.id, name: field.name, type: field.type, options: field.options };
}

export async function updateCustomFieldAction(boardId: string, fieldId: string, updates: { name?: string; options?: unknown }) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  const field = isId(fieldId) ? await prisma.customField.findUnique({ where: { id: fieldId } }) : null;
  if (field?.boardId !== boardId) throw new Error("Unauthorized");
  const data: Prisma.CustomFieldUpdateInput = {};
  if (updates?.name !== undefined) {
    const cleanName = cleanString(updates.name, 50).trim();
    if (!cleanName) throw new Error("Field name is required");
    data.name = cleanName;
  }
  if (updates?.options !== undefined) data.options = cleanFieldOptions(field.type, updates.options);
  if (Object.keys(data).length) await prisma.customField.update({ where: { id: fieldId }, data });
}

/** Removes the field and its value from every card on the board. */
export async function deleteCustomFieldAction(boardId: string, fieldId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  const field = isId(fieldId) ? await prisma.customField.findUnique({ where: { id: fieldId } }) : null;
  if (field?.boardId !== boardId) throw new Error("Unauthorized");
  await prisma.$transaction([
    prisma.customField.delete({ where: { id: fieldId } }),
    // jsonb "-" drops the key; parameterised, so the id cannot break out of the query
    prisma.$executeRaw`UPDATE "Card" SET "customFields" = "customFields" - ${fieldId} WHERE "boardId" = ${boardId} AND "customFields" ? ${fieldId}`,
  ]);
  await logActivity(boardId, user.id, 'custom_field_deleted', { name: field.name });
}

// ── Card Dependencies ───────────────────────────────────────────────────────

/** True when `toCardId` already (transitively) blocks `fromCardId`, so adding from→to would loop. */
async function wouldCreateCycle(boardId: string, fromCardId: string, toCardId: string) {
  const edges = await prisma.cardRelation.findMany({ where: { boardId, type: 'blocks' }, select: { fromCardId: true, toCardId: true } });
  const next = new Map<string, string[]>();
  for (const e of edges) {
    if (!next.has(e.fromCardId)) next.set(e.fromCardId, []);
    next.get(e.fromCardId)!.push(e.toCardId);
  }
  const stack = [toCardId];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (id === fromCardId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return false;
}

/** "blocks": fromCard must be finished before toCard. "relates": a plain link (stored once). */
export async function addCardRelationAction(boardId: string, fromCardId: string, toCardId: string, type: 'blocks' | 'relates') {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  if (type !== 'blocks' && type !== 'relates') throw new Error("Invalid link type");
  if (!isId(fromCardId) || !isId(toCardId) || fromCardId === toCardId) throw new Error("Pick a different card");
  const cards = await prisma.card.findMany({ where: { id: { in: [fromCardId, toCardId] }, boardId }, select: { id: true, title: true } });
  if (cards.length !== 2) throw new Error("Both cards must be on this board");

  const existing = await prisma.cardRelation.findFirst({
    where: {
      boardId,
      OR: [
        { fromCardId, toCardId },
        { fromCardId: toCardId, toCardId: fromCardId, type: 'relates' },
      ],
    },
  });
  if (existing) throw new Error("These cards are already linked");
  if (type === 'blocks' && await wouldCreateCycle(boardId, fromCardId, toCardId)) {
    throw new Error("That would make the cards block each other");
  }
  const relation = await prisma.cardRelation.create({ data: { boardId, fromCardId, toCardId, type } });
  await logActivity(boardId, user.id, 'card_linked', { type, from: cards.find((c) => c.id === fromCardId)?.title, to: cards.find((c) => c.id === toCardId)?.title }, toCardId);
  return { id: relation.id, type, fromCardId, toCardId };
}

export async function removeCardRelationAction(boardId: string, relationId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  if (!isId(relationId)) throw new Error("Invalid request");
  await prisma.cardRelation.deleteMany({ where: { id: relationId, boardId } });
}

// ── Public share link ───────────────────────────────────────────────────────

/** Creates (or replaces) the board's read-only public link. Admins only. */
export async function createShareLinkAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  const { randomBytes } = await import('node:crypto');
  const shareToken = randomBytes(18).toString('base64url');
  await prisma.board.update({ where: { id: boardId }, data: { shareToken } });
  await logAuditEvent(user.id, 'share_link_created', boardId, { boardId });
  return shareToken;
}

export async function revokeShareLinkAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  await prisma.board.update({ where: { id: boardId }, data: { shareToken: null } });
  await logAuditEvent(user.id, 'share_link_revoked', boardId, { boardId });
}

/** The current link token for admins (members don't see it). */
export async function getShareLinkAction(boardId: string) {
  const user = await getAuthUser();
  const member = await prisma.member.findUnique({ where: { boardId_userId: { boardId, userId: user.id } } });
  if (member?.role !== 'Admin') return null;
  const board = await prisma.board.findUnique({ where: { id: boardId }, select: { shareToken: true } });
  return board?.shareToken ?? null;
}

// ── Time tracking ───────────────────────────────────────────────────────────

const timeEntrySelect = {
  id: true, startedAt: true, endedAt: true, minutes: true, note: true, userId: true,
  user: { select: { name: true, username: true } },
} as const;

async function cardOnBoard(boardId: string, cardId: string) {
  const card = isId(cardId) ? await prisma.card.findUnique({ where: { id: cardId }, select: { id: true, boardId: true } }) : null;
  if (card?.boardId !== boardId) throw new Error("Unauthorized");
  return card;
}

/** Recomputes the card's logged total from its finished entries. */
async function refreshTimeSpent(cardId: string) {
  const sum = await prisma.timeEntry.aggregate({ where: { cardId, endedAt: { not: null } }, _sum: { minutes: true } });
  const total = Math.min(sum._sum.minutes ?? 0, 2_000_000_000);
  await prisma.card.update({ where: { id: cardId }, data: { timeSpentMinutes: total } });
  return total;
}

function shapeEntry(e: { id: string; startedAt: Date; endedAt: Date | null; minutes: number; note: string; userId: string; user: { name: string | null; username: string | null } }) {
  return { ...e, startedAt: e.startedAt.toISOString(), endedAt: e.endedAt?.toISOString() ?? null };
}

export async function getTimeEntriesAction(boardId: string, cardId: string) {
  const user = await getAuthUser();
  const member = await prisma.member.findUnique({ where: { boardId_userId: { boardId, userId: user.id } } });
  if (!member) throw new Error("Unauthorized");
  await cardOnBoard(boardId, cardId);
  const entries = await prisma.timeEntry.findMany({ where: { cardId }, orderBy: { startedAt: 'desc' }, take: 200, select: timeEntrySelect });
  return entries.map(shapeEntry);
}

/** Starts a timer on the card. Any timer the user has running elsewhere is stopped first. */
export async function startTimerAction(boardId: string, cardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  await cardOnBoard(boardId, cardId);
  const running = await prisma.timeEntry.findMany({ where: { userId: user.id, endedAt: null } });
  for (const entry of running) {
    const ended = new Date();
    await prisma.timeEntry.update({
      where: { id: entry.id },
      data: { endedAt: ended, minutes: Math.max(1, Math.round((ended.getTime() - entry.startedAt.getTime()) / 60000)) },
    });
    await refreshTimeSpent(entry.cardId);
  }
  const entry = await prisma.timeEntry.create({ data: { cardId, userId: user.id, startedAt: new Date() }, select: timeEntrySelect });
  return shapeEntry(entry);
}

export async function stopTimerAction(boardId: string, entryId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  const entry = isId(entryId) ? await prisma.timeEntry.findUnique({ where: { id: entryId }, include: { card: { select: { boardId: true } } } }) : null;
  if (!entry || entry.userId !== user.id || entry.card.boardId !== boardId) throw new Error("Unauthorized");
  if (entry.endedAt) return { total: await refreshTimeSpent(entry.cardId) };
  const ended = new Date();
  // Timers left running for days are capped at 12 hours; edit the entry if it was really longer
  const minutes = Math.min(12 * 60, Math.max(1, Math.round((ended.getTime() - entry.startedAt.getTime()) / 60000)));
  await prisma.timeEntry.update({ where: { id: entryId }, data: { endedAt: ended, minutes } });
  return { total: await refreshTimeSpent(entry.cardId) };
}

/** Logs time after the fact ("1h 30m on this yesterday"). */
export async function addTimeEntryAction(boardId: string, cardId: string, minutes: number, note: string = '') {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id);
  await cardOnBoard(boardId, cardId);
  const clean = cleanMinutes(minutes);
  if (clean < 1) throw new Error("Enter at least one minute");
  const ended = new Date();
  await prisma.timeEntry.create({
    data: { cardId, userId: user.id, startedAt: new Date(ended.getTime() - clean * 60000), endedAt: ended, minutes: clean, note: cleanString(note, 200).trim() },
  });
  return { total: await refreshTimeSpent(cardId) };
}

export async function deleteTimeEntryAction(boardId: string, entryId: string) {
  const user = await getAuthUser();
  const member = await verifyBoardAccess(boardId, user.id);
  const entry = isId(entryId) ? await prisma.timeEntry.findUnique({ where: { id: entryId }, include: { card: { select: { boardId: true } } } }) : null;
  if (!entry || entry.card.boardId !== boardId) throw new Error("Unauthorized");
  // Your own entries, or anyone's if you are a board admin
  if (entry.userId !== user.id && member.role !== 'Admin') throw new Error("You can only remove your own time");
  await prisma.timeEntry.delete({ where: { id: entryId } });
  return { total: await refreshTimeSpent(entry.cardId) };
}

// ── Import ──────────────────────────────────────────────────────────────────

function withFreshIds(list: unknown): Record<string, unknown>[] {
  return Array.isArray(list)
    ? list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').slice(0, 200).map((x) => ({ ...x, id: crypto.randomUUID() }))
    : [];
}

/**
 * Creates a new board from an already-parsed import (see utils/importExport.ts).
 * The shape is checked again here: the browser's parsing is a convenience, not a guarantee.
 */
export async function importBoardAction(payload: unknown, workspaceId?: string | null) {
  const user = await getAuthUser();
  const { IMPORT_LIMITS } = await import('@/utils/importExport');
  await enforce(`import:${user.id}`, { limit: 20, windowMs: 60 * 60 * 1000 }, "Too many imports. Please try again later.");
  if (!payload || typeof payload !== 'object') throw new Error("Nothing to import");
  const raw = payload as { title?: unknown; columns?: unknown };
  const columnsIn = Array.isArray(raw.columns) ? raw.columns.slice(0, IMPORT_LIMITS.columns) : [];
  if (columnsIn.length === 0) throw new Error("The file has no columns to import");

  let total = 0;
  const columns = columnsIn.map((c, idx) => {
    const col = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const cardsIn = Array.isArray(col.cards) ? col.cards.slice(0, IMPORT_LIMITS.cardsPerColumn) : [];
    const cards = [];
    for (const cr of cardsIn) {
      if (total >= IMPORT_LIMITS.totalCards) break;
      const card = (cr && typeof cr === 'object' ? cr : {}) as Record<string, unknown>;
      const title = cleanString(card.title, MAX_CARD_TITLE).trim();
      if (!title) continue;
      let due: Date | null = null, start: Date | null = null;
      try { due = parseOptionalDate(card.dueDate); } catch { /* skip bad date */ }
      try { start = parseOptionalDate(card.startDate); } catch { /* skip bad date */ }
      cards.push({
        title,
        description: cleanString(card.description, MAX_DESCRIPTION),
        priority: typeof card.priority === 'string' && PRIORITIES.includes(card.priority) ? card.priority : 'none',
        dueDate: due,
        startDate: start,
        completedAt: card.completed === true ? new Date() : null,
        labels: cleanLabels(withFreshIds(card.labels)) as Prisma.InputJsonValue,
        checklist: cleanChecklist(withFreshIds(card.checklist)) as Prisma.InputJsonValue,
        order: cards.length,
      });
      total++;
    }
    return {
      title: cleanString(col.title, 100).trim() || 'Untitled',
      color: typeof col.color === 'string' && isHexColor(col.color) ? col.color : '#0052CC',
      order: idx,
      cards,
    };
  });

  const title = cleanString(raw.title, 200).trim() || 'Imported board';
  const board = await createBoardAction(title, columns.map((c) => ({ title: c.title, color: c.color })), workspaceId);
  const created = [...board.columns].sort((a, b) => a.order - b.order);
  const rows = columns.flatMap((col, i) => col.cards.map((card) => ({ ...card, boardId: board.id, columnId: created[i].id })));
  for (let i = 0; i < rows.length; i += 500) {
    await prisma.card.createMany({ data: rows.slice(i, i + 500) });
  }
  await logActivity(board.id, user.id, 'board_imported', { cards: rows.length });
  revalidatePath('/');
  return { slug: board.slug, id: board.id, cards: rows.length };
}
