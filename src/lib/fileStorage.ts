import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Where attachment bytes live. With SUPABASE_SERVICE_ROLE_KEY set, files go to a
 * private Supabase Storage bucket and are served through short-lived signed URLs.
 * Without it, files are kept in the Attachment row itself (fine for small teams).
 */

// Requests to serverless functions are capped around 4.5 MB (Vercel), so stay under it
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_CARD = 50;

// Images that are safe to show inline. SVG is deliberately absent: it can carry script.
export const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'attachments';

let client: SupabaseClient | null | undefined;
function storageClient(): SupabaseClient | null {
  if (client !== undefined) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  client = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
  return client;
}

export function usesObjectStorage() {
  return storageClient() !== null;
}

/** Stores the bytes. Returns the object path, or null when they should go in the database row. */
export async function putObject(boardId: string, attachmentId: string, fileName: string, bytes: Uint8Array, mimeType: string): Promise<string | null> {
  const storage = storageClient();
  if (!storage) return null;
  const safeName = fileName.replace(/[^\w.\-]+/g, '_').slice(-80) || 'file';
  const path = `${boardId}/${attachmentId}/${safeName}`;
  const { error } = await storage.storage.from(BUCKET).upload(path, bytes, { contentType: mimeType, upsert: false });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return path;
}

export async function signedObjectUrl(path: string, downloadName?: string): Promise<string> {
  const storage = storageClient();
  if (!storage) throw new Error('Object storage is not configured');
  const { data, error } = await storage.storage.from(BUCKET).createSignedUrl(path, 60, downloadName ? { download: downloadName } : undefined);
  if (error || !data?.signedUrl) throw new Error('Could not open the file');
  return data.signedUrl;
}

export async function removeObject(path: string) {
  const storage = storageClient();
  if (!storage) return;
  await storage.storage.from(BUCKET).remove([path]).catch(() => undefined);
}

/** A display-safe file name: no path parts, no control characters, at most 200 characters. */
export function cleanFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  return base.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(-200) || 'file';
}
