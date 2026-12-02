'use strict';
const express = require('express');
const { query, withTransaction } = require('../db');
const { hashPassword } = require('../lib/crypto');
const { ah, badRequest, notFound, forbidden } = require('../lib/errors');
const {
  validate, z, text, optText, email, phone, password, money, id, idParam, pagination, dateStr, optEmail, rfc,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { requirePermission, requireAnyPermission } = require('../middleware/auth');
const { revokeSessions } = require('./auth');

const router = express.Router();

// ================================================================ usuarios
const USER_COLS = `u.id, u.first_name, u.last_name, u.email, u.phone, u.active, u.totp_enabled,
  u.last_login_at, u.created_at, u.locked_until, r.code AS role, r.name AS role_name`;

router.get('/users', requirePermission('users.manage'), ah(async (_req, res) => {
  const { rows } = await query(`SELECT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.active DESC, u.first_name`);
  res.json(rows);
}));

// Lista reducida para asignar técnicos
router.get('/users/technicians', requireAnyPermission('repairs.view', 'reports.financial'), ah(async (_req, res) => {
  const { rows } = await query(`SELECT id, first_name || ' ' || last_name AS name FROM users WHERE active ORDER BY first_name`);
  res.json(rows);
}));

const userBody = z.object({
  firstName: text(80), lastName: text(80, 0).default(''), email, phone,
  role: z.enum(['admin', 'employee']),
});

router.post('/users', requirePermission('users.manage'), validate({
  body: userBody.extend({ password }),
}), ah(async (req, res) => {
  const b = req.body;
  const { rows } = await query(
    `INSERT INTO users(role_id, first_name, last_name, email, phone, password_hash, must_change_password)
     VALUES ((SELECT id FROM roles WHERE code=$1), $2,$3,$4,$5,$6, TRUE) RETURNING id`,
    [b.role, b.firstName, b.lastName, b.email, b.phone, await hashPassword(b.password)],
  );
  await audit(null, req, { action: 'user.create', entity: 'user', entityId: rows[0].id, summary: `Alta de usuario ${b.email} (${b.role})` });
  res.status(201).json({ id: rows[0].id });
}));

router.patch('/users/:id', requirePermission('users.manage'), validate({
  params: idParam, body: userBody.partial().extend({ active: z.boolean().optional() }),
}), ah(async (req, res) => {
  const b = req.body;
  if (req.params.id === req.user.id && (b.active === false || (b.role && b.role !== req.user.role))) {
    throw badRequest('No puedes desactivar tu propia cuenta ni cambiar tu rol.');
  }
  const { rows } = await query(
    `UPDATE users SET
        first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name),
        email = COALESCE($4, email), phone = CASE WHEN $5::boolean THEN $6 ELSE phone END,
        role_id = COALESCE((SELECT id FROM roles WHERE code = $7), role_id),
        active = COALESCE($8, active), updated_at = now()
      WHERE id = $1 RETURNING id, active`,
    [req.params.id, b.firstName, b.lastName, b.email, req.bodyKeys.has('phone'), b.phone ?? null, b.role ?? null, b.active ?? null],
  );
  if (!rows[0]) throw notFound('Usuario no encontrado.');
  if (b.active === false || b.role) await revokeSessions(req.params.id);
  if (b.active === false) await query('DELETE FROM push_subscriptions WHERE user_id = $1', [req.params.id]);
  await audit(null, req, { action: 'user.update', entity: 'user', entityId: req.params.id, summary: 'Edición de usuario', details: { ...b } });
  res.json({ ok: true });
}));

router.post('/users/:id/reset-password', requirePermission('users.manage'), validate({
  params: idParam, body: z.object({ password }),
}), ah(async (req, res) => {
  const { rowCount } = await query(
    `UPDATE users SET password_hash=$1, must_change_password=TRUE, password_changed_at=now(),
            failed_logins=0, locked_until=NULL, updated_at=now() WHERE id=$2`,
    [await hashPassword(req.body.password), req.params.id],
  );
  if (!rowCount) throw notFound('Usuario no encontrado.');
  await revokeSessions(req.params.id);
  await audit(null, req, { action: 'user.reset_password', entity: 'user', entityId: req.params.id, summary: 'Asignó contraseña temporal' });
  res.json({ ok: true });
}));

router.post('/users/:id/unlock', requirePermission('users.manage'), validate({ params: idParam }), ah(async (req, res) => {
  await query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1', [req.params.id]);
  await audit(null, req, { action: 'user.unlock', entity: 'user', entityId: req.params.id, summary: 'Desbloqueó cuenta' });
  res.json({ ok: true });
}));

router.post('/users/:id/revoke-sessions', requirePermission('users.manage'), validate({ params: idParam }), ah(async (req, res) => {
  await revokeSessions(req.params.id, req.params.id === req.user.id ? req.session.id : null);
  await audit(null, req, { action: 'user.revoke_sessions', entity: 'user', entityId: req.params.id, summary: 'Cerró las sesiones del usuario' });
  res.json({ ok: true });
}));

router.post('/users/:id/reset-2fa', requirePermission('users.manage'), validate({ params: idParam }), ah(async (req, res) => {
  await query('UPDATE users SET totp_enabled=FALSE, totp_secret=NULL, totp_last_step=NULL WHERE id=$1', [req.params.id]);
  await revokeSessions(req.params.id);
  await audit(null, req, { action: 'user.reset_2fa', entity: 'user', entityId: req.params.id, summary: 'Restableció la verificación en dos pasos' });
  res.json({ ok: true });
}));

// ================================================================ roles y permisos
router.get('/roles', requirePermission('users.manage'), ah(async (_req, res) => {
  const [roles, perms] = await Promise.all([
    query(`SELECT r.id, r.code, r.name, r.is_admin,
             ARRAY(SELECT permission_code FROM role_permissions rp WHERE rp.role_id = r.id ORDER BY 1) AS permissions
             FROM roles r ORDER BY r.id`),
    query('SELECT code, module, description, admin_only FROM permissions ORDER BY module, code'),
  ]);
  res.json({ roles: roles.rows, permissions: perms.rows });
}));

router.put('/roles/:id/permissions', requirePermission('users.manage'), validate({
  params: idParam, body: z.object({ permissions: z.array(z.string().max(60)).max(100) }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT id, is_admin, name FROM roles WHERE id = $1 FOR UPDATE', [req.params.id]);
    const role = rows[0];
    if (!role) throw notFound('Rol no encontrado.');
    if (role.is_admin) throw forbidden('Los permisos del administrador no se pueden reducir.');
    const allowed = await client.query(
      'SELECT code FROM permissions WHERE code = ANY($1::text[]) AND NOT admin_only',
      [req.body.permissions],
    );
    if (allowed.rowCount !== new Set(req.body.permissions).size) {
      throw badRequest('Uno o más permisos no existen o son exclusivos del administrador.');
    }
    await client.query('DELETE FROM role_permissions WHERE role_id = $1', [role.id]);
    await client.query(
      'INSERT INTO role_permissions(role_id, permission_code) SELECT $1, unnest($2::text[])',
      [role.id, allowed.rows.map((r) => r.code)],
    );
    await audit(client, req, {
      action: 'role.permissions', entity: 'role', entityId: role.id,
      summary: `Actualizó permisos del rol ${role.name}`, details: { permissions: req.body.permissions },
    });
  });
  res.json({ ok: true });
}));

// ================================================================ configuración
router.get('/settings', ah(async (_req, res) => {
  const { rows } = await query('SELECT * FROM settings WHERE id = 1');
  res.json(rows[0]);
}));

router.put('/settings', requirePermission('settings.manage'), validate({
  body: z.object({
    business_name: text(120), legal_name: optText(160), rfc, address: optText(300),
    phone, email: optEmail,
    tax_rate: z.coerce.number().min(0).max(0.5),
    prices_include_tax: z.boolean(),
    max_employee_discount: z.coerce.number().min(0).max(100),
    ticket_footer: optText(300), repair_terms: optText(1000),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  await query(
    `UPDATE settings SET business_name=$1, legal_name=$2, rfc=$3, address=$4, phone=$5, email=$6,
       tax_rate=$7, prices_include_tax=$8, max_employee_discount=$9, ticket_footer=$10, repair_terms=$11, updated_at=now()
     WHERE id = 1`,
    [b.business_name, b.legal_name, b.rfc, b.address, b.phone, b.email, b.tax_rate, b.prices_include_tax,
      b.max_employee_discount, b.ticket_footer, b.repair_terms],
  );
  await audit(null, req, { action: 'settings.update', entity: 'settings', entityId: 1, summary: 'Actualizó la configuración', details: b });
  res.json({ ok: true });
}));

// ================================================================ servicios (mano de obra)
router.get('/services', ah(async (req, res) => {
  const all = req.query.all === '1' && req.user.permissions.has('settings.manage');
  const { rows } = await query(`SELECT * FROM services ${all ? '' : 'WHERE active'} ORDER BY name`);
  res.json(rows);
}));

const serviceBody = z.object({ name: text(120), description: optText(300), default_price: money, active: z.boolean().default(true) });

router.post('/services', requirePermission('settings.manage'), validate({ body: serviceBody }), ah(async (req, res) => {
  const b = req.body;
  const { rows } = await query(
    'INSERT INTO services(name, description, default_price, active) VALUES ($1,$2,$3,$4) RETURNING id',
    [b.name, b.description, b.default_price, b.active],
  );
  await audit(null, req, { action: 'service.create', entity: 'service', entityId: rows[0].id, summary: `Alta de servicio ${b.name}` });
  res.status(201).json({ id: rows[0].id });
}));

router.patch('/services/:id', requirePermission('settings.manage'), validate({ params: idParam, body: serviceBody }), ah(async (req, res) => {
  const b = req.body;
  const { rowCount } = await query(
    'UPDATE services SET name=$2, description=$3, default_price=$4, active=$5 WHERE id=$1',
    [req.params.id, b.name, b.description, b.default_price, b.active],
  );
  if (!rowCount) throw notFound('Servicio no encontrado.');
  await audit(null, req, { action: 'service.update', entity: 'service', entityId: req.params.id, summary: `Editó servicio ${b.name}` });
  res.json({ ok: true });
}));

// ================================================================ auditoría
router.get('/audit', requirePermission('audit.view'), validate({
  query: pagination.extend({
    userId: id.optional(), entity: z.string().max(40).optional(), action: z.string().max(60).optional(),
    from: dateStr.optional(), to: dateStr.optional(),
  }),
}), ah(async (req, res) => {
  const q = req.query;
  const where = ['TRUE'];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (q.userId) add('a.user_id = ?', q.userId);
  if (q.entity) add('a.entity = ?', q.entity);
  if (q.action) add('a.action ILIKE ?', `%${q.action}%`);
  if (q.from) add('a.created_at >= ?::date', q.from);
  if (q.to) add("a.created_at < ?::date + interval '1 day'", q.to);
  params.push(q.pageSize, (q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT a.id, a.action, a.entity, a.entity_id, a.summary, a.details, a.ip, a.created_at,
            u.first_name || ' ' || u.last_name AS user_name, count(*) OVER() AS total_count
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE ${where.join(' AND ')}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  res.json({ rows, total: rows[0]?.total_count ?? 0 });
}));

module.exports = { router };
