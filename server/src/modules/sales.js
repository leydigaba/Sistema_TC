'use strict';
const express = require('express');
const { query, withTransaction } = require('../db');
const { ah, badRequest, notFound, conflict, forbidden } = require('../lib/errors');
const {
  validate, z, text, optText, money, id, qty, idParam, pagination, dateStr,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { nextFolio } = require('../lib/folio');
const { toCents, fromCents, computeTax } = require('../lib/money');
const { lockProducts, moveStock, takeSerials } = require('../lib/stock');
const { whereBuilder, likeEscape } = require('../lib/sql');
const { receipt, sendPdf } = require('../lib/pdf');
const { idempotent } = require('../middleware/idempotency');
const { requirePermission, can } = require('../middleware/auth');

const router = express.Router();

const METHOD_LABEL = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia' };

const paymentSchema = z.object({
  method: z.enum(['cash', 'card', 'transfer']),
  amount: money.refine((v) => v > 0, 'El monto del pago debe ser mayor a cero.'),
  reference: optText(60),
  card_last4: z.union([z.string().regex(/^\d{4}$/, 'Solo los últimos 4 dígitos.'), z.null()]).optional().transform((v) => v ?? null),
});

/**
 * Valida los pagos contra el total y calcula el cambio. El cambio solo puede
 * entregarse del efectivo. Devuelve pagos aplicados (efectivo neto de cambio).
 * Exportada para reutilizarse en cobros de reparaciones.
 */
function settlePayments(payments, totalCents) {
  const cashTendered = payments.filter((p) => p.method === 'cash').reduce((s, p) => s + toCents(p.amount), 0);
  const nonCash = payments.filter((p) => p.method !== 'cash');
  const nonCashCents = nonCash.reduce((s, p) => s + toCents(p.amount), 0);
  if (nonCashCents > totalCents) throw badRequest('Los pagos con tarjeta o transferencia no pueden exceder el total.');
  const received = cashTendered + nonCashCents;
  if (received < totalCents) throw badRequest(`Pago insuficiente: faltan $${fromCents(totalCents - received)}.`);
  const change = received - totalCents;
  const applied = [...nonCash.map((p) => ({ ...p, cents: toCents(p.amount) }))];
  if (cashTendered - change > 0) {
    const firstCash = payments.find((p) => p.method === 'cash');
    applied.push({ method: 'cash', cents: cashTendered - change, reference: firstCash.reference, card_last4: null });
  }
  return { applied, receivedCents: received, changeCents: change };
}

// ================================================================ crear venta
router.post('/', requirePermission('sales.create'), idempotent(), validate({
  body: z.object({
    customer_id: z.union([id, z.null()]).optional().transform((v) => v ?? null),
    items: z.array(z.object({
      product_id: id,
      quantity: qty,
      serial_ids: z.array(id).max(500).default([]),
    })).min(1, 'Agrega al menos un producto.').max(100),
    discount: z.object({
      type: z.enum(['amount', 'percent']),
      value: money,
    }).optional(),
    payments: z.array(paymentSchema).min(1, 'Registra al menos un pago.').max(5),
    notes: optText(500),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  if (new Set(b.items.map((i) => i.product_id)).size !== b.items.length) {
    throw badRequest('Cada producto debe aparecer una sola vez; ajusta la cantidad.');
  }

  const sale = await withTransaction(async (client) => {
    const settings = (await client.query('SELECT tax_rate, prices_include_tax, max_employee_discount FROM settings WHERE id = 1')).rows[0];
    if (b.customer_id) {
      const c = await client.query('SELECT id FROM customers WHERE id = $1 AND active', [b.customer_id]);
      if (!c.rows[0]) throw badRequest('El cliente seleccionado no existe.');
    }

    // Bloqueo de productos: evita que dos ventas simultáneas vendan la misma existencia.
    const products = await lockProducts(client, b.items.map((i) => i.product_id));
    let subtotal = 0;
    const lines = b.items.map((it) => {
      const p = products.get(it.product_id);
      if (!p.active) throw conflict(`El producto "${p.name}" está inactivo.`);
      if (['pending', 'in_progress'].includes(p.refurbish_status)) {
        throw conflict(`"${p.name}" está pendiente de reacondicionamiento y no se puede vender todavía.`);
      }
      if (p.stock < it.quantity) {
        throw conflict(`Existencias insuficientes de "${p.name}". Disponibles: ${p.stock}.`);
      }
      if (p.track_serial && it.serial_ids.length !== it.quantity) {
        throw badRequest(`Selecciona ${it.quantity} número(s) de serie para "${p.name}".`);
      }
      if (!p.track_serial && it.serial_ids.length) throw badRequest(`"${p.name}" no maneja números de serie.`);
      const priceCents = toCents(p.sale_price); // el precio siempre se toma del servidor
      const lineCents = priceCents * it.quantity;
      subtotal += lineCents;
      return { ...it, product: p, priceCents, lineCents };
    });

    // Descuento según permisos
    let discount = 0;
    if (b.discount && b.discount.value > 0) {
      if (!can(req, 'sales.discount')) throw forbidden('No tienes permiso para aplicar descuentos.');
      discount = b.discount.type === 'percent'
        ? Math.round((subtotal * b.discount.value) / 100)
        : toCents(b.discount.value);
      if (discount > subtotal) throw badRequest('El descuento no puede ser mayor al subtotal.');
      const pct = subtotal ? (discount / subtotal) * 100 : 0;
      if (!req.user.isAdmin && pct > Number(settings.max_employee_discount) + 1e-9) {
        throw forbidden(`El descuento máximo permitido es ${Number(settings.max_employee_discount)}%. Solicita autorización a un administrador.`);
      }
    }
    const { tax, total } = computeTax(subtotal - discount, settings.tax_rate, settings.prices_include_tax);
    const { applied, receivedCents, changeCents } = settlePayments(b.payments, total);

    const folio = await nextFolio(client, 'V');
    const { rows } = await client.query(
      `INSERT INTO sales(folio, customer_id, user_id, subtotal, discount, tax, total, amount_received, change_given, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, folio, total, change_given, created_at`,
      [folio, b.customer_id, req.user.id, fromCents(subtotal), fromCents(discount), fromCents(tax),
        fromCents(total), fromCents(receivedCents), fromCents(changeCents), b.notes],
    );
    const s = rows[0];
    for (const l of lines) {
      const item = await client.query(
        `INSERT INTO sale_items(sale_id, product_id, product_name, sku, quantity, unit_price, unit_cost, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.id, l.product.id, l.product.name, l.product.sku, l.quantity, fromCents(l.priceCents), l.product.cost_price, fromCents(l.lineCents)],
      );
      if (l.serial_ids.length) {
        await takeSerials(client, l.product.id, l.serial_ids, 'sold');
        await client.query(
          'INSERT INTO sale_item_serials(sale_item_id, serial_id) SELECT $1, unnest($2::bigint[])',
          [item.rows[0].id, l.serial_ids],
        );
      }
      await moveStock(client, {
        productId: l.product.id, quantity: -l.quantity, type: 'sale', referenceType: 'sale',
        referenceId: s.id, unitCost: l.product.cost_price, reason: `Venta ${folio}`, userId: req.user.id,
      });
    }
    for (const p of applied) {
      await client.query(
        'INSERT INTO sale_payments(sale_id, method, amount, reference, card_last4) VALUES ($1,$2,$3,$4,$5)',
        [s.id, p.method, fromCents(p.cents), p.reference ?? null, p.card_last4 ?? null],
      );
    }
    await audit(client, req, {
      action: 'sale.create', entity: 'sale', entityId: s.id,
      summary: `Venta ${folio} por $${fromCents(total)}`,
    });
    return s;
  });
  res.status(201).json(sale);
}));

// ================================================================ consulta
router.get('/', requirePermission('sales.create'), validate({
  query: pagination.extend({
    search: z.string().max(60).optional(),
    status: z.enum(['completed', 'cancelled']).optional(),
    userId: id.optional(),
    customerId: id.optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
  }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (!can(req, 'sales.view_all')) w.add('s.user_id = ?', req.user.id);
  else if (q.userId) w.add('s.user_id = ?', q.userId);
  if (q.search) w.add(`(s.folio ILIKE ? OR (c.first_name || ' ' || c.last_name) ILIKE ?)`, likeEscape(q.search));
  if (q.status) w.add('s.status = ?', q.status);
  if (q.customerId) w.add('s.customer_id = ?', q.customerId);
  if (q.from) w.add('s.created_at >= ?::date', q.from);
  if (q.to) w.add("s.created_at < ?::date + interval '1 day'", q.to);
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT s.id, s.folio, s.status, s.total, s.discount, s.created_at,
            COALESCE(c.first_name || ' ' || c.last_name, 'Público general') AS customer,
            u.first_name || ' ' || u.last_name AS user_name,
            (SELECT string_agg(DISTINCT method, ',') FROM sale_payments sp WHERE sp.sale_id = s.id) AS methods,
            (SELECT sum(quantity) FROM sale_items si WHERE si.sale_id = s.id) AS units,
            count(*) OVER() AS total_count, sum(s.total) FILTER (WHERE s.status = 'completed') OVER() AS sum_total
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id
      WHERE ${w.sql}
      ORDER BY s.created_at DESC, s.id DESC LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.set('Cache-Control', 'private, no-store');
  res.json({ rows, total: rows[0]?.total_count ?? 0, sumTotal: rows[0]?.sum_total ?? '0' });
}));

async function loadSale(req, saleId) {
  const { rows } = await query(
    `SELECT s.*, COALESCE(c.first_name || ' ' || c.last_name, 'Público general') AS customer_name,
            c.phone AS customer_phone, c.email AS customer_email,
            u.first_name || ' ' || u.last_name AS user_name,
            cu.first_name || ' ' || cu.last_name AS cancelled_by_name
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id
       LEFT JOIN users cu ON cu.id = s.cancelled_by
      WHERE s.id = $1`,
    [saleId],
  );
  const sale = rows[0];
  if (!sale) throw notFound('Venta no encontrada.');
  if (!can(req, 'sales.view_all') && sale.user_id !== req.user.id) throw forbidden('Solo puedes consultar tus propias ventas.');
  const [items, payments] = await Promise.all([
    query(
      `SELECT si.id, si.product_id, si.product_name, si.sku, si.quantity, si.unit_price, si.line_total,
              ARRAY(SELECT ps.serial FROM sale_item_serials sis JOIN product_serials ps ON ps.id = sis.serial_id
                     WHERE sis.sale_item_id = si.id ORDER BY ps.serial) AS serials
         FROM sale_items si WHERE si.sale_id = $1 ORDER BY si.id`,
      [saleId],
    ),
    query('SELECT method, amount, reference, card_last4 FROM sale_payments WHERE sale_id = $1 ORDER BY id', [saleId]),
  ]);
  return { ...sale, items: items.rows, payments: payments.rows };
}

router.get('/:id', requirePermission('sales.create'), validate({ params: idParam }), ah(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await loadSale(req, req.params.id));
}));

router.get('/:id/ticket.pdf', requirePermission('sales.create'), validate({ params: idParam }), ah(async (req, res) => {
  const sale = await loadSale(req, req.params.id);
  const settings = (await query('SELECT * FROM settings WHERE id = 1')).rows[0];
  const doc = receipt(settings, {
    title: sale.status === 'cancelled' ? 'Venta CANCELADA' : 'Ticket de venta',
    folio: sale.folio,
    date: sale.created_at,
    blocks: [{ label: 'Cliente', value: sale.customer_name }, { label: 'Atendió', value: sale.user_name }],
    lines: sale.items.map((i) => ({
      name: i.product_name,
      detail: `${i.quantity} x $${i.unit_price} · ${i.sku}${i.serials.length ? ` · S/N: ${i.serials.join(', ')}` : ''}`,
      amount: i.line_total,
    })),
    totals: [
      { label: 'Subtotal', value: sale.subtotal },
      ...(Number(sale.discount) > 0 ? [{ label: 'Descuento', value: `-$${sale.discount}` }] : []),
      { label: settings.prices_include_tax ? `IVA incluido (${Number(settings.tax_rate) * 100}%)` : 'IVA', value: sale.tax },
      { label: 'TOTAL', value: sale.total, bold: true },
      ...sale.payments.map((p) => ({ label: `${METHOD_LABEL[p.method]}${p.card_last4 ? ` ****${p.card_last4}` : ''}`, value: p.amount })),
      { label: 'Recibido', value: sale.amount_received },
      { label: 'Cambio', value: sale.change_given },
    ],
    notes: [sale.status === 'cancelled' ? `Cancelada: ${sale.cancel_reason}` : null, settings.ticket_footer],
  });
  sendPdf(res, doc, `ticket-${sale.folio}.pdf`);
}));

// ================================================================ cancelación
router.post('/:id/cancel', requirePermission('sales.cancel'), validate({
  params: idParam, body: z.object({ reason: text(300, 5), confirm: z.literal(true, { error: 'Confirma la cancelación.' }) }),
}), ah(async (req, res) => {
  await withTransaction((client) => cancelSale(client, req, req.params.id, req.body.reason));
  res.json({ ok: true });
}));

/** Cancela una venta dentro de una transacción: repone existencias y series. */
async function cancelSale(client, req, saleId, reason) {
  const { rows } = await client.query('SELECT id, folio, status, total FROM sales WHERE id = $1 FOR UPDATE', [saleId]);
  const sale = rows[0];
  if (!sale) throw notFound('Venta no encontrada.');
  if (sale.status === 'cancelled') throw conflict('La venta ya estaba cancelada.');
  const items = await client.query('SELECT id, product_id, quantity, unit_cost FROM sale_items WHERE sale_id = $1 ORDER BY product_id', [sale.id]);
  await lockProducts(client, items.rows.map((i) => i.product_id));
  for (const it of items.rows) {
    await moveStock(client, {
      productId: it.product_id, quantity: it.quantity, type: 'sale_cancel', referenceType: 'sale',
      referenceId: sale.id, unitCost: it.unit_cost, reason: `Cancelación ${sale.folio}`, userId: req.user.id,
    });
    await client.query(
      `UPDATE product_serials SET status = 'in_stock', updated_at = now()
        WHERE id IN (SELECT serial_id FROM sale_item_serials WHERE sale_item_id = $1)`,
      [it.id],
    );
  }
  await client.query(
    `UPDATE sales SET status='cancelled', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`,
    [sale.id, req.user.id, reason],
  );
  await audit(client, req, {
    action: 'sale.cancel', entity: 'sale', entityId: sale.id,
    summary: `Canceló venta ${sale.folio} ($${sale.total})`, details: { reason },
  });
  return sale;
}

module.exports = { router, settlePayments, paymentSchema, METHOD_LABEL, cancelSale };
