'use strict';
const express = require('express');
const { query, withTransaction } = require('../db');
const { ah, notFound } = require('../lib/errors');
const {
  validate, z, text, optText, optEmail, phone, rfc, id, idParam, pagination,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { whereBuilder, likeEscape } = require('../lib/sql');
const { idempotent } = require('../middleware/idempotency');
const { requirePermission, can } = require('../middleware/auth');

const router = express.Router();

const EQUIPMENT_TYPES = ['laptop', 'desktop', 'all_in_one', 'tablet', 'printer', 'monitor', 'other'];

const customerBody = z.object({
  first_name: text(80),
  last_name: text(120, 0).default(''),
  phone,
  email: optEmail,
  address: optText(300),
  rfc,
  notes: optText(1000),
});

const equipmentBody = z.object({
  equipment_type: z.enum(EQUIPMENT_TYPES),
  brand: optText(80),
  model: optText(120),
  serial_number: optText(80),
  description: optText(500),
});

/** Inserta un cliente (reutilizado por el registro de reparaciones). */
async function insertCustomer(client, req, b) {
  const { rows } = await client.query(
    `INSERT INTO customers(first_name, last_name, phone, email, address, rfc, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, first_name, last_name`,
    [b.first_name, b.last_name, b.phone, b.email, b.address, b.rfc, b.notes, req.user.id],
  );
  await audit(client, req, {
    action: 'customer.create', entity: 'customer', entityId: rows[0].id,
    summary: `Alta de cliente ${b.first_name} ${b.last_name}`.trim(),
  });
  return rows[0];
}

async function insertEquipment(client, customerId, e) {
  const { rows } = await client.query(
    `INSERT INTO equipment(customer_id, equipment_type, brand, model, serial_number, description)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [customerId, e.equipment_type, e.brand, e.model, e.serial_number, e.description],
  );
  return rows[0];
}

router.get('/', requirePermission('customers.view'), validate({
  query: pagination.extend({ search: z.string().max(100).optional() }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  w.raw('c.active');
  if (q.search) {
    w.add(`((c.first_name || ' ' || c.last_name) ILIKE ? OR c.phone ILIKE ? OR c.email ILIKE ?)`, likeEscape(q.search));
  }
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT c.id, c.first_name, c.last_name, c.phone, c.email, c.created_at,
            (SELECT count(*) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS purchases,
            (SELECT count(*) FROM repairs r WHERE r.customer_id = c.id) AS repairs,
            COALESCE((SELECT sum(GREATEST(r.total - r.paid, 0)) FROM repairs r
                       WHERE r.customer_id = c.id AND r.status NOT IN ('cancelled')), 0) AS pending_balance,
            count(*) OVER() AS total_count
       FROM customers c
      WHERE ${w.sql}
      ORDER BY c.first_name, c.last_name
      LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.set('Cache-Control', 'private, no-store');
  res.json({ rows, total: rows[0]?.total_count ?? 0 });
}));

router.post('/', requirePermission('customers.manage'), idempotent({ required: false }), validate({ body: customerBody }), ah(async (req, res) => {
  const c = await withTransaction((client) => insertCustomer(client, req, req.body));
  res.status(201).json(c);
}));

router.get('/:id', requirePermission('customers.view'), validate({ params: idParam }), ah(async (req, res) => {
  const { rows } = await query('SELECT * FROM customers WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw notFound('Cliente no encontrado.');
  const ownOnly = !can(req, 'sales.view_all');
  const [equipment, sales, repairs, summary] = await Promise.all([
    query('SELECT * FROM equipment WHERE customer_id = $1 ORDER BY created_at DESC', [req.params.id]),
    query(
      `SELECT s.id, s.folio, s.total, s.status, s.created_at, u.first_name AS user_name
         FROM sales s JOIN users u ON u.id = s.user_id
        WHERE s.customer_id = $1 AND ($2::bigint IS NULL OR s.user_id = $2)
        ORDER BY s.created_at DESC LIMIT 100`,
      [req.params.id, ownOnly ? req.user.id : null],
    ),
    query(
      `SELECT r.id, r.folio, r.status, r.total, r.paid, GREATEST(r.total - r.paid, 0) AS balance, r.created_at,
              e.equipment_type, e.brand, e.model
         FROM repairs r JOIN equipment e ON e.id = r.equipment_id
        WHERE r.customer_id = $1 ORDER BY r.created_at DESC LIMIT 100`,
      [req.params.id],
    ),
    query(
      `SELECT
         COALESCE((SELECT sum(total) FROM sales WHERE customer_id = $1 AND status = 'completed'), 0) AS total_purchased,
         COALESCE((SELECT sum(amount) FROM repair_payments rp JOIN repairs r ON r.id = rp.repair_id
                    WHERE r.customer_id = $1 AND rp.status = 'valid'), 0) AS total_repair_payments,
         COALESCE((SELECT sum(GREATEST(total - paid, 0)) FROM repairs WHERE customer_id = $1 AND status <> 'cancelled'), 0) AS pending_balance`,
      [req.params.id],
    ),
  ]);
  res.set('Cache-Control', 'private, no-store');
  res.json({
    ...rows[0],
    equipment: equipment.rows,
    sales: sales.rows,
    repairs: repairs.rows,
    summary: summary.rows[0],
  });
}));

router.patch('/:id', requirePermission('customers.manage'), validate({ params: idParam, body: customerBody }), ah(async (req, res) => {
  const b = req.body;
  const { rowCount } = await query(
    `UPDATE customers SET first_name=$2, last_name=$3, phone=$4, email=$5, address=$6, rfc=$7, notes=$8, updated_at=now()
      WHERE id=$1`,
    [req.params.id, b.first_name, b.last_name, b.phone, b.email, b.address, b.rfc, b.notes],
  );
  if (!rowCount) throw notFound('Cliente no encontrado.');
  await audit(null, req, { action: 'customer.update', entity: 'customer', entityId: req.params.id, summary: `Editó cliente ${b.first_name} ${b.last_name}`.trim() });
  res.json({ ok: true });
}));

router.get('/:id/equipment', requirePermission('customers.view'), validate({ params: idParam }), ah(async (req, res) => {
  const { rows } = await query('SELECT * FROM equipment WHERE customer_id = $1 ORDER BY created_at DESC', [req.params.id]);
  res.json(rows);
}));

router.post('/:id/equipment', requirePermission('customers.manage'), validate({ params: idParam, body: equipmentBody }), ah(async (req, res) => {
  const eq = await withTransaction(async (client) => {
    const c = await client.query('SELECT id FROM customers WHERE id = $1', [req.params.id]);
    if (!c.rows[0]) throw notFound('Cliente no encontrado.');
    const e = await insertEquipment(client, req.params.id, req.body);
    await audit(client, req, { action: 'equipment.create', entity: 'customer', entityId: req.params.id, summary: 'Registró un equipo' });
    return e;
  });
  res.status(201).json(eq);
}));

router.patch('/:id/equipment/:equipmentId', requirePermission('customers.manage'), validate({
  params: z.object({ id, equipmentId: id }), body: equipmentBody,
}), ah(async (req, res) => {
  const e = req.body;
  const { rowCount } = await query(
    `UPDATE equipment SET equipment_type=$3, brand=$4, model=$5, serial_number=$6, description=$7
      WHERE id=$2 AND customer_id=$1`,
    [req.params.id, req.params.equipmentId, e.equipment_type, e.brand, e.model, e.serial_number, e.description],
  );
  if (!rowCount) throw notFound('Equipo no encontrado.');
  res.json({ ok: true });
}));

module.exports = { router, customerBody, equipmentBody, insertCustomer, insertEquipment };
