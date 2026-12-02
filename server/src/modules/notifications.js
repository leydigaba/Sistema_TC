'use strict';
const express = require('express');
const config = require('../config');
const { query, withTransaction } = require('../db');
const { ah, badRequest, notFound } = require('../lib/errors');
const { validate, z, idParam } = require('../lib/validate');
const { notify, TYPE_LABEL, pushEnabled } = require('../lib/notify');

const router = express.Router();
const TYPES = Object.keys(TYPE_LABEL).filter((t) => t !== 'test');

// ---------------------------------------------------------------- bandeja
router.get('/notifications', validate({
  query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), unread: z.enum(['0', '1']).optional() }),
}), ah(async (req, res) => {
  const [list, count] = await Promise.all([
    query(
      `SELECT id, type, message, ref_label, link, created_at, read_at FROM notifications
        WHERE user_id = $1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL)
        ORDER BY created_at DESC, id DESC LIMIT $3`,
      [req.user.id, req.query.unread === '1', req.query.limit],
    ),
    query('SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [req.user.id]),
  ]);
  res.set('Cache-Control', 'private, no-store');
  res.json({
    items: list.rows.map((n) => ({ ...n, category: TYPE_LABEL[n.type] })),
    unread: count.rows[0].n,
  });
}));

router.post('/notifications/:id/read', validate({ params: idParam }), ah(async (req, res) => {
  await query('UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));

router.post('/notifications/read-all', ah(async (req, res) => {
  await query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- push
router.get('/push/config', ah(async (req, res) => {
  const [subs, muted] = await Promise.all([
    query('SELECT endpoint FROM push_subscriptions WHERE user_id = $1', [req.user.id]),
    query('SELECT type FROM push_muted_types WHERE user_id = $1', [req.user.id]),
  ]);
  res.json({
    enabled: pushEnabled,
    publicKey: pushEnabled ? config.push.publicKey : null,
    endpoints: subs.rows.map((s) => s.endpoint),
    types: TYPES.map((t) => ({ type: t, label: TYPE_LABEL[t], muted: muted.rows.some((m) => m.type === t) })),
  });
}));

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'El endpoint debe usar HTTPS.'),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});

router.post('/push/subscribe', validate({ body: subscriptionSchema }), ah(async (req, res) => {
  if (!pushEnabled) throw badRequest('Las notificaciones push no están configuradas en el servidor.');
  const { endpoint, keys } = req.body;
  // Si el navegador ya estaba suscrito con otra cuenta, se reasigna al usuario actual.
  await query(
    `INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh,
       auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, failures = 0`,
    [req.user.id, endpoint, keys.p256dh, keys.auth, String(req.get('user-agent') || '').slice(0, 300)],
  );
  res.status(201).json({ ok: true });
}));

router.post('/push/unsubscribe', validate({ body: z.object({ endpoint: z.string().max(1000) }) }), ah(async (req, res) => {
  await query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [req.body.endpoint, req.user.id]);
  res.json({ ok: true });
}));

router.put('/push/preferences', validate({
  body: z.object({ muted: z.array(z.enum(TYPES)).max(TYPES.length) }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    await client.query('DELETE FROM push_muted_types WHERE user_id = $1', [req.user.id]);
    if (req.body.muted.length) {
      await client.query('INSERT INTO push_muted_types(user_id, type) SELECT $1, unnest($2::text[])', [req.user.id, req.body.muted]);
    }
  });
  res.json({ ok: true });
}));

router.post('/push/test', ah(async (req, res) => {
  const { rows } = await query('SELECT count(*) AS n FROM push_subscriptions WHERE user_id = $1', [req.user.id]);
  if (!rows[0].n) throw notFound('Este usuario no tiene dispositivos suscritos.');
  await notify(null, {
    to: [req.user.id], type: 'test', message: 'Las notificaciones de este dispositivo funcionan correctamente.', link: '/perfil',
  });
  res.json({ ok: true, devices: rows[0].n });
}));

module.exports = { router };
