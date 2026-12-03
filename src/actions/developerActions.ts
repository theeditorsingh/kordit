'use server';
/**
 * API tokens (per user) and outgoing webhooks (per board, admins only).
 * Token values and webhook secrets are returned once, when they are made.
 */
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { prisma } from '@/lib/prisma';
import { enforce } from '@/lib/rateLimit';
import { verifyBoardAccess } from '@/lib/boardAccess';
import { MAX_TOKENS_PER_USER, newApiToken } from '@/lib/apiAuth';
import {
  MAX_WEBHOOKS_PER_BOARD, WEBHOOK_EVENTS, newWebhookSecret, sendTestDelivery, webhookUrlProblem,
} from '@/lib/webhooks';

async function getAuthUser() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) throw new Error('Unauthorized');
  return session.user;
}

function cleanEvents(events: unknown): string[] {
  if (!Array.isArray(events)) return [];
  const known = new Set<string>(WEBHOOK_EVENTS);
  return [...new Set(events.filter((e): e is string => typeof e === 'string' && known.has(e)))];
}

// ── API tokens ──────────────────────────────────────────────────────────────

const tokenSelect = { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true } as const;

export async function listApiTokensAction() {
  const user = await getAuthUser();
  return prisma.apiToken.findMany({ where: { userId: user.id }, select: tokenSelect, orderBy: { createdAt: 'desc' } });
}

/** Returns the token value once; it cannot be read again. */
export async function createApiTokenAction(name: string) {
  const user = await getAuthUser();
  const clean = typeof name === 'string' ? name.trim().slice(0, 60) : '';
  if (!clean) throw new Error('Give the token a name');
  await enforce(`api-token:${user.id}`, { limit: 20, windowMs: 60 * 60 * 1000 }, 'Too many tokens made. Try again later.');
  const count = await prisma.apiToken.count({ where: { userId: user.id } });
  if (count >= MAX_TOKENS_PER_USER) throw new Error(`You can have up to ${MAX_TOKENS_PER_USER} tokens. Delete one first.`);
  const { token, tokenHash, prefix } = newApiToken();
  const row = await prisma.apiToken.create({ data: { name: clean, tokenHash, prefix, userId: user.id }, select: tokenSelect });
  return { ...row, token };
}

export async function deleteApiTokenAction(id: string) {
  const user = await getAuthUser();
  await prisma.apiToken.deleteMany({ where: { id: String(id), userId: user.id } });
}

// ── Webhooks ────────────────────────────────────────────────────────────────

const webhookSelect = { id: true, url: true, events: true, isActive: true, lastStatus: true, lastSentAt: true, createdAt: true } as const;

export async function listWebhooksAction(boardId: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  return prisma.webhook.findMany({ where: { boardId }, select: webhookSelect, orderBy: { createdAt: 'asc' } });
}

/** Returns the signing secret once; it cannot be read again. */
export async function createWebhookAction(boardId: string, url: string, events: string[]) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  const problem = webhookUrlProblem(url);
  if (problem) throw new Error(problem);
  const count = await prisma.webhook.count({ where: { boardId } });
  if (count >= MAX_WEBHOOKS_PER_BOARD) throw new Error(`A board can have up to ${MAX_WEBHOOKS_PER_BOARD} webhooks.`);
  const secret = newWebhookSecret();
  const row = await prisma.webhook.create({
    data: { boardId, url: url.trim(), secret, events: cleanEvents(events) },
    select: webhookSelect,
  });
  return { ...row, secret };
}

export async function updateWebhookAction(boardId: string, id: string, updates: { isActive?: boolean; events?: string[] }) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  const data: { isActive?: boolean; events?: string[] } = {};
  if (typeof updates?.isActive === 'boolean') data.isActive = updates.isActive;
  if (updates?.events !== undefined) data.events = cleanEvents(updates.events);
  await prisma.webhook.updateMany({ where: { id: String(id), boardId }, data });
  return prisma.webhook.findFirst({ where: { id: String(id), boardId }, select: webhookSelect });
}

export async function deleteWebhookAction(boardId: string, id: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  await prisma.webhook.deleteMany({ where: { id: String(id), boardId } });
}

/** Sends a test delivery now; returns the HTTP status (0 = no response). */
export async function testWebhookAction(boardId: string, id: string) {
  const user = await getAuthUser();
  await verifyBoardAccess(boardId, user.id, 'Admin');
  await enforce(`webhook-test:${user.id}`, { limit: 30, windowMs: 60 * 60 * 1000 }, 'Too many test deliveries. Try again later.');
  const hook = await prisma.webhook.findFirst({ where: { id: String(id), boardId }, select: { id: true, url: true, secret: true } });
  if (!hook) throw new Error('Webhook not found');
  return sendTestDelivery(hook, boardId);
}
