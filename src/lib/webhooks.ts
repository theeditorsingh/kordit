import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { after } from 'next/server';
import { prisma } from '@/lib/prisma';

export const WEBHOOK_EVENTS = [
  'card.created',
  'card.updated',
  'card.moved',
  'card.completed',
  'card.deleted',
  'comment.added',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const MAX_WEBHOOKS_PER_BOARD = 10;

export function newWebhookSecret() {
  return `whsec_${randomBytes(24).toString('hex')}`;
}

/** HMAC-SHA256 of `${timestamp}.${body}`, hex. Receivers recompute this to verify a delivery. */
export function signPayload(secret: string, timestamp: string, body: string) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// ── Outbound address checks ────────────────────────────────────────────────
// Webhook URLs are chosen by users, so never let a delivery reach this server's
// own network (cloud metadata endpoints, localhost, private ranges).

function isPrivateIPv4(ip: string) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) ||           // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIPv6(ip: string) {
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (v.startsWith('fc') || v.startsWith('fd')) return true; // unique local
  if (v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')) return true; // link-local
  if (v.startsWith('64:ff9b:')) return true; // NAT64 can reach any IPv4 address
  // IPv4-mapped / IPv4-compatible, dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1, as URL parsing writes it)
  const dotted = v.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPrivateIPv4(dotted[1]);
  const hex = v.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return isPrivateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

export function isPrivateAddress(ip: string) {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateIPv4(ip);
  if (kind === 6) return isPrivateIPv6(ip);
  return true;
}

/** Shape check for a webhook URL as typed by a user. Returns an error message, or null when fine. */
export function webhookUrlProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return 'Enter a URL of at most 500 characters.';
  let url: URL;
  try { url = new URL(raw); } catch { return 'Enter a full URL, starting with https://'; }
  if (url.protocol !== 'https:') return 'Webhook URLs must use https://';
  if (url.username || url.password) return 'Webhook URLs cannot contain a username or password.';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    return 'Webhook URLs must be on the public internet.';
  }
  if (isIP(host) && isPrivateAddress(host)) return 'Webhook URLs must be on the public internet.';
  return null;
}

/** Resolves the host and refuses private addresses, right before each delivery. */
async function assertPublicHost(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error('Webhook host resolves to a private address');
  }
}

async function deliver(hook: { id: string; url: string; secret: string }, event: WebhookEvent, data: unknown) {
  let status = 0;
  try {
    const url = new URL(hook.url);
    await assertPublicHost(url);
    const body = JSON.stringify({ event, createdAt: new Date().toISOString(), data });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const res = await fetch(url, {
      method: 'POST',
      // Redirects could lead to an internal address: treat them as the final answer
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Kordit-Webhooks/1.0',
        'X-Kordit-Event': event,
        'X-Kordit-Timestamp': timestamp,
        'X-Kordit-Signature': `sha256=${signPayload(hook.secret, timestamp, body)}`,
      },
      body,
    });
    status = res.status;
  } catch (error) {
    console.error(`[webhooks] delivery to hook ${hook.id} failed`, error instanceof Error ? error.message : error);
  }
  await prisma.webhook.update({
    where: { id: hook.id },
    data: { lastStatus: status, lastSentAt: new Date() },
  }).catch(() => undefined);
}

/**
 * Sends `event` to the board's active webhooks once the current response is done,
 * so a slow receiver never delays the user. Never throws.
 */
export function emitBoardEvent(boardId: string, event: WebhookEvent, data: unknown) {
  const run = async () => {
    try {
      const hooks = await prisma.webhook.findMany({
        where: { boardId, isActive: true },
        select: { id: true, url: true, secret: true, events: true },
      });
      const wanted = hooks.filter((h) => {
        const events = Array.isArray(h.events) ? (h.events as string[]) : [];
        return events.length === 0 || events.includes(event);
      });
      await Promise.all(wanted.map((h) => deliver(h, event, data)));
    } catch (error) {
      console.error('[webhooks] could not send events', error);
    }
  };
  try {
    after(run);
  } catch {
    // Outside a request (scripts, tests): send without waiting
    void run();
  }
}

/** Sends one test delivery right away and reports the HTTP status (0 = no response). */
export async function sendTestDelivery(hook: { id: string; url: string; secret: string }, boardId: string) {
  await deliver(hook, 'card.updated', { test: true, boardId, message: 'Test delivery from Kordit' });
  const fresh = await prisma.webhook.findUnique({ where: { id: hook.id }, select: { lastStatus: true } });
  return fresh?.lastStatus ?? 0;
}
