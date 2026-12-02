/**
 * Notificaciones push (Push API + Notifications API). El usuario debe aceptar
 * el permiso; la suscripción se guarda en el servidor ligada a su cuenta.
 */
import { get, post } from '../lib/api';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function registration() {
  return Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('El service worker no está activo. Recarga la aplicación.')), 5000))]);
}

export async function getPushStatus() {
  const cfg = await get('/push/config');
  const status = {
    supported: pushSupported(),
    serverEnabled: cfg.enabled,
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
    subscribed: false,
    types: cfg.types,
  };
  if (status.supported) {
    try {
      const reg = await registration();
      const sub = await reg.pushManager.getSubscription();
      status.subscribed = Boolean(sub && cfg.endpoints.includes(sub.endpoint));
    } catch { /* sin service worker */ }
  }
  return status;
}

export async function enablePush() {
  if (!pushSupported()) throw new Error('Este navegador no admite notificaciones push.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('No se otorgó el permiso de notificaciones.');
  const cfg = await get('/push/config');
  if (!cfg.enabled) throw new Error('El servidor no tiene configuradas las notificaciones push.');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) });
  }
  await post('/push/subscribe', sub.toJSON());
}

/** Da de baja este dispositivo (se usa también al cerrar sesión). */
export async function disablePush() {
  if (!pushSupported()) return;
  try {
    const reg = await registration();
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    await post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  } catch { /* sin service worker */ }
}
