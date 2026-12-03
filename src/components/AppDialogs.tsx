'use client';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';

const ImportBoardModal = dynamic(() => import('./ImportBoardModal'), { ssr: false });
const DeveloperModal = dynamic(() => import('./DeveloperModal'), { ssr: false });

export type AppDialog = 'import' | 'developer';

/** Open an app-wide dialog from anywhere (menus, command palette, sidebar). */
export function openAppDialog(name: AppDialog) {
  window.dispatchEvent(new CustomEvent('kordit:open-dialog', { detail: { name } }));
}

/** Hosts the app-wide dialogs once, inside the signed-in app frame. */
export default function AppDialogs() {
  const [open, setOpen] = useState<AppDialog | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const name = (e as CustomEvent<{ name?: AppDialog }>).detail?.name;
      if (name === 'import' || name === 'developer') setOpen(name);
    };
    window.addEventListener('kordit:open-dialog', onOpen);
    return () => window.removeEventListener('kordit:open-dialog', onOpen);
  }, []);

  if (open === 'import') return <ImportBoardModal onClose={() => setOpen(null)} />;
  if (open === 'developer') return <DeveloperModal onClose={() => setOpen(null)} />;
  return null;
}
