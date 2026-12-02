import { registerSW } from 'virtual:pwa-register';

/**
 * Registro del service worker con actualización controlada: cuando hay una
 * versión nueva, se avisa al usuario y solo se aplica cuando él lo decide.
 */
let updateFn = null;
const listeners = new Set();
let needRefresh = false;

export function initPwa() {
  if (!('serviceWorker' in navigator)) return;
  updateFn = registerSW({
    immediate: true,
    onNeedRefresh() {
      needRefresh = true;
      listeners.forEach((l) => l(true));
    },
    onRegisteredSW(_url, reg) {
      // Revisa si hay una nueva versión cada hora.
      if (reg) setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
    },
  });
}

export function onUpdateAvailable(fn) {
  listeners.add(fn);
  if (needRefresh) fn(true);
  return () => listeners.delete(fn);
}

export function applyUpdate() {
  updateFn?.(true);
}

/** Muestra una notificación del sistema si el usuario la autorizó. */
export async function systemNotify(title, body, url) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: '/icon-192.png', badge: '/favicon.png', data: { url }, tag: url });
    else new Notification(title, { body, icon: '/icon-192.png' });
  } catch { /* sin soporte */ }
}
