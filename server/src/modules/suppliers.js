'use strict';
const express = require('express');
const { query, withTransaction } = require('../db');
const { ah, badRequest, notFound, conflict } = require('../lib/errors');
const {
  validate, z, text, optText, optEmail, phone, rfc, money, id, qty, idParam, pagination, dateStr,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { notify, usersWithPermission } = require('../lib/notify');
const { nextFolio } = require('../lib/folio');
const { toCents, fromCents } = require('../lib/money');
const { lockProducts, moveStock, addSerials } = require('../lib/stock');
const { whereBuilder, likeEscape } = require('../lib/sql');
const { idempotent } = require('../middleware/idempotency');
const { requirePermission, can } = require('../middleware/auth');

// ================================================================ proveedores
const suppliers = express.Router();

const supplierBody = z.object({
  business_name: text(160),
  rfc,
  contact_name: optText(120),
  phone,
  email: optEmail,
  address: optText(300),
  notes: optText(1000),
  active: z.boolean().default(true),
});

suppliers.get('/', requirePermission('suppliers.view'), validate({
  query: pagination.extend({ search: z.string().max(100).optional(), includeInactive: z.enum(['0', '1']).optional() }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (q.includeInactive !== '1') w.raw('s.active');
  if (q.search) w.add('(s.business_name ILIKE ? OR s.contact_name ILIKE ? OR s.rfc ILIKE ?)', likeEscape(q.search));
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT s.id, s.business_name, s.rfc, s.contact_name, s.phone, s.email, s.active,
            (SELECT count(*) FROM products p WHERE p.supplier_id = s.id AND p.active) AS products,
            (SELECT max(created_at) FROM purchases pu WHERE pu.supplier_id = s.id) AS last_purchase_at,
            count(*) OVER() AS total_count
       FROM suppliers s WHERE ${w.sql}
      ORDER BY s.business_name LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.json({ rows, total: rows[0]?.total_count ?? 0 });
}));

// Lista mínima para formularios (se guarda en caché para capturar compras sin conexión).
suppliers.get('/options', requirePermission('purchases.manage'), ah(async (_req, res) => {
  const { rows } = await query('SELECT id, business_name FROM suppliers WHERE active ORDER BY business_name LIMIT 1000');
  res.set('Cache-Control', 'private, no-cache');
  res.json(rows);
}));

suppliers.post('/', requirePermission('suppliers.manage'), validate({ body: supplierBody }), ah(async (req, res) => {
  const b = req.body;
  const { rows } = await query(
    `INSERT INTO suppliers(business_name, rfc, contact_name, phone, email, address, notes, active, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [b.business_name, b.rfc, b.contact_name, b.phone, b.email, b.address, b.notes, b.active, req.user.id],
  );
  await audit(null, req, { action: 'supplier.create', entity: 'supplier', entityId: rows[0].id, summary: `Alta de proveedor ${b.business_name}` });
  res.status(201).json({ id: rows[0].id });
}));

suppliers.get('/:id', requirePermission('suppliers.view'), validate({ params: idParam }), ah(async (req, res) => {
  const { rows } = await query('SELECT * FROM suppliers WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw notFound('Proveedor no encontrado.');
  const showCost = can(req, 'inventory.view_cost');
  const [products, purchases, summary] = await Promise.all([
    query(
      `SELECT DISTINCT ON (p.id) p.id, p.sku, p.name, p.stock, p.min_stock, ${showCost ? 'p.cost_price,' : ''} p.sale_price
         FROM products p
        WHERE p.active AND (p.supplier_id = $1 OR p.id IN (
              SELECT pi.product_id FROM purchase_items pi JOIN purchases pu ON pu.id = pi.purchase_id WHERE pu.supplier_id = $1))
        ORDER BY p.id`,
      [req.params.id],
    ),
    can(req, 'purchases.manage') || can(req, 'reports.financial')
      ? query(
        `SELECT pu.id, pu.folio, pu.status, pu.total, pu.invoice_ref, pu.created_at, pu.received_at,
                (SELECT count(*) FROM purchase_items WHERE purchase_id = pu.id) AS items
           FROM purchases pu WHERE pu.supplier_id = $1 ORDER BY pu.created_at DESC LIMIT 100`,
        [req.params.id],
      )
      : { rows: [] },
    query(
      `SELECT COALESCE(sum(total) FILTER (WHERE status = 'received'), 0) AS total_purchased,
              count(*) FILTER (WHERE status = 'pending') AS pending_orders
         FROM purchases WHERE supplier_id = $1`,
      [req.params.id],
    ),
  ]);
  res.json({ ...rows[0], products: products.rows, purchases: purchases.rows, summary: summary.rows[0] });
}));

suppliers.patch('/:id', requirePermission('suppliers.manage'), validate({ params: idParam, body: supplierBody }), ah(async (req, res) => {
  const b = req.body;
  const { rowCount } = await query(
    `UPDATE suppliers SET business_name=$2, rfc=$3, contact_name=$4, phone=$5, email=$6, address=$7, notes=$8,
            active=$9, updated_at=now() WHERE id=$1`,
    [req.params.id, b.business_name, b.rfc, b.contact_name, b.phone, b.email, b.address, b.notes, b.active],
  );
  if (!rowCount) throw notFound('Proveedor no encontrado.');
  await audit(null, req, { action: 'supplier.update', entity: 'supplier', entityId: req.params.id, summary: `Editó proveedor ${b.business_name}` });
  res.json({ ok: true });
}));

// ================================================================ compras / entradas
const purchases = express.Router();

purchases.get('/', requirePermission('purchases.manage'), validate({
  query: pagination.extend({
    supplierId: id.optional(), status: z.enum(['pending', 'received', 'cancelled']).optional(),
    from: dateStr.optional(), to: dateStr.optional(),
  }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (q.supplierId) w.add('pu.supplier_id = ?', q.supplierId);
  if (q.status) w.add('pu.status = ?', q.status);
  if (q.from) w.add('pu.created_at >= ?::date', q.from);
  if (q.to) w.add("pu.created_at < ?::date + interval '1 day'", q.to);
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT pu.id, pu.folio, pu.status, pu.total, pu.invoice_ref, pu.created_at, pu.received_at,
            s.business_name AS supplier, u.first_name || ' ' || u.last_name AS created_by_name,
            count(*) OVER() AS total_count
       FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id JOIN users u ON u.id = pu.created_by
      WHERE ${w.sql} ORDER BY pu.created_at DESC LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.json({ rows, total: rows[0]?.total_count ?? 0 });
}));

purchases.get('/:id', requirePermission('purchases.manage'), validate({ params: idParam }), ah(async (req, res) => {
  const { rows } = await query(
    `SELECT pu.*, s.business_name AS supplier, s.rfc AS supplier_rfc,
            cu.first_name || ' ' || cu.last_name AS created_by_name,
            ru.first_name || ' ' || ru.last_name AS received_by_name
       FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id
       JOIN users cu ON cu.id = pu.created_by LEFT JOIN users ru ON ru.id = pu.received_by
      WHERE pu.id = $1`,
    [req.params.id],
  );
  if (!rows[0]) throw notFound('Compra no encontrada.');
  const items = await query(
    `SELECT pi.*, p.sku, p.name, p.track_serial FROM purchase_items pi JOIN products p ON p.id = pi.product_id
      WHERE pi.purchase_id = $1 ORDER BY pi.id`,
    [req.params.id],
  );
  res.json({ ...rows[0], items: items.rows });
}));

/** Aplica la recepción de una compra: suma existencias, registra series y actualiza costo. */
async function receivePurchase(client, req, purchaseId) {
  const { rows } = await client.query('SELECT * FROM purchases WHERE id = $1 FOR UPDATE', [purchaseId]);
  const pu = rows[0];
  if (!pu) throw notFound('Compra no encontrada.');
  if (pu.status !== 'pending') throw conflict('Solo se pueden recibir compras pendientes.');
  const items = await client.query('SELECT * FROM purchase_items WHERE purchase_id = $1 ORDER BY product_id', [purchaseId]);
  const products = await lockProducts(client, items.rows.map((i) => i.product_id));
  for (const it of items.rows) {
    const p = products.get(it.product_id);
    if (p.track_serial) {
      if (it.serials.length !== it.quantity) {
        throw badRequest(`Captura ${it.quantity} número(s) de serie para ${p.name}.`);
      }
      await addSerials(client, p.id, it.serials);
    }
    await moveStock(client, {
      productId: p.id, quantity: it.quantity, type: 'purchase', referenceType: 'purchase',
      referenceId: pu.id, unitCost: it.unit_cost, reason: `Compra ${pu.folio}`, userId: req.user.id,
    });
    await client.query('UPDATE products SET cost_price = $1, supplier_id = COALESCE(supplier_id, $2) WHERE id = $3', [it.unit_cost, pu.supplier_id, p.id]);
  }
  await client.query(
    `UPDATE purchases SET status='received', received_by=$2, received_at=now() WHERE id=$1`,
    [purchaseId, req.user.id],
  );
  await audit(client, req, {
    action: 'purchase.receive', entity: 'purchase', entityId: purchaseId,
    summary: `Recepción de compra ${pu.folio} (${items.rowCount} partidas)`,
  });
  await notify(client, {
    to: await usersWithPermission(client.query.bind(client), 'purchases.manage'), exclude: req.user.id,
    type: 'purchase_registered', message: `Se recibió una compra (${items.rowCount} partida(s)); las existencias se actualizaron.`,
    refLabel: `Compra ${pu.folio}`, link: `/compras/${purchaseId}`, dedupeKey: `purchase_received:${purchaseId}`,
  });
}

purchases.post('/', requirePermission('purchases.manage'), idempotent(), validate({
  body: z.object({
    supplier_id: id,
    invoice_ref: optText(60),
    notes: optText(1000),
    receive_now: z.boolean().default(false),
    items: z.array(z.object({
      product_id: id,
      quantity: qty,
      unit_cost: money,
      serials: z.array(z.string().max(80)).max(1000).default([]),
    })).min(1, 'Agrega al menos un producto.').max(200),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  if (new Set(b.items.map((i) => i.product_id)).size !== b.items.length) {
    throw badRequest('Cada producto debe aparecer una sola vez en la compra.');
  }
  const result = await withTransaction(async (client) => {
    const s = await client.query('SELECT id, active FROM suppliers WHERE id = $1', [b.supplier_id]);
    if (!s.rows[0]?.active) throw badRequest('El proveedor no existe o está inactivo.');
    await lockProducts(client, b.items.map((i) => i.product_id));
    const folio = await nextFolio(client, 'C');
    const totalCents = b.items.reduce((sum, i) => sum + toCents(i.unit_cost) * i.quantity, 0);
    const { rows } = await client.query(
      `INSERT INTO purchases(folio, supplier_id, invoice_ref, notes, total, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, folio`,
      [folio, b.supplier_id, b.invoice_ref, b.notes, fromCents(totalCents), req.user.id],
    );
    const pu = rows[0];
    for (const it of b.items) {
      await client.query(
        `INSERT INTO purchase_items(purchase_id, product_id, quantity, unit_cost, line_total, serials)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [pu.id, it.product_id, it.quantity, it.unit_cost, fromCents(toCents(it.unit_cost) * it.quantity),
          it.serials.map((x) => x.trim().toUpperCase()).filter(Boolean)],
      );
    }
    await audit(client, req, { action: 'purchase.create', entity: 'purchase', entityId: pu.id, summary: `Registró compra ${pu.folio}` });
    if (b.receive_now) await receivePurchase(client, req, pu.id);
    else {
      await notify(client, {
        to: await usersWithPermission(client.query.bind(client), 'purchases.manage'), exclude: req.user.id,
        type: 'purchase_registered', message: `Se registró una compra pendiente de recibir con ${b.items.length} producto(s).`,
        refLabel: `Compra ${pu.folio}`, link: `/compras/${pu.id}`,
      });
    }
    return pu;
  });
  res.status(201).json(result);
}));

purchases.post('/:id/receive', requirePermission('purchases.manage'), validate({
  params: idParam,
  body: z.object({
    serials: z.record(z.string().regex(/^\d+$/), z.array(z.string().max(80)).max(1000)).optional(),
  }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    // Permite capturar las series al momento de recibir (por partida).
    if (req.body.serials) {
      for (const [itemId, list] of Object.entries(req.body.serials)) {
        await client.query(
          'UPDATE purchase_items SET serials = $1 WHERE id = $2 AND purchase_id = $3',
          [list.map((x) => x.trim().toUpperCase()).filter(Boolean), Number(itemId), req.params.id],
        );
      }
    }
    await receivePurchase(client, req, req.params.id);
  });
  res.json({ ok: true });
}));

purchases.post('/:id/cancel', requirePermission('purchases.manage'), validate({
  params: idParam, body: z.object({ reason: text(300, 3) }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT folio, status FROM purchases WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!rows[0]) throw notFound('Compra no encontrada.');
    if (rows[0].status !== 'pending') throw conflict('Solo se pueden cancelar compras pendientes de recibir.');
    await client.query(
      `UPDATE purchases SET status='cancelled', cancelled_by=$2, cancelled_at=now(),
              notes = concat_ws(E'\\n', notes, 'Cancelación: ' || $3) WHERE id=$1`,
      [req.params.id, req.user.id, req.body.reason],
    );
    await audit(client, req, {
      action: 'purchase.cancel', entity: 'purchase', entityId: req.params.id,
      summary: `Canceló compra ${rows[0].folio}`, details: { reason: req.body.reason },
    });
  });
  res.json({ ok: true });
}));

module.exports = { suppliers, purchases };
