'use strict';
/**
 * Solicitudes de autorización: un empleado sin permiso para cancelar ventas o
 * ajustar inventario solicita la operación; un usuario autorizado la aprueba
 * (se ejecuta con la misma lógica transaccional) o la rechaza.
 */
const express = require('express');
const { query, withTransaction } = require('../db');
const { ah, badRequest, notFound, conflict, forbidden } = require('../lib/errors');
const {
  validate, z, text, optText, id, idParam, pagination,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { notify, usersWithPermission } = require('../lib/notify');
const { moveStock } = require('../lib/stock');
const { requirePermission, can } = require('../middleware/auth');
const { idempotent } = require('../middleware/idempotency');
const { cancelSale } = require('./sales');

const router = express.Router();
const APPROVER = { sale_cancel: 'sales.cancel', inventory_adjustment: 'inventory.adjust' };
const KIND_LABEL = { sale_cancel: 'Cancelación de venta', inventory_adjustment: 'Ajuste de inventario' };

function approverKinds(req) {
  return Object.entries(APPROVER).filter(([, perm]) => can(req, perm)).map(([k]) => k);
}

router.get('/', validate({
  query: pagination.extend({ status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']).optional() }),
}), ah(async (req, res) => {
  const kinds = approverKinds(req);
  if (!kinds.length && !can(req, 'approvals.request')) throw forbidden();
  const params = [req.query.status ?? null, kinds, req.user.id, req.query.pageSize, (req.query.page - 1) * req.query.pageSize];
  const { rows } = await query(
    `SELECT a.*, s.folio AS sale_folio, s.total AS sale_total, p.sku AS product_sku, p.name AS product_name, p.stock AS product_stock,
            ru.first_name || ' ' || ru.last_name AS requested_by_name, vu.first_name || ' ' || vu.last_name AS resolved_by_name,
            count(*) OVER() AS total_count
       FROM approval_requests a
       LEFT JOIN sales s ON s.id = a.sale_id
       LEFT JOIN products p ON p.id = a.product_id
       JOIN users ru ON ru.id = a.requested_by
       LEFT JOIN users vu ON vu.id = a.resolved_by
      WHERE ($1::text IS NULL OR a.status = $1)
        AND (a.kind = ANY($2::text[]) OR a.requested_by = $3)
      ORDER BY (a.status = 'pending') DESC, a.requested_at DESC
      LIMIT $4 OFFSET $5`,
    params,
  );
  res.json({ rows: rows.map((r) => ({ ...r, can_resolve: kinds.includes(r.kind) && r.requested_by !== req.user.id })), total: rows[0]?.total_count ?? 0, approverKinds: kinds });
}));

router.post('/', requirePermission('approvals.request'), idempotent({ required: false }), validate({
  body: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('sale_cancel'), sale_id: id, reason: text(300, 5) }),
    z.object({ kind: z.literal('inventory_adjustment'), product_id: id, counted_quantity: z.coerce.number().int().min(0).max(100000), reason: text(300, 5) }),
  ]),
}), ah(async (req, res) => {
  const b = req.body;
  const created = await withTransaction(async (client) => {
    let refLabel;
    let link;
    let values;
    if (b.kind === 'sale_cancel') {
      const { rows } = await client.query('SELECT id, folio, status, user_id FROM sales WHERE id = $1', [b.sale_id]);
      const sale = rows[0];
      if (!sale) throw notFound('Venta no encontrada.');
      if (!can(req, 'sales.view_all') && sale.user_id !== req.user.id) throw forbidden('Solo puedes solicitar la cancelación de tus propias ventas.');
      if (sale.status !== 'completed') throw conflict('La venta ya está cancelada.');
      refLabel = `Venta ${sale.folio}`;
      link = `/ventas/${sale.id}`;
      values = [b.kind, sale.id, null, null, null];
    } else {
      const { rows } = await client.query('SELECT id, sku, name, stock, track_serial FROM products WHERE id = $1', [b.product_id]);
      const p = rows[0];
      if (!p) throw notFound('Producto no encontrado.');
      if (p.track_serial) throw badRequest('Los productos con número de serie se ajustan con entradas o salidas por serie.');
      if (p.stock === b.counted_quantity) throw badRequest('La existencia contada es igual a la registrada.');
      refLabel = `Producto ${p.sku}`;
      link = `/inventario/${p.id}`;
      values = [b.kind, null, p.id, b.counted_quantity, p.stock];
    }
    const { rows } = await client.query(
      `INSERT INTO approval_requests(kind, sale_id, product_id, counted_quantity, stock_at_request, reason, requested_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [...values, b.reason, req.user.id],
    );
    await audit(client, req, { action: 'approval.request', entity: 'approval', entityId: rows[0].id, summary: `Solicitó ${KIND_LABEL[b.kind].toLowerCase()}: ${refLabel}`, details: { reason: b.reason } });
    await notify(client, {
      to: await usersWithPermission(client.query.bind(client), APPROVER[b.kind]), exclude: req.user.id,
      type: 'approval_required', message: `${req.user.name} solicita autorizar: ${KIND_LABEL[b.kind].toLowerCase()}.`,
      refLabel, link: '/autorizaciones',
    });
    return { id: rows[0].id };
  }).catch((err) => {
    if (err.code === '23505') throw conflict('Ya existe una solicitud pendiente para este registro.');
    throw err;
  });
  res.status(201).json(created);
}));

async function loadPending(client, requestId) {
  const { rows } = await client.query('SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE', [requestId]);
  const a = rows[0];
  if (!a) throw notFound('Solicitud no encontrada.');
  if (a.status !== 'pending') throw conflict('La solicitud ya fue resuelta.');
  return a;
}

router.post('/:id/approve', validate({ params: idParam, body: z.object({ note: optText(300) }) }), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const a = await loadPending(client, req.params.id);
    if (!can(req, APPROVER[a.kind])) throw forbidden('No tienes permiso para autorizar esta operación.');
    if (a.requested_by === req.user.id) throw forbidden('No puedes autorizar tu propia solicitud.');
    let refLabel;
    let link;
    if (a.kind === 'sale_cancel') {
      const sale = await cancelSale(client, req, a.sale_id, `${a.reason} (autorizada)`);
      refLabel = `Venta ${sale.folio}`;
      link = `/ventas/${sale.id}`;
    } else {
      // Se aplica la diferencia contada respecto a la existencia al momento de solicitar.
      const delta = a.counted_quantity - a.stock_at_request;
      const p = (await client.query('SELECT sku FROM products WHERE id = $1', [a.product_id])).rows[0];
      const mv = await moveStock(client, {
        productId: a.product_id, quantity: delta, type: 'adjustment', referenceType: 'manual',
        reason: `Ajuste autorizado: ${a.reason}`, userId: req.user.id,
      });
      await audit(client, req, {
        action: 'inventory.adjustment', entity: 'product', entityId: a.product_id,
        summary: `Ajuste autorizado de ${p.sku}: ${delta > 0 ? '+' : ''}${delta} (${mv.before} → ${mv.after})`,
      });
      refLabel = `Producto ${p.sku}`;
      link = `/inventario/${a.product_id}`;
    }
    await client.query(
      `UPDATE approval_requests SET status = 'approved', resolved_by = $2, resolved_at = now(), resolution_note = $3 WHERE id = $1`,
      [a.id, req.user.id, req.body.note],
    );
    await audit(client, req, { action: 'approval.approve', entity: 'approval', entityId: a.id, summary: `Autorizó ${KIND_LABEL[a.kind].toLowerCase()}: ${refLabel}` });
    await notify(client, {
      to: [a.requested_by], type: 'approval_resolved',
      message: `Se autorizó tu solicitud de ${KIND_LABEL[a.kind].toLowerCase()}.`, refLabel, link,
    });
  });
  res.json({ ok: true });
}));

router.post('/:id/reject', validate({ params: idParam, body: z.object({ note: text(300, 3) }) }), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const a = await loadPending(client, req.params.id);
    if (!can(req, APPROVER[a.kind])) throw forbidden('No tienes permiso para resolver esta solicitud.');
    await client.query(
      `UPDATE approval_requests SET status = 'rejected', resolved_by = $2, resolved_at = now(), resolution_note = $3 WHERE id = $1`,
      [a.id, req.user.id, req.body.note],
    );
    await audit(client, req, { action: 'approval.reject', entity: 'approval', entityId: a.id, summary: `Rechazó ${KIND_LABEL[a.kind].toLowerCase()}`, details: { note: req.body.note } });
    await notify(client, {
      to: [a.requested_by], type: 'approval_resolved',
      message: `Se rechazó tu solicitud de ${KIND_LABEL[a.kind].toLowerCase()}: ${req.body.note}`, link: '/autorizaciones',
    });
  });
  res.json({ ok: true });
}));

router.post('/:id/withdraw', validate({ params: idParam }), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const a = await loadPending(client, req.params.id);
    if (a.requested_by !== req.user.id) throw forbidden('Solo quien hizo la solicitud puede retirarla.');
    await client.query(`UPDATE approval_requests SET status = 'withdrawn', resolved_by = $2, resolved_at = now() WHERE id = $1`, [a.id, req.user.id]);
  });
  res.json({ ok: true });
}));

module.exports = { router };
