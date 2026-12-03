import { prisma } from '@/lib/prisma';

/** The user behind a change: a signed-in session user or an API token's owner. */
export interface Actor {
  id: string;
  name?: string | null;
  email?: string | null;
  username?: string | null;
}

export function actorName(actor: Actor): string {
  return actor.name || actor.username || actor.email || 'A teammate';
}

/**
 * Throws unless the user is a member of the board who may make changes.
 * Guests are read-only. Pass `requiredRole` for admin-only changes.
 */
export async function verifyBoardAccess(boardId: string, userId: string, requiredRole?: string) {
  if (typeof boardId !== 'string' || !boardId) throw new Error("Unauthorized");
  const member = await prisma.member.findUnique({
    where: { boardId_userId: { boardId, userId } }
  });
  if (!member) throw new Error("Unauthorized");
  // Guests are read-only — block all write mutations
  if (member.role === 'Guest') throw new Error("Guests have read-only access");
  if (requiredRole && member.role !== requiredRole) throw new Error(`Requires ${requiredRole} role`);
  return member;
}

/** Throws unless the user is a member of the board (any role, guests included). */
export async function verifyBoardRead(boardId: string, userId: string) {
  if (typeof boardId !== 'string' || !boardId) throw new Error("Unauthorized");
  const member = await prisma.member.findUnique({
    where: { boardId_userId: { boardId, userId } }
  });
  if (!member) throw new Error("Unauthorized");
  return member;
}
