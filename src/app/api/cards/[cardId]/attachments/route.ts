import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { prisma } from '@/lib/prisma';
import { isId } from '@/lib/sanitize';
import { verifyBoardAccess, verifyBoardRead } from '@/lib/boardAccess';
import { logActivity } from '@/lib/cardService';
import { consume } from '@/lib/rateLimit';
import {
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_CARD, cleanFileName, putObject,
} from '@/lib/fileStorage';

const attachmentSelect = {
  id: true, name: true, mimeType: true, size: true, createdAt: true, uploadedById: true,
  uploadedBy: { select: { name: true, username: true } },
} as const;

async function loadCard(cardId: string) {
  if (!isId(cardId)) return null;
  return prisma.card.findUnique({ where: { id: cardId }, select: { id: true, boardId: true, title: true } });
}

/** The card's attachments (any board member, guests included). */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ cardId: string }> }) {
  const userId = (await getServerSession(authOptions))?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { cardId } = await ctx.params;
  const card = await loadCard(cardId);
  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try { await verifyBoardRead(card.boardId, userId); } catch { return NextResponse.json({ error: 'Not found' }, { status: 404 }); }

  const attachments = await prisma.attachment.findMany({ where: { cardId }, orderBy: { createdAt: 'desc' }, select: attachmentSelect });
  return NextResponse.json(attachments);
}

/** Upload one file (multipart form field "file"). Board members who can edit only. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ cardId: string }> }) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { cardId } = await ctx.params;
  const card = await loadCard(cardId);
  if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    await verifyBoardAccess(card.boardId, userId);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Unauthorized' }, { status: 403 });
  }
  if (!(await consume(`upload:${userId}`, { limit: 100, windowMs: 60 * 60 * 1000 }))) {
    return NextResponse.json({ error: 'Too many uploads. Please try again later.' }, { status: 429 });
  }

  // Reject oversized bodies before reading them
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MAX_ATTACHMENT_BYTES + 64 * 1024) {
    return NextResponse.json({ error: 'Files can be at most 4 MB.' }, { status: 413 });
  }

  let file: File | null = null;
  try {
    const form = await req.formData();
    const value = form.get('file');
    file = value instanceof File ? value : null;
  } catch {
    return NextResponse.json({ error: 'Send the file as multipart/form-data in a "file" field.' }, { status: 400 });
  }
  if (!file || file.size === 0) return NextResponse.json({ error: 'Choose a file to upload.' }, { status: 400 });
  if (file.size > MAX_ATTACHMENT_BYTES) return NextResponse.json({ error: 'Files can be at most 4 MB.' }, { status: 413 });

  const count = await prisma.attachment.count({ where: { cardId } });
  if (count >= MAX_ATTACHMENTS_PER_CARD) {
    return NextResponse.json({ error: `A card can have at most ${MAX_ATTACHMENTS_PER_CARD} attachments.` }, { status: 400 });
  }

  const name = cleanFileName(file.name);
  const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type.slice(0, 100) : 'application/octet-stream';
  const bytes = new Uint8Array(await file.arrayBuffer());

  try {
    // Create the row first so the storage path can use its id
    const row = await prisma.attachment.create({
      data: { name, mimeType, size: bytes.length, cardId, boardId: card.boardId, uploadedById: userId },
      select: { id: true },
    });
    let storagePath: string | null;
    try {
      storagePath = await putObject(card.boardId, row.id, name, bytes, mimeType);
    } catch (e) {
      await prisma.attachment.delete({ where: { id: row.id } }).catch(() => undefined);
      throw e;
    }
    const saved = await prisma.attachment.update({
      where: { id: row.id },
      data: storagePath ? { storagePath } : { data: Buffer.from(bytes) },
      select: attachmentSelect,
    });
    await logActivity(card.boardId, userId, 'attachment_added', { cardTitle: card.title, name }, cardId);
    return NextResponse.json(saved, { status: 201 });
  } catch (e) {
    console.error('[attachments] upload failed', e);
    return NextResponse.json({ error: 'The upload failed. Please try again.' }, { status: 500 });
  }
}
