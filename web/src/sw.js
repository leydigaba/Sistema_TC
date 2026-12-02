/* eslint-disable no-restricted-globals */
/**
 * Service worker de Taller PC.
 * - Precarga la aplicación (funciona sin conexión).
 * - Guarda en caché solo datos de consulta no sensibles (catálogo, configuración, proveedores).
 * - Background Sync: envía la cola de operaciones pendientes aunque la app esté cerrada.
 * - Periodic Background Sync: refresca los datos de consulta (Chrome, app instalada).
 * - Push API: muestra notificaciones del servidor.
 */
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import {
  flush, refreshData, setMeta, broadcast, SYNC_TAG, DATA_CACHE, DATA_PATHS,
} from './pwa/outbox-core';

self.__WB_DISABLE_DEV_LOGS = true;
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }));

registerRoute(
  ({ url, request }) => request.method === 'GET' && url.origin === self.location.origin && DATA_PATHS.includes(url.pathname),
  new NetworkFirst({
    cacheName: DATA_CACHE,
    networkTimeoutSeconds: 4,
    matchOptions: { ignoreSearch: true },
    plugins: [new CacheableResponsePlugin({ statuses: [200] }), new ExpirationPlugin({ maxEntries: 6, maxAgeSeconds: 7 * 86400 })],
  }),
);

// ------------------------------------------------------------ sesión
async function getSession() {
  const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) return null;
  const me = await res.json();
  if (me.mfaPending || !me.user) return null;
  return { userId: me.user.id, csrf: me.csrfToken };
}

// ------------------------------------------------------------ Background Sync
async function syncOutbox() {
  let session;
  try {
    session = await getSession();
  } catch {
    throw new Error('Sin conexión; el navegador reintentará.'); // al fallar, el navegador reprograma el sync
  }
  if (!session) {
    await setMeta('lastSyncResult', { sent: 0, failed: 0, network: false, auth: true, at: new Date().toISOString(), source: 'background' });
    broadcast();
    return; // sin sesión: se enviará cuando el usuario vuelva a iniciar sesión
  }
  const result = await flush({ ...session, source: 'background' });
  if (result.network) throw new Error('Conexión inestable; el navegador reintentará.');
  await refreshData();
}

self.addEventListener('sync', (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(syncOutbox());
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'refresh-data') {
    event.waitUntil((async () => {
      const session = await getSession().catch(() => null);
      if (!session) return;
      await flush({ ...session, source: 'periodic' });
      await refreshData();
    })());
  }
});

// ------------------------------------------------------------ mensajes de la página
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'CLEAR_DATA') event.waitUntil(caches.delete(DATA_CACHE));
});

// ------------------------------------------------------------ Push
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: 'Taller PC', body: event.data?.text() }; }
  const body = [d.body, d.ref].filter(Boolean).join('\n');
  event.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Taller PC', {
      body,
      icon: '/icon-192.png',
      badge: '/favicon.png',
      tag: d.tag,
      timestamp: d.ts || Date.now(),
      lang: 'es-MX',
      data: { url: d.link || '/' },
    });
    broadcast({ type: 'notification' });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = event.notification.data?.url;
  const url = typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of all) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client) return client.navigate(url);
        return undefined;
      }
    }
    return self.clients.openWindow(url);
  })());
});

// El navegador renovó la suscripción push: se registra la nueva en el servidor.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const session = await getSession().catch(() => null);
    if (!session || !event.oldSubscription?.options) return;
    const sub = event.newSubscription || await self.registration.pushManager.subscribe(event.oldSubscription.options);
    await fetch('/api/push/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
      body: JSON.stringify(sub.toJSON()),
    });
  })());
});
