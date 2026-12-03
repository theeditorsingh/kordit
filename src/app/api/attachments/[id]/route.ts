import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { prisma } from '@/lib/prisma';
import { isId } from '@/lib/sanitize';
import { verifyBoardAccess, verifyBoardRead } from '@/lib/boardAccess';
import { logActivity } from '@/lib/cardService';
import { INLINE_IMAGE_TYPES, removeObject, signedObjectUrl } from '@/lib/fileStorage';

function contentDisposition(kind: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Opens or downloads a file. Only safe raster images are shown inline (`?inline=1`);
 * everything else downloads, so an uploaded HTML or SVG file can never run in the app's origin.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const userId = (await getServerSession(authOptions))?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await ctx.params;
  if (!isId(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const file = await prisma.attachment.findUnique({ where: { id } });
  if (!file) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try { await verifyBoardRead(file.boardId, userId); } catch { return NextResponse.json({ error: 'Not found' }, { status: 404 }); }

  const inline = req.nextUrl.searchParams.get('inline') === '1' && INLINE_IMAGE_TYPES.includes(file.mimeType);

  if (file.storagePath) {
    try {
      const url = await signedObjectUrl(file.storagePath, inline ? undefined : file.name);
      return NextResponse.redirect(url, { status: 302, headers: { 'Cache-Control': 'private, no-store' } });
    } catch {
      return NextResponse.json({ error: 'The file could not be opened.' }, { status: 502 });
    }
  }
  if (!file.data) return NextResponse.json({ error: 'The file is missing.' }, { status: 404 });

  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      'Content-Type': inline ? file.mimeType : 'application/octet-stream',
      'Content-Length': String(file.data.length),
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', file.name),
      'Cache-Control': 'private, max-age=3600',
      // Belt and braces: even if a browser rendered it, nothing may run
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Removes a file. The uploader or a board admin may do this. */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const userId = (await getServerSession(authOptions))?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await ctx.params;
  if (!isId(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const file = await prisma.attachment.findUnique({ where: { id }, select: { id: true, boardId: true, cardId: true, name: true, storagePath: true, uploadedById: true } });
  if (!file) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  let role: string;
  try {
    role = (await verifyBoardAccess(file.boardId, userId)).role;
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Unauthorized' }, { status: 403 });
  }
  if (file.uploadedById !== userId && role !== 'Admin') {
    return NextResponse.json({ error: 'Only the person who added the file, or a board admin, can remove it.' }, { status: 403 });
  }

  await prisma.attachment.delete({ where: { id } });
  if (file.storagePath) await removeObject(file.storagePath);
  // A cover pointing at this file would now be a broken image
  await prisma.card.updateMany({ where: { id: file.cardId, coverImage: `/api/attachments/${id}?inline=1` }, data: { coverImage: '' } });
  await logActivity(file.boardId, userId, 'attachment_removed', { name: file.name }, file.cardId);
  return NextResponse.json({ ok: true });
}
