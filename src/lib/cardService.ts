/**
 * Card changes, shared by the server actions (signed-in users) and the REST API
 * (API tokens). Callers must have authenticated the actor; every function here
 * checks the actor's access to the board itself.
 *
 * Not a 'use server' module on purpose: nothing here may become a client-callable
 * endpoint, because the functions trust the `actor` they are given.
 */
import type { Prisma, Card as CardRow } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { Actor, actorName, verifyBoardAccess } from '@/lib/boardAccess';
import { sanitizeColumnSettings } from '@/utils/columnSettings';
import { isHexColor } from '@/utils/boardBackground';
import { createNotification, createNotifications } from '@/lib/notifications';
import { emitBoardEvent } from '@/lib/webhooks';
import { isRecurrence, shiftForNextOccurrence } from '@/utils/recurrence';
import {
  MAX_CARD_TITLE, MAX_DESCRIPTION, MAX_LIST_ITEMS, PRIORITIES,
  cleanString, parseOptionalDate, cleanLabels, cleanChecklist, cleanCoverImage, cleanCoverColor,
  cleanMinutes, cleanCustomFieldValues, toFieldDefs, isId,
} from '@/lib/sanitize';
import type { Recurrence } from '@/types';

export interface ChangeOptions {
  /** The user's Date#getTimezoneOffset(), so repeating cards follow their calendar */
  tzOffsetMinutes?: number;
}

// ── Shared helpers ──────────────────────────────────────────────────────────

export async function logActivity(boardId: string, userId: string, action: string, details: Record<string, unknown> = {}, cardId?: string) {
  await prisma.activity.create({
    data: { boardId, userId, action, details: details as Prisma.InputJsonValue, cardId }
  });
}

/** Keeps only ids of people who are members of the board (no notifying strangers). */
export async function boardMemberIds(boardId: string, ids: unknown): Promise<string[]> {
  if (!Array.isArray(ids)) return [];
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === 'string'))].slice(0, MAX_LIST_ITEMS);
  if (!wanted.length) return [];
  const members = await prisma.member.findMany({ where: { boardId, userId: { in: wanted } }, select: { userId: true } });
  const allowed = new Set(members.map((m) => m.userId));
  return wanted.filter((id) => allowed.has(id));
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

function labelNames(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((l) => (l && typeof l === 'object' && typeof (l as { name?: unknown }).name === 'string' ? (l as { name: string }).name.toLowerCase() : '')).filter(Boolean)
    : [];
}

/** A card as sent to webhooks and the REST API. */
export function serializeCard(card: CardRow) {
  return {
    id: card.id,
    boardId: card.boardId,
    columnId: card.columnId,
    title: card.title,
    description: card.description,
    priority: card.priority,
    labels: card.labels,
    checklist: card.checklist,
    assigneeIds: card.assigneeIds,
    customFields: card.customFields,
    dueDate: card.dueDate?.toISOString() ?? null,
    startDate: card.startDate?.toISOString() ?? null,
    reminderAt: card.reminderAt?.toISOString() ?? null,
    completedAt: card.completedAt?.toISOString() ?? null,
    recurrence: card.recurrence,
    estimateMinutes: card.estimateMinutes,
    timeSpentMinutes: card.timeSpentMinutes,
    order: card.order,
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
  };
}

// ── Repeating cards ─────────────────────────────────────────────────────────

/**
 * Called when a repeating card is completed: creates the next copy (dates moved
 * forward, checklist reset) and takes the repeat rule off the finished card, so
 * ticking it again does not make a second copy. Returns the new card's id.
 */
export async function spawnNextRecurrence(card: CardRow, completedAt: Date, actorId: string, opts: ChangeOptions = {}) {
  const rule = card.recurrence as Recurrence;
  if (!isRecurrence(rule) || !rule) return null;
  const next = shiftForNextOccurrence(rule, { dueDate: card.dueDate, startDate: card.startDate, reminderAt: card.reminderAt }, completedAt, opts.tzOffsetMinutes);
  if (!next) return null;

  // A card finished by landing in a "completed" column starts over in the board's first column
  const column = await prisma.column.findUnique({ where: { id: card.columnId } });
  let columnId = card.columnId;
  if (column && sanitizeColumnSettings(column.settings).autoComplete) {
    const first = await prisma.column.findFirst({ where: { boardId: card.boardId }, orderBy: { order: 'asc' } });
    if (first) columnId = first.id;
  }
  const last = await prisma.card.aggregate({ where: { columnId }, _max: { order: true } });
  const checklist = (Array.isArray(card.checklist) ? card.checklist : []).map((item) =>
    item && typeof item === 'object' ? { ...(item as object), done: false } : item);

  const [copy] = await prisma.$transaction([
    prisma.card.create({
      data: {
        title: card.title,
        description: card.description,
        priority: card.priority,
        labels: card.labels as Prisma.InputJsonValue,
        checklist: checklist as Prisma.InputJsonValue,
        assigneeIds: card.assigneeIds as Prisma.InputJsonValue,
        customFields: card.customFields as Prisma.InputJsonValue,
        coverImage: card.coverImage,
        coverColor: card.coverColor,
        estimateMinutes: card.estimateMinutes,
        recurrence: rule,
        dueDate: next.dueDate,
        startDate: next.startDate,
        reminderAt: next.reminderAt,
        boardId: card.boardId,
        columnId,
        order: (last._max.order ?? -1) + 1,
      },
    }),
    prisma.card.update({ where: { id: card.id }, data: { recurrence: '' } }),
  ]);
  await logActivity(card.boardId, actorId, 'card_recurred', { cardTitle: card.title, nextDue: next.dueDate.toISOString() }, copy.id);
  emitBoardEvent(card.boardId, 'card.created', { card: serializeCard(copy), reason: 'recurrence' });
  return copy.id;
}

/** Everything that follows a card becoming completed. */
async function afterCompleted(cardId: string, actor: Actor, opts: ChangeOptions, runTriggers: boolean) {
  const card = await prisma.card.findUnique({ where: { id: cardId } });
  if (!card?.completedAt) return;
  emitBoardEvent(card.boardId, 'card.completed', { card: serializeCard(card) });
  if (runTriggers) await runAutomations(card.boardId, 'card_completed', { cardId, actor });
  const fresh = await prisma.card.findUnique({ where: { id: cardId } });
  if (fresh?.completedAt && fresh.recurrence) await spawnNextRecurrence(fresh, fresh.completedAt, actor.id, opts);
}

// ── Create ──────────────────────────────────────────────────────────────────

export interface CreateCardInput {
  title: string;
  description?: string;
  dueDate?: string | null;
  startDate?: string | null;
  priority?: string;
  labels?: unknown;
  assigneeIds?: unknown;
}

export async function createCard(actor: Actor, boardId: string, columnId: string, input: CreateCardInput) {
  await verifyBoardAccess(boardId, actor.id);
  const trimmedTitle = typeof input.title === 'string' ? input.title.trim() : '';
  if (!trimmedTitle || trimmedTitle.length > MAX_CARD_TITLE) throw new Error("Card title must be 1-500 characters");
  if (input.priority !== undefined && !PRIORITIES.includes(input.priority)) throw new Error("Invalid priority");

  const column = isId(columnId) ? await prisma.column.findUnique({ where: { id: columnId } }) : null;
  if (column?.boardId !== boardId) throw new Error("Unauthorized");
  // The column can give its new cards a starting priority and label
  const colSettings = sanitizeColumnSettings(column.settings);

  const lastCard = await prisma.card.findFirst({
    where: { columnId },
    orderBy: { order: 'desc' }
  });

  const labels = input.labels !== undefined ? cleanLabels(input.labels) : colSettings.defaultLabel ? [colSettings.defaultLabel] : undefined;
  const assigneeIds = input.assigneeIds !== undefined ? await boardMemberIds(boardId, input.assigneeIds) : undefined;

  const card = await prisma.card.create({
    data: {
      title: trimmedTitle,
      description: cleanString(input.description ?? '', MAX_DESCRIPTION),
      boardId,
      columnId,
      order: lastCard ? lastCard.order + 1 : 0,
      dueDate: parseOptionalDate(input.dueDate),
      startDate: parseOptionalDate(input.startDate),
      priority: input.priority ?? colSettings.defaultPriority ?? 'none',
      ...(labels ? { labels: labels as Prisma.InputJsonValue } : {}),
      ...(assigneeIds ? { assigneeIds } : {}),
    }
  });

  await logActivity(boardId, actor.id, 'card_created', { cardTitle: trimmedTitle, columnId }, card.id);
  emitBoardEvent(boardId, 'card.created', { card: serializeCard(card) });
  await runAutomations(boardId, 'card_created', { cardId: card.id, columnId, actor });
  return card;
}

// ── Update ──────────────────────────────────────────────────────────────────

export async function updateCard(actor: Actor, boardId: string, cardId: string, updates: Record<string, unknown>, opts: ChangeOptions = {}) {
  await verifyBoardAccess(boardId, actor.id);

  const card = isId(cardId) ? await prisma.card.findUnique({
    where: { id: cardId },
    include: { board: { select: { title: true } } },
  }) : null;
  if (card?.boardId !== boardId) throw new Error("Unauthorized");

  if (!updates || typeof updates !== 'object') throw new Error("Invalid request");
  const data: Prisma.CardUpdateInput = {};
  if (updates.title !== undefined) {
    const title = typeof updates.title === 'string' ? updates.title.trim() : '';
    if (!title || title.length > MAX_CARD_TITLE) throw new Error("Card title must be 1-500 characters");
    data.title = title;
  }
  if (updates.description !== undefined) data.description = cleanString(updates.description, MAX_DESCRIPTION);
  if (updates.priority !== undefined) {
    if (typeof updates.priority !== 'string' || !PRIORITIES.includes(updates.priority)) throw new Error("Invalid priority");
    data.priority = updates.priority;
  }
  if (updates.coverImage !== undefined) data.coverImage = cleanCoverImage(updates.coverImage);
  if (updates.coverColor !== undefined) data.coverColor = cleanCoverColor(updates.coverColor);

  if (updates.dueDate !== undefined) data.dueDate = parseOptionalDate(updates.dueDate);
  if (updates.startDate !== undefined) data.startDate = parseOptionalDate(updates.startDate);
  if (updates.reminderAt !== undefined) data.reminderAt = parseOptionalDate(updates.reminderAt);
  if (updates.completedAt !== undefined) data.completedAt = parseOptionalDate(updates.completedAt);
  if (updates.recurrence !== undefined) {
    if (!isRecurrence(updates.recurrence)) throw new Error("Invalid repeat rule");
    data.recurrence = updates.recurrence;
  }
  if (updates.estimateMinutes !== undefined) data.estimateMinutes = cleanMinutes(updates.estimateMinutes);

  if (updates.labels !== undefined) data.labels = cleanLabels(updates.labels) as Prisma.InputJsonValue;
  if (updates.checklist !== undefined) data.checklist = cleanChecklist(updates.checklist) as Prisma.InputJsonValue;
  if (updates.assigneeIds !== undefined) data.assigneeIds = await boardMemberIds(boardId, updates.assigneeIds);
  if (updates.customFields !== undefined) {
    const defs = toFieldDefs(await prisma.customField.findMany({ where: { boardId } }));
    data.customFields = cleanCustomFieldValues(updates.customFields, defs) as Prisma.InputJsonValue;
  }

  const changedFields = Object.keys(data);
  if (changedFields.length === 0) return card;

  const updated = await prisma.card.update({ where: { id: cardId }, data });
  const actorLabel = actorName(actor);

  // Newly assigned people hear about it
  let addedAssignees: string[] = [];
  if (Array.isArray(data.assigneeIds)) {
    const previous = stringIds(card.assigneeIds);
    addedAssignees = (data.assigneeIds as string[]).filter((id) => !previous.includes(id));
    if (addedAssignees.length) {
      await createNotifications(addedAssignees.map((userId) => ({
        userId,
        actorId: actor.id,
        boardId,
        cardId,
        type: 'assignment' as const,
        message: `${actorLabel} assigned you to “${card.title}” on ${card.board.title}`,
      })));
    }
  }

  await logActivity(boardId, actor.id, 'card_updated', { cardId, fields: changedFields }, cardId);
  emitBoardEvent(boardId, 'card.updated', { card: serializeCard(updated), fields: changedFields });

  // Automation triggers, compared against the card before this change
  if (data.checklist) {
    const list = data.checklist as { done: boolean }[];
    if (list.length > 0 && list.every((item) => item.done)) {
      await runAutomations(boardId, 'checklist_completed', { cardId, actor });
    }
  }
  if (data.labels) {
    const before = new Set(labelNames(card.labels));
    const added = labelNames(data.labels).filter((name) => !before.has(name));
    if (added.length) await runAutomations(boardId, 'label_added', { cardId, actor, labelNames: added });
  }
  if (addedAssignees.length) {
    await runAutomations(boardId, 'card_assigned', { cardId, actor, memberIds: addedAssignees });
  }
  if (typeof data.priority === 'string' && data.priority !== card.priority) {
    await runAutomations(boardId, 'priority_changed', { cardId, actor, priority: data.priority });
  }
  if (data.completedAt && !card.completedAt) {
    await afterCompleted(cardId, actor, opts, true);
  }

  return (await prisma.card.findUnique({ where: { id: cardId } })) ?? updated;
}

// ── Move within a board ─────────────────────────────────────────────────────

export async function moveCard(actor: Actor, cardId: string, destColId: string, newOrder: number, opts: ChangeOptions = {}) {
  const card = isId(cardId) ? await prisma.card.findUnique({ where: { id: cardId } }) : null;
  if (!card) throw new Error("Card not found");
  await verifyBoardAccess(card.boardId, actor.id);
  if (!isId(destColId)) throw new Error("Invalid request");
  newOrder = Math.max(0, Math.floor(Number(newOrder) || 0));

  // Trust the database, not the client, for where the card currently is,
  // and make sure the destination column is on the same board.
  const sourceColId = card.columnId;
  let completeOnArrival = false;
  if (destColId !== sourceColId) {
    const destColumn = await prisma.column.findUnique({ where: { id: destColId } });
    if (destColumn?.boardId !== card.boardId) throw new Error("Unauthorized");
    // Column setting: cards moved here are marked completed
    completeOnArrival = !!sanitizeColumnSettings(destColumn.settings).autoComplete && !card.completedAt;
  }

  if (sourceColId === destColId) {
    // Reorder within the same column
    const colCards = await prisma.card.findMany({ where: { columnId: sourceColId }, orderBy: { order: 'asc' } });
    const filtered = colCards.filter(c => c.id !== cardId);
    const movedCard = colCards.find(c => c.id === cardId)!;
    filtered.splice(newOrder, 0, movedCard);
    await prisma.$transaction(filtered.map((c, idx) => prisma.card.update({ where: { id: c.id }, data: { order: idx } })));
    return;
  }

  // Move across columns
  await prisma.card.update({
    where: { id: cardId },
    data: { columnId: destColId, ...(completeOnArrival ? { completedAt: new Date() } : {}) }
  });
  const srcCards = await prisma.card.findMany({ where: { columnId: sourceColId }, orderBy: { order: 'asc' } });
  const dstCards = await prisma.card.findMany({ where: { columnId: destColId }, orderBy: { order: 'asc' } });
  // The moved card is already in dst from the update above: re-insert it at the desired position
  const dstFiltered = dstCards.filter(c => c.id !== cardId);
  const movedCard = dstCards.find(c => c.id === cardId)!;
  dstFiltered.splice(newOrder, 0, movedCard);
  await prisma.$transaction([
    ...srcCards.map((c, idx) => prisma.card.update({ where: { id: c.id }, data: { order: idx } })),
    ...dstFiltered.map((c, idx) => prisma.card.update({ where: { id: c.id }, data: { order: idx } })),
  ]);

  const [sourceCol, destCol] = await Promise.all([
    prisma.column.findUnique({ where: { id: sourceColId } }),
    prisma.column.findUnique({ where: { id: destColId } }),
  ]);
  await logActivity(card.boardId, actor.id, 'card_moved', {
    cardTitle: card.title,
    fromColumn: sourceCol?.title,
    toColumn: destCol?.title,
  }, cardId);
  const moved = await prisma.card.findUnique({ where: { id: cardId } });
  if (moved) emitBoardEvent(card.boardId, 'card.moved', { card: serializeCard(moved), fromColumnId: sourceColId, toColumnId: destColId });

  await runAutomations(card.boardId, 'card_moved_to', { cardId, columnId: destColId, actor });
  if (completeOnArrival) await afterCompleted(cardId, actor, opts, true);
}

// ── Delete ──────────────────────────────────────────────────────────────────

export async function deleteCard(actor: Actor, boardId: string, cardId: string) {
  await verifyBoardAccess(boardId, actor.id);
  const card = isId(cardId) ? await prisma.card.findUnique({ where: { id: cardId } }) : null;
  if (card?.boardId !== boardId) throw new Error("Unauthorized");

  const columnId = card.columnId;
  await prisma.card.delete({ where: { id: cardId } });

  // Close the gap in the column
  const remaining = await prisma.card.findMany({ where: { columnId }, orderBy: { order: 'asc' } });
  if (remaining.length > 0) {
    await prisma.$transaction(remaining.map((c, idx) => prisma.card.update({ where: { id: c.id }, data: { order: idx } })));
  }

  await logActivity(boardId, actor.id, 'card_deleted', { cardTitle: card.title });
  try {
    await prisma.auditLog.create({ data: { actorId: actor.id, action: 'card_deleted', target: cardId, details: { cardTitle: card.title, boardId } } });
  } catch { /* audit logging never breaks the main operation */ }
  emitBoardEvent(boardId, 'card.deleted', { card: { id: card.id, boardId, columnId, title: card.title } });
}

/** Repeating cards finished by a bulk move into a "completed" column. */
export async function afterBulkCompleted(cardIds: string[], actor: Actor, opts: ChangeOptions = {}) {
  for (const id of cardIds) await afterCompleted(id, actor, opts, true);
}

// ── Automation engine ───────────────────────────────────────────────────────

export const AUTOMATION_TRIGGERS = [
  'card_moved_to', 'card_created', 'checklist_completed', 'due_date_passed',
  'label_added', 'card_assigned', 'card_completed', 'priority_changed',
];
export const AUTOMATION_ACTIONS = [
  'move_card', 'set_priority', 'complete_checklist', 'set_due_date',
  'assign_member', 'add_label', 'remove_label', 'add_comment', 'notify_member', 'mark_complete',
];

/** Checks an automation's settings as sent by the client, keeping only known keys. */
export function cleanAutomationConfig(condition: unknown, actionConfig: unknown) {
  const c = (condition && typeof condition === 'object' ? condition : {}) as Record<string, unknown>;
  const a = (actionConfig && typeof actionConfig === 'object' ? actionConfig : {}) as Record<string, unknown>;
  const cleanCondition: Record<string, string> = {};
  if (isId(c.columnId)) cleanCondition.columnId = c.columnId;
  if (typeof c.labelName === 'string' && c.labelName.trim()) cleanCondition.labelName = c.labelName.trim().slice(0, 50);
  if (isId(c.memberId)) cleanCondition.memberId = c.memberId;
  if (typeof c.priority === 'string' && PRIORITIES.includes(c.priority)) cleanCondition.priority = c.priority;

  const cleanAction: Record<string, string | number> = {};
  if (isId(a.targetColumnId)) cleanAction.targetColumnId = a.targetColumnId;
  if (typeof a.priority === 'string' && PRIORITIES.includes(a.priority)) cleanAction.priority = a.priority;
  if (a.daysFromNow !== undefined) {
    const days = Math.floor(Number(a.daysFromNow));
    if (!Number.isFinite(days) || days < 0 || days > 365) throw new Error("Days must be between 0 and 365");
    cleanAction.daysFromNow = days;
  }
  if (isId(a.memberId)) cleanAction.memberId = a.memberId;
  if (typeof a.labelName === 'string' && a.labelName.trim()) cleanAction.labelName = a.labelName.trim().slice(0, 50);
  if (typeof a.labelColor === 'string' && isHexColor(a.labelColor)) cleanAction.labelColor = a.labelColor;
  if (typeof a.text === 'string' && a.text.trim()) cleanAction.text = a.text.trim().slice(0, 1000);
  return { condition: cleanCondition, actionConfig: cleanAction };
}

interface AutomationContext {
  cardId: string;
  actor: Actor;
  columnId?: string;
  labelNames?: string[];
  memberIds?: string[];
  priority?: string;
}

/** Whether an automation's condition matches what just happened. */
function conditionMatches(trigger: string, condition: Record<string, unknown>, ctx: AutomationContext) {
  switch (trigger) {
    case 'card_moved_to':
    case 'card_created':
      return !condition.columnId || condition.columnId === ctx.columnId;
    case 'label_added':
      return !condition.labelName || !!ctx.labelNames?.includes(String(condition.labelName).toLowerCase());
    case 'card_assigned':
      return !condition.memberId || !!ctx.memberIds?.includes(String(condition.memberId));
    case 'priority_changed':
      return !condition.priority || condition.priority === ctx.priority;
    default:
      return true;
  }
}

/**
 * Runs the board's active automations for a trigger. What an automation changes
 * never starts other automations, so rules cannot loop. Errors are logged, not thrown:
 * a broken rule must not undo the user's own change.
 */
export async function runAutomations(boardId: string, triggerType: string, ctx: AutomationContext) {
  try {
    const automations = await prisma.automation.findMany({
      where: { boardId, trigger: triggerType, isActive: true },
      orderBy: { createdAt: 'asc' },
    });

    for (const auto of automations) {
      const condition = (auto.condition ?? {}) as Record<string, unknown>;
      const config = (auto.actionConfig ?? {}) as Record<string, unknown>;
      if (!conditionMatches(triggerType, condition, ctx)) continue;
      const card = await prisma.card.findUnique({ where: { id: ctx.cardId } });
      if (!card || card.boardId !== boardId) return;

      switch (auto.action) {
        case 'move_card': {
          if (!isId(config.targetColumnId) || config.targetColumnId === card.columnId) break;
          const target = await prisma.column.findUnique({ where: { id: config.targetColumnId } });
          if (target?.boardId !== boardId) break;
          const last = await prisma.card.aggregate({ where: { columnId: target.id }, _max: { order: true } });
          const completes = sanitizeColumnSettings(target.settings).autoComplete && !card.completedAt;
          await prisma.card.update({
            where: { id: card.id },
            data: { columnId: target.id, order: (last._max.order ?? -1) + 1, ...(completes ? { completedAt: new Date() } : {}) },
          });
          if (completes) await afterCompleted(card.id, ctx.actor, {}, false);
          break;
        }
        case 'set_priority':
          if (typeof config.priority === 'string') await prisma.card.update({ where: { id: card.id }, data: { priority: config.priority } });
          break;
        case 'complete_checklist': {
          const checklist = (Array.isArray(card.checklist) ? card.checklist : []).map((item) =>
            item && typeof item === 'object' ? { ...(item as object), done: true } : item);
          await prisma.card.update({ where: { id: card.id }, data: { checklist: checklist as Prisma.InputJsonValue } });
          break;
        }
        case 'set_due_date': {
          if (typeof config.daysFromNow !== 'number') break;
          const date = new Date();
          date.setDate(date.getDate() + config.daysFromNow);
          await prisma.card.update({ where: { id: card.id }, data: { dueDate: date } });
          break;
        }
        case 'assign_member': {
          if (!isId(config.memberId)) break;
          const ids = stringIds(card.assigneeIds);
          if (ids.includes(config.memberId)) break;
          const [allowed] = await boardMemberIds(boardId, [config.memberId]);
          if (!allowed) break;
          await prisma.card.update({ where: { id: card.id }, data: { assigneeIds: [...ids, allowed] } });
          await createNotification({
            userId: allowed, actorId: ctx.actor.id, boardId, cardId: card.id, type: 'assignment',
            message: `Automation “${auto.name}” assigned you to “${card.title}”`,
          });
          break;
        }
        case 'add_label': {
          if (typeof config.labelName !== 'string') break;
          const labels = cleanLabels(card.labels);
          if (labels.some((l) => l.name.toLowerCase() === String(config.labelName).toLowerCase())) break;
          const color = typeof config.labelColor === 'string' ? config.labelColor : '#0052CC';
          labels.push({ id: crypto.randomUUID(), name: config.labelName, color });
          await prisma.card.update({ where: { id: card.id }, data: { labels: labels as Prisma.InputJsonValue } });
          break;
        }
        case 'remove_label': {
          if (typeof config.labelName !== 'string') break;
          const name = config.labelName.toLowerCase();
          const labels = cleanLabels(card.labels).filter((l) => l.name.toLowerCase() !== name);
          await prisma.card.update({ where: { id: card.id }, data: { labels: labels as Prisma.InputJsonValue } });
          break;
        }
        case 'add_comment': {
          if (typeof config.text !== 'string') break;
          await prisma.comment.create({ data: { cardId: card.id, userId: ctx.actor.id, content: `⚡ ${config.text}`.slice(0, 5000) } });
          break;
        }
        case 'notify_member': {
          if (!isId(config.memberId)) break;
          const [allowed] = await boardMemberIds(boardId, [config.memberId]);
          if (!allowed) break;
          const text = typeof config.text === 'string' && config.text ? `: ${config.text}` : '';
          // Sent as a mention so it is not muted with ordinary comment notifications
          await createNotification({
            userId: allowed, boardId, cardId: card.id, type: 'mention',
            message: `Automation “${auto.name}” on “${card.title}”${text}`.slice(0, 500),
          });
          break;
        }
        case 'mark_complete': {
          if (card.completedAt) break;
          await prisma.card.update({ where: { id: card.id }, data: { completedAt: new Date() } });
          await afterCompleted(card.id, ctx.actor, {}, false);
          break;
        }
      }
    }
  } catch (e) {
    console.error("Automation execution error:", e);
  }
}
