/**
 * Núcleo de la cola de operaciones pendientes. Se usa tanto desde la página
 * como desde el service worker (Background Sync), por eso no depende de
 * `window` ni de React.
 *
 * Estados de cada operación:
 *   pending  → guardada en el dispositivo, aún no enviada
 *   syncing  → enviándose al servidor
 *   done     → el servidor la validó y registró (confirmada)
 *   error    → el servidor la rechazó (p. ej. existencias insuficientes); requiere revisión
 *
 * Cada operación lleva un id que se envía como Idempotency-Key: si se reenvía
 * (reintento, sincronización desde la página y el service worker a la vez),
 * el servidor devuelve el resultado original y nunca la registra dos veces.
 */

const DB_NAME = 'tallerpc';
const DB_VERSION = 2;
export const CHANNEL = 'tallerpc-sync';
export const SYNC_TAG = 'outbox-sync';
export const DATA_CACHE = 'datos-consulta';
/** Datos no sensibles que se guardan para consulta sin conexión. */
export const DATA_PATHS = ['/api/inventory/catalog/offline', '/api/settings', '/api/suppliers/options'];

export const KIND_LABEL = {
  sale: 'Venta',
  purchase: 'Compra',
  movement: 'Movimiento de inventario',
  customer: 'Cliente',
  repair: 'Recepción de reparación',
  repair_payment: 'Pago de reparación',
};

const QUEUEABLE = [/^\/customers$/, /^\/repairs$/, /^\/sales$/, /^\/purchases$/, /^\/inventory\/movements$/, /^\/repairs\/\d+\/payments$/];
export const isQueueable = (method, path) => method === 'POST' && QUEUEABLE.some((r) => r.test(path));

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export const putOp = (op) => run('outbox', 'readwrite', (s) => s.put(op));
export const getOp = (id) => run('outbox', 'readonly', (s) => s.get(id));
export const deleteOp = (id) => run('outbox', 'readwrite', (s) => s.delete(id));
export const clearOps = () => run('outbox', 'readwrite', (s) => s.clear());
export async function listOps() {
  const all = (await run('outbox', 'readonly', (s) => s.getAll())) || [];
  return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export async function getMeta(key) {
  return (await run('meta', 'readonly', (s) => s.get(key)))?.value ?? null;
}
export const setMeta = (key, value) => run('meta', 'readwrite', (s) => s.put({ key, value }));
export const clearMeta = () => run('meta', 'readwrite', (s) => s.clear());

/** Avisa a todas las pestañas y al service worker que algo cambió. */
export function broadcast(message = { type: 'outbox' }) {
  try {
    const ch = new BroadcastChannel(CHANNEL);
    ch.postMessage(message);
    ch.close();
  } catch { /* sin soporte */ }
}

const STALE_SYNCING_MS = 2 * 60 * 1000;
const KEEP_DONE_MS = 24 * 3600 * 1000;
let running = false;

/**
 * Envía en orden las operaciones del usuario. Se detiene ante errores de red o
 * de sesión (se reintentará después); los rechazos de validación del servidor
 * se marcan como error y no bloquean al resto.
 */
export async function flush({ userId, csrf, fetchFn = fetch, source = 'page' }) {
  const result = { sent: 0, failed: 0, network: false, auth: false };
  if (running || !userId || !csrf) return result;
  running = true;
  try {
    const now = () => new Date().toISOString();
    const ops = (await listOps()).filter((o) => o.userId === userId && (
      o.status === 'pending' || (o.status === 'syncing' && Date.now() - Date.parse(o.updatedAt) > STALE_SYNCING_MS)));
    for (const op of ops) {
      await putOp({ ...op, status: 'syncing', updatedAt: now(), attempts: (op.attempts || 0) + 1 });
      broadcast();
      let res;
      try {
        res = await fetchFn(`/api${op.path}`, {
          method: op.method,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'Idempotency-Key': op.id },
          body: JSON.stringify(op.body),
        });
      } catch {
        await putOp({ ...op, status: 'pending', updatedAt: now() });
        result.network = true;
        break;
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // Confirmada: se conserva solo el resumen (se borran los datos capturados).
        await putOp({
          ...op, status: 'done', body: null, error: null, updatedAt: now(), syncedAt: now(),
          result: { id: data.id ?? null, folio: data.folio ?? null },
        });
        result.sent += 1;
      } else if (res.status === 401 || res.status === 429 || res.status >= 500 || ['CSRF', 'IN_PROGRESS', 'MFA_REQUIRED'].includes(data.code)) {
        await putOp({ ...op, status: 'pending', updatedAt: now(), lastError: data.error || null });
        result.auth = res.status === 401 || data.code === 'CSRF';
        result.network = result.network || res.status >= 500 || res.status === 429;
        break;
      } else {
        await putOp({ ...op, status: 'error', error: data.error || `Error ${res.status}`, updatedAt: now() });
        result.failed += 1;
      }
    }
    // Limpieza de operaciones confirmadas antiguas
    for (const o of await listOps()) {
      if (o.status === 'done' && Date.now() - Date.parse(o.syncedAt || o.updatedAt) > KEEP_DONE_MS) await deleteOp(o.id);
    }
    const at = now();
    if (!result.network && !result.auth) await setMeta('lastSyncAt', at);
    await setMeta('lastSyncResult', { ...result, at, source });
  } finally {
    running = false;
    broadcast();
  }
  return result;
}

/** Actualiza los datos de consulta guardados (catálogo, configuración, proveedores). */
export async function refreshData(fetchFn = fetch) {
  let ok = 0;
  const cache = await caches.open(DATA_CACHE);
  for (const path of DATA_PATHS) {
    try {
      const res = await fetchFn(path, { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) {
        await cache.put(path, res.clone());
        ok += 1;
      } else if (res.status === 401) {
        break;
      }
    } catch {
      break;
    }
  }
  if (ok) {
    await setMeta('lastRefreshAt', new Date().toISOString());
    broadcast();
  }
  return ok;
}
