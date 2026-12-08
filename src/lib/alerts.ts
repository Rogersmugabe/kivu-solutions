import type { AlertMode } from '@/lib/orders';

/** Per-device alert setting for kitchen orders (each phone or tablet chooses its own). */
const modeKey = (shopId: string) => `kivu_order_alerts_${shopId}`;

export function savedAlertMode(shopId: string): AlertMode | null {
  const v = localStorage.getItem(modeKey(shopId));
  return v === 'new' || v === 'ready' || v === 'both' || v === 'off' ? v : null;
}

export function saveAlertMode(shopId: string, mode: AlertMode) {
  localStorage.setItem(modeKey(shopId), mode);
  window.dispatchEvent(new Event('kivu-alert-mode'));
}

let audio: AudioContext | null = null;

/** Browsers only allow sound after the person has touched the page; call this from a tap. */
export function unlockSound() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
  } catch { /* no Web Audio: alerts stay visual */ }
}

/** A short chime: two rising notes for a new order, three for ready. */
export function playChime(kind: 'new' | 'ready') {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const notes = kind === 'new' ? [660, 880] : [784, 988, 1175];
    notes.forEach((freq, n) => {
      const start = audio!.currentTime + n * 0.18;
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain).connect(audio!.destination);
      osc.start(start);
      osc.stop(start + 0.18);
    });
  } catch { /* no sound available */ }
  try { navigator.vibrate?.(kind === 'new' ? [200, 100, 200] : [150, 80, 150, 80, 150]); } catch { /* not supported */ }
}

export const notificationsSupported = () => typeof window !== 'undefined' && 'Notification' in window;
export const notificationsAllowed = () => notificationsSupported() && Notification.permission === 'granted';

export async function askNotificationPermission(): Promise<boolean> {
  if (!notificationsSupported()) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

/** A system notification, shown when Kivu is open but not in front (another app, another tab, or the
 *  screen locked while the app is still running). Kivu has no push server, so a closed app is not told. */
export async function systemNotify(title: string, body: string, tag: string) {
  if (!notificationsAllowed() || document.visibilityState === 'visible') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, tag, icon: './icons/kivu-192.png', badge: './icons/kivu-192.png' });
    else new Notification(title, { body, tag });
  } catch { /* the in-app alert still shows */ }
}
