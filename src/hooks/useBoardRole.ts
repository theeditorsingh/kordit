'use client';
import { useSession } from 'next-auth/react';
import type { Board } from '@/types';

/** The signed-in user's role on a board, and what it allows. */
export function useBoardRole(board: Board) {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const role = (board.members.find((m) => m.id === userId)?.role as string | undefined) ?? null;
  return {
    userId,
    role,
    /** Members and admins can change things; guests only look */
    canEdit: role !== null && role !== 'Guest',
    isAdmin: role === 'Admin',
  };
}
