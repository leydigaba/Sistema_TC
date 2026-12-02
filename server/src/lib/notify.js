'use strict';
/**
 * Notificaciones: se guardan en BD (bandeja dentro de la app) y se envían
 * por Web Push a los dispositivos suscritos del usuario.
 *
 * El envío push ocurre DESPUÉS de confirmar la transacción: `notify()` solo
 * inserta filas con pushed_at = NULL y `dispatchPush()` las reclama de forma
 * atómica (FOR UPDATE SKIP LOCKED) y las envía. Así una operación revertida
 * nunca genera avisos y dos procesos no envían el mismo aviso.
 */
const webpush = require('web-push');
const config = require('../config');
const { pool, query } = require('../db');

/** Encabezado visible de cada tipo de aviso (título de la notificación push). */
const TYPE_LABEL = {
  job_assigned: 'Trabajo asignado',
  responsible_changed: 'Cambio de responsable',
  repair_pending: 'Trabajo pendiente',
  repair_overdue: 'Trabajo atrasado',
  job_finished: 'Trabajo terminado',
  low_stock: 'Inventario',
  purchase_registered: 'Compras',
  refurbish_pending: 'Reacondicionamiento',
  approval_required: 'Autorización requerida',
  approval_resolved: 'Autorización',
  test: 'Prueba de notificaciones',
};

const pushEnabled = Boolean(config.push.publicKey && config.push.privateKey);
if (pushEnabled) {
  webpush.setVapidDetails(config.push.subject, config.push.publicKey, config.push.privateKey);
}

/** Usuarios activos con un permiso (los administradores tienen todos). */
async function usersWithPermission(run, ...perms) {
  const { rows } = await run(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.active AND (r.is_admin OR EXISTS (
        SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_code = ANY($1::text[])))`,
    [perms],
  );
  return rows.map((r) => r.id);
}

async function admins(run) {
  const { rows } = await run('SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active AND r.is_admin');
  return rows.map((r) => r.id);
}

let timer = null;
function scheduleDispatch() {
  if (!pushEnabled || config.isTest || timer) return;
  timer = setTimeout(() => {
    timer = null;
    dispatchPush().catch((e) => console.error('[push]', e.message));
  }, 400);
  timer.unref?.();
}

/**
 * Crea avisos para varios usuarios.
 * @param client  cliente de transacción o null
 * @param opts.to         ids de usuario destino
 * @param opts.exclude    id a excluir (normalmente quien hizo la acción)
 * @param opts.dedupeKey  evita repetir el mismo aviso al mismo usuario
 */
async function notify(client, { to, exclude, type, message, refLabel = null, link = null, dedupeKey = null }) {
  const run = client ? client.query.bind(client) : query;
  const ids = [...new Set((to || []).filter((id) => id && id !== exclude))];
  if (!ids.length) return 0;
  const { rowCount } = await run(
    `INSERT INTO notifications(user_id, type, message, ref_label, link, dedupe_key)
     SELECT unnest($1::bigint[]), $2, $3, $4, $5, $6
     ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
    [ids, type, message.slice(0, 300), refLabel, link, dedupeKey],
  );
  scheduleDispatch();
  return rowCount;
}

/** Envía por push los avisos pendientes. Devuelve cuántos mensajes se entregaron. */
async function dispatchPush() {
  if (!pushEnabled) return 0;
  const client = await pool.connect();
  let claimed;
  try {
    await client.query('BEGIN');
    ({ rows: claimed } = await client.query(
      `UPDATE notifications SET pushed_at = now()
        WHERE id IN (SELECT id FROM notifications WHERE pushed_at IS NULL ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED)
        RETURNING id, user_id, type, message, ref_label, link, created_at`,
    ));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  // Los avisos de más de 1 día ya no se envían como push (siguen en la bandeja).
  const fresh = claimed.filter((n) => Date.now() - new Date(n.created_at).getTime() < 86400000);
  if (!fresh.length) return 0;
  const userIds = [...new Set(fresh.map((n) => n.user_id))];
  const [subs, muted] = await Promise.all([
    query('SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ANY($1::bigint[])', [userIds]),
    query('SELECT user_id, type FROM push_muted_types WHERE user_id = ANY($1::bigint[])', [userIds]),
  ]);
  const mutedSet = new Set(muted.rows.map((m) => `${m.user_id}:${m.type}`));
  let delivered = 0;
  const failedThisRun = new Set(); // una suscripción que falla se omite el resto de la corrida
  for (const n of fresh) {
    if (mutedSet.has(`${n.user_id}:${n.type}`)) continue;
    // Contenido mínimo: sin montos ni datos personales sensibles.
    const payload = JSON.stringify({
      title: TYPE_LABEL[n.type],
      body: n.message,
      ref: n.ref_label,
      link: n.link || '/',
      tag: `n-${n.id}`,
      ts: new Date(n.created_at).getTime(),
    });
    for (const s of subs.rows.filter((x) => x.user_id === n.user_id && !failedThisRun.has(x.id))) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 6 * 3600, urgency: 'normal' });
        delivered += 1;
        await query('UPDATE push_subscriptions SET failures = 0, last_success_at = now() WHERE id = $1', [s.id]);
      } catch (err) {
        failedThisRun.add(s.id);
        if (err.statusCode === 404 || err.statusCode === 410) {
          await query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]); // suscripción vencida
        } else {
          await query('DELETE FROM push_subscriptions WHERE id = $1 AND failures >= 4', [s.id]);
          await query('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = $1', [s.id]);
          console.warn('[push] envío fallido', err.statusCode || err.message);
        }
      }
    }
  }
  return delivered;
}

module.exports = {
  notify, dispatchPush, usersWithPermission, admins, TYPE_LABEL, pushEnabled,
};
