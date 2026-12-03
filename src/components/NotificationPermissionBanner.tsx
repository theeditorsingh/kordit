'use client';
import { useState, useSyncExternalStore } from 'react';
import { Bell, X } from 'lucide-react';
import styles from './NotificationPermissionBanner.module.css';

const noopSubscribe = () => () => {};

/** Ask only if the browser hasn't asked yet, the user set a reminder, and didn't turn browser notifications off */
function shouldAsk() {
  if (!('Notification' in window)) return false;
  if (localStorage.getItem('kordit-browser-notifications') === 'false') return false;
  return Notification.permission === 'default' && localStorage.getItem('kordit-has-reminder') === 'true';
}

export default function NotificationPermissionBanner() {
  // Read once in the browser; the server render shows nothing
  const eligible = useSyncExternalStore(noopSubscribe, shouldAsk, () => false);
  const [dismissed, setDismissed] = useState(false);
  const show = eligible && !dismissed;

  async function handleEnable() {
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      new Notification('🔔 Kordit Reminders Enabled', {
        body: "You'll get notified when tasks are due.",
        icon: '/icon-192.png',
      });
    }
    setDismissed(true);
  }

  if (!show) return null;

  return (
    <div className={styles.banner}>
      <div className={styles.content}>
        <Bell size={18} className={styles.icon} />
        <div>
          <div className={styles.title}>Enable push notifications?</div>
          <div className={styles.desc}>Get reminded when your tasks are due, even when the tab is in the background.</div>
        </div>
      </div>
      <div className={styles.actions}>
        <button className="btn btn-primary btn-sm" onClick={handleEnable}>Enable</button>
        <button className="btn btn-ghost btn-sm" onClick={() => setDismissed(true)}>Not now</button>
      </div>
      <button className={styles.closeBtn} onClick={() => setDismissed(true)}>
        <X size={14} />
      </button>
    </div>
  );
}
