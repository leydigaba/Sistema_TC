/**
 * Cola de operaciones pendientes (lado de la página).
 *
 * - Si no hay conexión, o la red falla al enviar, la operación se guarda en el
 *   dispositivo y se solicita un Background Sync al service worker.
 * - Si el navegador no admite Background Sync (Firefox, Safari), la página
 *   sincroniza al abrirse, al recuperar la conexión y al volver a primer plano.
 * - Ninguna venta, pago o movimiento se considera confirmado hasta que el
 *   servidor lo valida: mientras tanto se muestra como "pendiente".
 */
import {
  api, ApiError, getCsrfToken, newKey,
} from '../lib/api';
import * as core from './outbox-core';

export { KIND_LABEL } from './outbox-core';

export const backgroundSyncSupported = () => 'serviceWorker' in navigator && 'SyncManager' in window;

async function swReady(timeout = 3000) {
  if (!('serviceWorker' in navigator)) return null;
  return Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), timeout))]);
}

export async function requestBackgroundSync() {
  try {
    const reg = await swReady();
    if (reg && 'sync' in reg) {
      await reg.sync.register(core.SYNC_TAG);
      return true;
    }
  } catch { /* permiso denegado o sin soporte */ }
  return false;
}

export async function enqueue({ path, body, kind, label, id, userId, ref = null }) {
  if (!core.isQueueable('POST', path)) throw new Error('Esta operación requiere conexión.');
  const now = new Date().toISOString();
  await core.putOp({
    id, userId, kind, label, ref, method: 'POST', path, body, status: 'pending', createdAt: now, updatedAt: now, attempts: 0,
  });
  core.broadcast();
  await requestBackgroundSync();
}

/**
 * Envía la operación al servidor; si no hay conexión la deja en la cola.
 * Devuelve { queued: true } o { queued: false, data }.
 */
export async function submitOrQueue(path, body, {
  kind, label, userId, idempotencyKey, ref,
}) {
  const id = idempotencyKey || newKey();
  const queue = async () => {
    await enqueue({ path, body, kind, label, id, userId, ref });
    return { queued: true, id };
  };
  if (!navigator.onLine) return queue();
  try {
    const data = await api(path, { method: 'POST', body, idempotencyKey: id });
    return { queued: false, data };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'OFFLINE') return queue();
    throw err;
  }
}

/** Sincronización desde la página (mecanismo alternativo a Background Sync). */
export async function flushFromPage(userId) {
  const csrf = getCsrfToken();
  if (!navigator.onLine || !csrf || !userId) return { sent: 0, failed: 0 };
  return core.flush({ userId, csrf, source: 'page' });
}

export async function listOutbox(userId) {
  return (await core.listOps()).filter((o) => o.userId === userId);
}

export async function retryOp(id) {
  const op = await core.getOp(id);
  if (!op) return;
  await core.putOp({ ...op, status: 'pending', error: null, updatedAt: new Date().toISOString() });
  core.broadcast();
  await requestBackgroundSync();
}

export async function removeOp(id) {
  await core.deleteOp(id);
  core.broadcast();
}

export async function clearDone(userId) {
  for (const o of await listOutbox(userId)) if (o.status === 'done') await core.deleteOp(o.id);
  core.broadcast();
}

export async function clearOutbox() {
  await core.clearOps();
  await core.clearMeta();
  core.broadcast();
}

export const getMeta = core.getMeta;

/** Actualiza los datos de consulta sin conexión desde la página. */
export async function refreshFromPage() {
  if (!navigator.onLine || !('caches' in window)) return 0;
  return core.refreshData();
}

/** Escucha cambios de la cola (otras pestañas, service worker). */
export function onOutboxChange(fn) {
  let ch;
  try {
    ch = new BroadcastChannel(core.CHANNEL);
    ch.onmessage = (e) => fn(e.data);
  } catch { /* sin soporte */ }
  return () => ch?.close();
}

/** Registra la actualización periódica de datos (Chrome con la app instalada). */
export async function registerPeriodicRefresh() {
  try {
    const reg = await swReady();
    if (!reg || !('periodicSync' in reg)) return false;
    const status = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (status.state !== 'granted') return false;
    await reg.periodicSync.register('refresh-data', { minInterval: 6 * 3600 * 1000 });
    return true;
  } catch {
    return false;
  }
}
