'use client';
/**
 * "Install app": Chrome, Edge and Android fire `beforeinstallprompt` when the
 * PWA can be installed. The root layout keeps that event on
 * window.__korditInstallPrompt; this hook says whether it is there and shows it.
 */
import { useCallback, useSyncExternalStore } from 'react';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface Window { __korditInstallPrompt?: InstallPromptEvent | null }
}

function subscribe(onChange: () => void) {
  window.addEventListener('kordit:installable', onChange);
  return () => window.removeEventListener('kordit:installable', onChange);
}

export function useInstallPrompt() {
  const canInstall = useSyncExternalStore(subscribe, () => !!window.__korditInstallPrompt, () => false);
  const install = useCallback(async () => {
    const event = window.__korditInstallPrompt;
    if (!event) return;
    await event.prompt();
    await event.userChoice.catch(() => null);
    // The event can only be used once
    window.__korditInstallPrompt = null;
    window.dispatchEvent(new Event('kordit:installable'));
  }, []);
  return { canInstall, install };
}
