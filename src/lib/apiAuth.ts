/**
 * Personal API tokens for the REST API (/api/v1).
 *
 * A token is shown once when it is made; only its SHA-256 hash is stored, so a
 * database leak does not leak working tokens. Requests send it as
 * `Authorization: Bearer kdt_…` and act as the token's owner, with the owner's
 * board roles.
 */
import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { consume } from '@/lib/rateLimit';
import type { Actor } from '@/lib/boardAccess';

export const TOKEN_PREFIX = 'kdt_';
export const MAX_TOKENS_PER_USER = 20;
const API_RATE = { limit: 600, windowMs: 60 * 60 * 1000 };

export function hashApiToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

/** A new random token, its hash and the short prefix shown in lists */
export function newApiToken() {
  const token = TOKEN_PREFIX + randomBytes(24).toString('base64url');
  return { token, tokenHash: hashApiToken(token), prefix: token.slice(0, 10) };
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Reads the bearer token and returns the user it belongs to. Throws ApiError. */
export async function authenticateApiRequest(req: Request): Promise<Actor> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match || !match[1].startsWith(TOKEN_PREFIX) || match[1].length > 100) {
    throw new ApiError(401, 'Missing or malformed token. Send "Authorization: Bearer kdt_…".');
  }
  const row = await prisma.apiToken.findUnique({
    where: { tokenHash: hashApiToken(match[1]) },
    select: { id: true, lastUsedAt: true, user: { select: { id: true, name: true, email: true, username: true } } },
  });
  if (!row) throw new ApiError(401, 'This token is not valid or was deleted.');
  if (!(await consume(`api:${row.user.id}`, API_RATE))) throw new ApiError(429, 'Rate limit reached (600 requests an hour). Try again later.');
  // Write lastUsedAt at most once a minute
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return row.user;
}

/** Wraps a route handler: authenticates, and turns thrown errors into JSON responses. */
export function apiRoute<C>(handler: (req: Request, actor: Actor, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C) => {
    try {
      const actor = await authenticateApiRequest(req);
      return await handler(req, actor, ctx);
    } catch (e) {
      if (e instanceof ApiError) return NextResponse.json({ error: e.message }, { status: e.status });
      const message = e instanceof Error ? e.message : 'Request failed';
      if (/unauthori[sz]ed|access denied|not a member|permission|only admins|read.only|requires \w+ role/i.test(message)) {
        return NextResponse.json({ error: message }, { status: 403 });
      }
      if (/not found/i.test(message)) return NextResponse.json({ error: message }, { status: 404 });
      if (/invalid|must be|too (long|many)|required|limit/i.test(message)) return NextResponse.json({ error: message }, { status: 400 });
      console.error('[api/v1]', e);
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
  };
}

/** Parses a JSON body, or throws a 400 */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch { /* fall through */ }
  throw new ApiError(400, 'The request body must be a JSON object.');
}
