'use strict';
const express = require('express');
const { query, withTransaction } = require('../db');
const { ah, badRequest, notFound, conflict, forbidden } = require('../lib/errors');
const {
  validate, z, text, optText, money, positiveMoney, id, qty, idParam, pagination, dateStr,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { notify, admins } = require('../lib/notify');
const { nextFolio } = require('../lib/folio');
const { toCents, fromCents, computeTax } = require('../lib/money');
const { moveStock, takeSerials } = require('../lib/stock');
const { whereBuilder, likeEscape } = require('../lib/sql');
const { upload, storeImage, removeStoredFile } = require('../lib/files');
const { receipt, sendPdf } = require('../lib/pdf');
const { idempotent } = require('../middleware/idempotency');
const { requirePermission, can } = require('../middleware/auth');
const { customerBody, equipmentBody, insertCustomer, insertEquipment } = require('./customers');
const { METHOD_LABEL } = require('./sales');

const router = express.Router();

const STATUSES = ['received', 'pending_diagnosis', 'diagnosing', 'awaiting_approval', 'repairing',
  'awaiting_parts', 'finished', 'ready', 'delivered', 'cancelled'];
const STATUS_LABEL = {
  received: 'Recibida', pending_diagnosis: 'Pendiente de diagnóstico', diagnosing: 'En diagnóstico',
  awaiting_approval: 'Esperando autorización', repairing: 'En reparación', awaiting_parts: 'Esperando refacciones',
  finished: 'Terminada', ready: 'Lista para entregar', delivered: 'Entregada', cancelled: 'Cancelada',
};
const TERMINAL = new Set(['delivered', 'cancelled']);
const EQUIPMENT_LABEL = {
  laptop: 'Laptop', desktop: 'Computadora de escritorio', all_in_one: 'Todo en uno', tablet: 'Tablet',
  printer: 'Impresora', monitor: 'Monitor', other: 'Otro',
};

const paymentInput = z.object({
  kind: z.enum(['advance', 'payment']),
  method: z.enum(['cash', 'card', 'transfer']),
  amount: positiveMoney,
  amount_received: money.optional(),
  reference: optText(60),
  card_last4: z.union([z.string().regex(/^\d{4}$/, 'Solo los últimos 4 dígitos.'), z.null()]).optional().transform((v) => v ?? null),
});

/** Recalcula total y pagado a partir de conceptos y pagos válidos. */
async function recalc(client, repairId) {
  const { rows } = await client.query(
    `UPDATE repairs SET
        total = COALESCE((SELECT sum(line_total) FROM repair_items WHERE repair_id = $1), 0),
        paid  = COALESCE((SELECT sum(amount) FROM repair_payments WHERE repair_id = $1 AND status = 'valid'), 0),
        updated_at = now()
      WHERE id = $1 RETURNING total, paid`,
    [repairId],
  );
  return rows[0];
}

async function lockRepair(client, repairId) {
  const { rows } = await client.query('SELECT * FROM repairs WHERE id = $1 FOR UPDATE', [repairId]);
  if (!rows[0]) throw notFound('Reparación no encontrada.');
  return rows[0];
}

/** Registra un pago/anticipo dentro de una transacción con la reparación bloqueada. */
async function addPayment(client, req, repair, p) {
  if (TERMINAL.has(repair.status)) throw conflict(`La reparación está ${STATUS_LABEL[repair.status].toLowerCase()}; no admite pagos.`);
  const amount = toCents(p.amount);
  const balance = toCents(repair.total) - toCents(repair.paid);
  if (p.kind === 'payment') {
    if (balance <= 0) throw conflict('La reparación no tiene saldo pendiente.');
    if (amount > balance) throw badRequest(`El pago excede el saldo pendiente ($${fromCents(balance)}).`);
  }
  let received = amount;
  if (p.method === 'cash') {
    received = p.amount_received != null ? toCents(p.amount_received) : amount;
    if (received < amount) throw badRequest('El efectivo recibido es menor al monto a pagar.');
  }
  const folio = await nextFolio(client, 'P');
  const { rows } = await client.query(
    `INSERT INTO repair_payments(folio, repair_id, kind, method, amount, amount_received, change_given, reference, card_last4, user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, folio, amount, change_given`,
    [folio, repair.id, p.kind, p.method, fromCents(amount), fromCents(received), fromCents(received - amount),
      p.reference, p.method === 'card' ? p.card_last4 : null, req.user.id],
  );
  const totals = await recalc(client, repair.id);
  await audit(client, req, {
    action: p.kind === 'advance' ? 'repair.advance' : 'repair.payment', entity: 'repair', entityId: repair.id,
    summary: `${p.kind === 'advance' ? 'Anticipo' : 'Cobro'} ${folio} de $${fromCents(amount)} a ${repair.folio}`,
  });
  return { ...rows[0], ...totals, balance: fromCents(toCents(totals.total) - toCents(totals.paid)) };
}

// ================================================================ listado
router.get('/', requirePermission('repairs.view'), validate({
  query: pagination.extend({
    search: z.string().max(100).optional(),
    status: z.string().max(200).optional(), // lista separada por comas
    technicianId: id.optional(),
    customerId: id.optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
    active: z.enum(['0', '1']).optional(),
    withBalance: z.enum(['0', '1']).optional(),
  }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (q.status) {
    const list = q.status.split(',').filter((s) => STATUSES.includes(s));
    if (list.length) w.add('r.status = ANY(?::text[])', list);
  }
  if (q.active === '1') w.raw(`r.status NOT IN ('delivered','cancelled')`);
  if (q.withBalance === '1') w.raw(`r.status NOT IN ('delivered','cancelled') AND r.total > r.paid`);
  if (q.search) {
    w.add(`(r.folio ILIKE ? OR (c.first_name || ' ' || c.last_name) ILIKE ? OR e.serial_number ILIKE ? OR e.brand ILIKE ? OR e.model ILIKE ?)`, likeEscape(q.search));
  }
  if (q.technicianId) w.add('r.technician_id = ?', q.technicianId);
  if (q.customerId) w.add('r.customer_id = ?', q.customerId);
  if (q.from) w.add('r.created_at >= ?::date', q.from);
  if (q.to) w.add("r.created_at < ?::date + interval '1 day'", q.to);
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT r.id, r.folio, r.status, r.total, r.paid, (r.total - r.paid) AS balance, r.created_at, r.estimated_delivery,
            c.first_name || ' ' || c.last_name AS customer, c.phone AS customer_phone,
            e.equipment_type, e.brand, e.model, e.serial_number,
            t.first_name || ' ' || t.last_name AS technician,
            count(*) OVER() AS total_count
       FROM repairs r JOIN customers c ON c.id = r.customer_id JOIN equipment e ON e.id = r.equipment_id
       LEFT JOIN users t ON t.id = r.technician_id
      WHERE ${w.sql}
      ORDER BY r.created_at DESC, r.id DESC LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.set('Cache-Control', 'private, no-store');
  res.json({ rows, total: rows[0]?.total_count ?? 0 });
}));

// ================================================================ detalle
async function loadRepair(where, value) {
  const { rows } = await query(
    `SELECT r.*, (r.total - r.paid) AS balance,
            c.first_name AS customer_first_name, c.last_name AS customer_last_name, c.phone AS customer_phone,
            c.email AS customer_email, c.address AS customer_address,
            e.equipment_type, e.brand, e.model, e.serial_number, e.description AS equipment_description,
            t.first_name || ' ' || t.last_name AS technician,
            cu.first_name || ' ' || cu.last_name AS created_by_name,
            du.first_name || ' ' || du.last_name AS delivered_by_name
       FROM repairs r JOIN customers c ON c.id = r.customer_id JOIN equipment e ON e.id = r.equipment_id
       LEFT JOIN users t ON t.id = r.technician_id
       JOIN users cu ON cu.id = r.created_by
       LEFT JOIN users du ON du.id = r.delivered_by
      WHERE ${where}`,
    [value],
  );
  const r = rows[0];
  if (!r) throw notFound('Reparación no encontrada.');
  const [items, payments, history, photos, settings] = await Promise.all([
    query(
      `SELECT ri.id, ri.item_type, ri.service_id, ri.product_id, ri.description, ri.quantity, ri.unit_price, ri.line_total,
              ri.created_at, p.sku, ps.serial, u.first_name AS created_by_name
         FROM repair_items ri LEFT JOIN products p ON p.id = ri.product_id
         LEFT JOIN product_serials ps ON ps.id = ri.serial_id
         JOIN users u ON u.id = ri.created_by
        WHERE ri.repair_id = $1 ORDER BY ri.id`,
      [r.id],
    ),
    query(
      `SELECT rp.id, rp.folio, rp.kind, rp.method, rp.amount, rp.amount_received, rp.change_given, rp.reference,
              rp.card_last4, rp.status, rp.void_reason, rp.created_at, u.first_name || ' ' || u.last_name AS user_name
         FROM repair_payments rp JOIN users u ON u.id = rp.user_id WHERE rp.repair_id = $1 ORDER BY rp.id`,
      [r.id],
    ),
    query(
      `SELECT h.id, h.from_status, h.to_status, h.note, h.created_at, u.first_name || ' ' || u.last_name AS user_name
         FROM repair_status_history h JOIN users u ON u.id = h.user_id WHERE h.repair_id = $1 ORDER BY h.id`,
      [r.id],
    ),
    query('SELECT file_id, caption FROM repair_photos WHERE repair_id = $1', [r.id]),
    query('SELECT tax_rate, prices_include_tax FROM settings WHERE id = 1'),
  ]);
  const s = settings.rows[0];
  const labor = items.rows.filter((i) => i.item_type !== 'part').reduce((a, i) => a + toCents(i.line_total), 0);
  const parts = items.rows.filter((i) => i.item_type === 'part').reduce((a, i) => a + toCents(i.line_total), 0);
  const { tax } = computeTax(toCents(r.total), s.tax_rate, s.prices_include_tax);
  return {
    ...r,
    items: items.rows,
    payments: payments.rows,
    history: history.rows,
    photos: photos.rows,
    breakdown: {
      labor: fromCents(labor),
      parts: fromCents(parts),
      tax: fromCents(tax),
      advances: fromCents(payments.rows.filter((p) => p.kind === 'advance' && p.status === 'valid').reduce((a, p) => a + toCents(p.amount), 0)),
      pricesIncludeTax: s.prices_include_tax,
    },
  };
}

router.get('/by-folio/:folio', requirePermission('repairs.view'), validate({
  params: z.object({ folio: z.string().trim().toUpperCase().regex(/^R-\d{1,10}$/, 'Folio inválido (ej. R-000123).') }),
}), ah(async (req, res) => {
  // Admite "R-123" o "R-000123"
  const num = req.params.folio.split('-')[1].padStart(6, '0');
  res.set('Cache-Control', 'private, no-store');
  res.json(await loadRepair('r.folio = $1', `R-${num}`));
}));

router.get('/:id', requirePermission('repairs.view'), validate({ params: idParam }), ah(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await loadRepair('r.id = $1', req.params.id));
}));

// ================================================================ registro
router.post('/', requirePermission('repairs.create'), idempotent(), validate({
  body: z.object({
    customer_id: id.optional(),
    customer: customerBody.optional(),
    equipment_id: id.optional(),
    equipment: equipmentBody.optional(),
    technician_id: z.union([id, z.null()]).optional().transform((v) => v ?? null),
    accessories: optText(500),
    reported_problem: text(2000),
    observations: optText(2000),
    estimated_cost: z.union([money, z.null()]).optional().transform((v) => v ?? null),
    estimated_delivery: z.union([dateStr, z.null()]).optional().transform((v) => v ?? null),
    advance: paymentInput.omit({ kind: true }).optional(),
  }).refine((b) => b.customer_id || b.customer, { message: 'Selecciona o registra un cliente.', path: ['customer_id'] })
    .refine((b) => b.equipment_id || b.equipment, { message: 'Selecciona o registra el equipo.', path: ['equipment_id'] }),
}), ah(async (req, res) => {
  const b = req.body;
  if (b.customer && !b.customer_id && !can(req, 'customers.manage')) throw forbidden('No tienes permiso para registrar clientes.');
  if (b.advance && !can(req, 'repairs.charge')) throw forbidden('No tienes permiso para registrar anticipos.');

  const result = await withTransaction(async (client) => {
    let customerId = b.customer_id;
    if (!customerId) customerId = (await insertCustomer(client, req, b.customer)).id;
    else {
      const c = await client.query('SELECT id FROM customers WHERE id = $1 AND active', [customerId]);
      if (!c.rows[0]) throw badRequest('El cliente no existe.');
    }
    let equipmentId = b.equipment_id;
    if (equipmentId) {
      const e = await client.query('SELECT id FROM equipment WHERE id = $1 AND customer_id = $2', [equipmentId, customerId]);
      if (!e.rows[0]) throw badRequest('El equipo no pertenece al cliente seleccionado.');
    } else {
      equipmentId = (await insertEquipment(client, customerId, b.equipment)).id;
    }
    if (b.technician_id) {
      const t = await client.query('SELECT id FROM users WHERE id = $1 AND active', [b.technician_id]);
      if (!t.rows[0]) throw badRequest('El técnico no existe o está inactivo.');
    }
    const folio = await nextFolio(client, 'R');
    const { rows } = await client.query(
      `INSERT INTO repairs(folio, customer_id, equipment_id, technician_id, accessories, reported_problem,
         observations, estimated_cost, estimated_delivery, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [folio, customerId, equipmentId, b.technician_id, b.accessories, b.reported_problem,
        b.observations, b.estimated_cost, b.estimated_delivery, req.user.id],
    );
    const repair = rows[0];
    await client.query(
      `INSERT INTO repair_status_history(repair_id, from_status, to_status, note, user_id) VALUES ($1, NULL, 'received', 'Equipo recibido', $2)`,
      [repair.id, req.user.id],
    );
    await audit(client, req, { action: 'repair.create', entity: 'repair', entityId: repair.id, summary: `Recepción de reparación ${folio}` });
    if (b.technician_id) {
      await notify(client, {
        to: [b.technician_id], exclude: req.user.id, type: 'job_assigned',
        message: `Se te asignó un nuevo trabajo: ${b.reported_problem.slice(0, 120)}`,
        refLabel: `Reparación ${folio}`, link: `/reparaciones/${repair.id}`,
      });
    }
    let payment = null;
    if (b.advance) payment = await addPayment(client, req, repair, { ...b.advance, kind: 'advance' });
    return { id: repair.id, folio, payment };
  });
  res.status(201).json(result);
}));

// ================================================================ actualización
router.patch('/:id', requirePermission('repairs.update'), validate({
  params: idParam,
  body: z.object({
    technician_id: z.union([id, z.null()]).optional(),
    accessories: optText(500),
    reported_problem: text(2000).optional(),
    diagnosis: optText(4000),
    observations: optText(4000),
    estimated_cost: z.union([money, z.null()]).optional(),
    estimated_delivery: z.union([dateStr, z.null()]).optional(),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    if (TERMINAL.has(r.status)) throw conflict('La reparación ya está cerrada y no puede modificarse.');
    if (b.technician_id) {
      const t = await client.query('SELECT id FROM users WHERE id = $1 AND active', [b.technician_id]);
      if (!t.rows[0]) throw badRequest('El técnico no existe o está inactivo.');
    }
    const fields = ['technician_id', 'accessories', 'reported_problem', 'diagnosis', 'observations', 'estimated_cost', 'estimated_delivery']
      .filter((f) => req.bodyKeys.has(f) && b[f] !== undefined);
    if (!fields.length) return;
    const sets = fields.map((f, i) => `${f} = $${i + 2}`).join(', ');
    await client.query(`UPDATE repairs SET ${sets}, updated_at = now() WHERE id = $1`, [r.id, ...fields.map((f) => b[f])]);
    const changes = Object.fromEntries(fields.filter((f) => String(r[f] ?? '') !== String(b[f] ?? '')).map((f) => [f, b[f]]));
    await audit(client, req, { action: 'repair.update', entity: 'repair', entityId: r.id, summary: `Actualizó ${r.folio}`, details: changes });
    if ('technician_id' in changes) {
      const ref = { refLabel: `Reparación ${r.folio}`, link: `/reparaciones/${r.id}` };
      if (b.technician_id) {
        await notify(client, { to: [b.technician_id], exclude: req.user.id, type: 'job_assigned', message: `Se te asignó un trabajo: ${r.reported_problem.slice(0, 120)}`, ...ref });
      }
      if (r.technician_id) {
        const name = b.technician_id
          ? (await client.query(`SELECT first_name || ' ' || last_name AS n FROM users WHERE id = $1`, [b.technician_id])).rows[0]?.n
          : null;
        await notify(client, {
          to: [r.technician_id], exclude: req.user.id, type: 'responsible_changed',
          message: name ? `La reparación fue reasignada a ${name}.` : 'Ya no eres el responsable de esta reparación.', ...ref,
        });
      }
    }
  });
  res.json({ ok: true });
}));

router.post('/:id/status', requirePermission('repairs.update'), validate({
  params: idParam,
  body: z.object({ status: z.enum(STATUSES), note: optText(1000) }),
}), ah(async (req, res) => {
  const { status, note } = req.body;
  await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    if (r.status === status) throw badRequest('La reparación ya tiene ese estado.');
    if (TERMINAL.has(r.status)) throw conflict('La reparación ya está cerrada.');
    if (status === 'delivered') {
      if (!['finished', 'ready'].includes(r.status)) throw conflict('Solo se pueden entregar reparaciones terminadas o listas para entregar.');
      if (toCents(r.total) - toCents(r.paid) > 0) throw conflict(`No se puede entregar: hay un saldo pendiente de $${fromCents(toCents(r.total) - toCents(r.paid))}.`);
    }
    if (status === 'cancelled') {
      if (toCents(r.paid) > 0) throw conflict('Hay pagos registrados. Un administrador debe anularlos antes de cancelar.');
      // Las refacciones no utilizadas regresan al inventario.
      const parts = await client.query(`SELECT id, product_id, quantity, serial_id, unit_cost FROM repair_items WHERE repair_id = $1 AND item_type = 'part' ORDER BY product_id`, [r.id]);
      for (const p of parts.rows) {
        await moveStock(client, {
          productId: p.product_id, quantity: p.quantity, type: 'repair_part_return', referenceType: 'repair',
          referenceId: r.id, unitCost: p.unit_cost, reason: `Cancelación ${r.folio}`, userId: req.user.id,
        });
        if (p.serial_id) await client.query(`UPDATE product_serials SET status='in_stock', updated_at=now() WHERE id=$1`, [p.serial_id]);
      }
      await client.query('DELETE FROM repair_items WHERE repair_id = $1', [r.id]);
      await recalc(client, r.id);
    }
    await client.query(
      `UPDATE repairs SET status = $2, updated_at = now(),
         finished_at = CASE WHEN $2 IN ('finished','ready') AND finished_at IS NULL THEN now() ELSE finished_at END,
         delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END,
         delivered_by = CASE WHEN $2 = 'delivered' THEN $3::bigint ELSE delivered_by END
       WHERE id = $1`,
      [r.id, status, req.user.id],
    );
    await client.query(
      'INSERT INTO repair_status_history(repair_id, from_status, to_status, note, user_id) VALUES ($1,$2,$3,$4,$5)',
      [r.id, r.status, status, note, req.user.id],
    );
    await audit(client, req, {
      action: 'repair.status', entity: 'repair', entityId: r.id,
      summary: `${r.folio}: ${STATUS_LABEL[r.status]} → ${STATUS_LABEL[status]}`,
    });
    const ref = { refLabel: `Reparación ${r.folio}`, link: `/reparaciones/${r.id}` };
    if (status === 'finished' || status === 'ready') {
      await notify(client, {
        to: [r.created_by, ...(await admins(client.query.bind(client)))], exclude: req.user.id, type: 'job_finished',
        message: status === 'ready' ? 'Un trabajo está listo para entregar al cliente.' : 'Un trabajo fue terminado por el técnico.',
        dedupeKey: `job_finished:${r.id}:${status}`, ...ref,
      });
    }
    if (status === 'awaiting_approval') {
      await notify(client, {
        to: [r.created_by, ...(await admins(client.query.bind(client)))], exclude: req.user.id, type: 'approval_required',
        message: 'Una reparación necesita la autorización del cliente para continuar.', ...ref,
      });
    }
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- conceptos de cobro
router.post('/:id/items', requirePermission('repairs.update'), validate({
  params: idParam,
  body: z.object({
    item_type: z.enum(['labor', 'part', 'other']),
    service_id: id.optional(),
    product_id: id.optional(),
    serial_id: id.optional(),
    description: optText(200),
    quantity: qty.default(1),
    unit_price: money.optional(),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  const item = await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    if (TERMINAL.has(r.status)) throw conflict('La reparación ya está cerrada.');
    let description = b.description;
    let price = b.unit_price;
    let cost = 0;
    let serialId = null;
    if (b.item_type === 'labor') {
      if (b.service_id) {
        const s = await client.query('SELECT name, default_price FROM services WHERE id = $1 AND active', [b.service_id]);
        if (!s.rows[0]) throw badRequest('El servicio no existe.');
        description ||= s.rows[0].name;
        price ??= Number(s.rows[0].default_price);
      }
    }
    if (b.item_type === 'part') {
      if (!b.product_id) throw badRequest('Selecciona la refacción del inventario.');
      const p = await client.query('SELECT id, name, sku, sale_price, cost_price, track_serial, active FROM products WHERE id = $1 FOR UPDATE', [b.product_id]);
      const prod = p.rows[0];
      if (!prod?.active) throw badRequest('La refacción no existe o está inactiva.');
      if (prod.track_serial) {
        if (!b.serial_id || b.quantity !== 1) throw badRequest('Selecciona el número de serie (una unidad por concepto).');
        await takeSerials(client, prod.id, [b.serial_id], 'used');
        serialId = b.serial_id;
      }
      description ||= prod.name;
      price ??= Number(prod.sale_price);
      cost = prod.cost_price;
      await moveStock(client, {
        productId: prod.id, quantity: -b.quantity, type: 'repair_part', referenceType: 'repair',
        referenceId: r.id, unitCost: prod.cost_price, reason: `Refacción para ${r.folio}`, userId: req.user.id,
      });
    }
    if (!description) throw badRequest('Escribe la descripción del concepto.');
    if (price == null) throw badRequest('Indica el precio del concepto.');
    const line = toCents(price) * b.quantity;
    const { rows } = await client.query(
      `INSERT INTO repair_items(repair_id, item_type, service_id, product_id, serial_id, description, quantity, unit_price, unit_cost, line_total, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [r.id, b.item_type, b.item_type === 'labor' ? b.service_id ?? null : null, b.item_type === 'part' ? b.product_id : null,
        serialId, description, b.quantity, fromCents(toCents(price)), cost, fromCents(line), req.user.id],
    );
    await recalc(client, r.id);
    await audit(client, req, {
      action: 'repair.item_add', entity: 'repair', entityId: r.id,
      summary: `Agregó a ${r.folio}: ${description} x${b.quantity} ($${fromCents(line)})`,
    });
    return rows[0];
  });
  res.status(201).json(item);
}));

router.delete('/:id/items/:itemId', requirePermission('repairs.update'), validate({
  params: z.object({ id, itemId: id }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    if (TERMINAL.has(r.status)) throw conflict('La reparación ya está cerrada.');
    const { rows } = await client.query('DELETE FROM repair_items WHERE id = $1 AND repair_id = $2 RETURNING *', [req.params.itemId, r.id]);
    const it = rows[0];
    if (!it) throw notFound('Concepto no encontrado.');
    if (it.item_type === 'part') {
      await moveStock(client, {
        productId: it.product_id, quantity: it.quantity, type: 'repair_part_return', referenceType: 'repair',
        referenceId: r.id, unitCost: it.unit_cost, reason: `Refacción retirada de ${r.folio}`, userId: req.user.id,
      });
      if (it.serial_id) await client.query(`UPDATE product_serials SET status='in_stock', updated_at=now() WHERE id=$1`, [it.serial_id]);
    }
    await recalc(client, r.id);
    await audit(client, req, { action: 'repair.item_remove', entity: 'repair', entityId: r.id, summary: `Quitó de ${r.folio}: ${it.description}` });
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- pagos y anticipos
router.post('/:id/payments', requirePermission('repairs.charge'), idempotent(), validate({
  params: idParam, body: paymentInput,
}), ah(async (req, res) => {
  const result = await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    return addPayment(client, req, r, req.body);
  });
  res.status(201).json(result);
}));

router.post('/:id/payments/:paymentId/void', requirePermission('repairs.void_payment'), validate({
  params: z.object({ id, paymentId: id }),
  body: z.object({ reason: text(300, 5), confirm: z.literal(true, { error: 'Confirma la anulación.' }) }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    if (r.status === 'delivered') throw conflict('No se pueden anular pagos de una reparación entregada.');
    const { rows } = await client.query(
      `UPDATE repair_payments SET status='void', voided_by=$3, voided_at=now(), void_reason=$4
        WHERE id=$1 AND repair_id=$2 AND status='valid' RETURNING folio, amount`,
      [req.params.paymentId, r.id, req.user.id, req.body.reason],
    );
    if (!rows[0]) throw notFound('Pago no encontrado o ya anulado.');
    await recalc(client, r.id);
    await audit(client, req, {
      action: 'repair.payment_void', entity: 'repair', entityId: r.id,
      summary: `Anuló pago ${rows[0].folio} ($${rows[0].amount}) de ${r.folio}`, details: { reason: req.body.reason },
    });
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- fotografías
router.post('/:id/photos', requirePermission('repairs.update'), upload.array('photos', 6), validate({ params: idParam }), ah(async (req, res) => {
  if (!req.files?.length) throw badRequest('Selecciona al menos una fotografía.');
  const ids = await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    const count = await client.query('SELECT count(*)::int AS n FROM repair_photos WHERE repair_id = $1', [r.id]);
    if (count.rows[0].n + req.files.length > 20) throw badRequest('Máximo 20 fotografías por reparación.');
    const out = [];
    for (const f of req.files) {
      const stored = await storeImage(client, f, 'repair', req.user.id);
      await client.query('INSERT INTO repair_photos(repair_id, file_id) VALUES ($1,$2)', [r.id, stored.id]);
      out.push(stored.id);
    }
    await audit(client, req, { action: 'repair.photos', entity: 'repair', entityId: r.id, summary: `Agregó ${out.length} foto(s) a ${r.folio}` });
    return out;
  });
  res.status(201).json({ files: ids });
}));

router.delete('/:id/photos/:fileId', requirePermission('repairs.update'), validate({
  params: z.object({ id, fileId: z.string().uuid() }),
}), ah(async (req, res) => {
  const storage = await withTransaction(async (client) => {
    const r = await lockRepair(client, req.params.id);
    const del = await client.query('DELETE FROM repair_photos WHERE repair_id = $1 AND file_id = $2 RETURNING file_id', [r.id, req.params.fileId]);
    if (!del.rows[0]) throw notFound('Fotografía no encontrada.');
    const f = await client.query('DELETE FROM files WHERE id = $1 RETURNING storage_name', [req.params.fileId]);
    await audit(client, req, { action: 'repair.photo_delete', entity: 'repair', entityId: r.id, summary: `Eliminó una foto de ${r.folio}` });
    return f.rows[0]?.storage_name;
  });
  if (storage) await removeStoredFile(storage);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- comprobantes PDF
router.get('/:id/order.pdf', requirePermission('repairs.view'), validate({ params: idParam }), ah(async (req, res) => {
  const r = await loadRepair('r.id = $1', req.params.id);
  const settings = (await query('SELECT * FROM settings WHERE id = 1')).rows[0];
  const doc = receipt(settings, {
    title: 'Orden de servicio',
    folio: r.folio,
    date: r.created_at,
    blocks: [
      { label: 'Cliente', value: `${r.customer_first_name} ${r.customer_last_name}`.trim() },
      { label: 'Teléfono', value: r.customer_phone },
      { label: 'Equipo', value: [EQUIPMENT_LABEL[r.equipment_type], r.brand, r.model].filter(Boolean).join(' ') },
      { label: 'No. serie', value: r.serial_number },
      { label: 'Accesorios', value: r.accessories || 'Ninguno' },
      { label: 'Falla reportada', value: r.reported_problem },
      { label: 'Diagnóstico', value: r.diagnosis || 'Pendiente' },
      { label: 'Estado', value: STATUS_LABEL[r.status] },
      { label: 'Técnico', value: r.technician || 'Sin asignar' },
      { label: 'Entrega estimada', value: r.estimated_delivery || 'Por definir' },
    ],
    lines: r.items.map((i) => ({ name: i.description, detail: `${i.quantity} x $${i.unit_price}${i.serial ? ` · S/N ${i.serial}` : ''}`, amount: i.line_total })),
    totals: [
      ...(r.estimated_cost && !r.items.length ? [{ label: 'Costo estimado', value: r.estimated_cost }] : []),
      { label: 'Total', value: r.total, bold: true },
      { label: 'Pagado / anticipos', value: r.paid },
      { label: 'Saldo pendiente', value: Math.max(Number(r.balance), 0), bold: true },
    ],
    notes: [settings.repair_terms, 'Conserve este comprobante para recoger su equipo.'],
  });
  sendPdf(res, doc, `orden-${r.folio}.pdf`);
}));

router.get('/:id/payments/:paymentId/receipt.pdf', requirePermission('repairs.view'), validate({
  params: z.object({ id, paymentId: id }),
}), ah(async (req, res) => {
  const r = await loadRepair('r.id = $1', req.params.id);
  const p = r.payments.find((x) => x.id === req.params.paymentId);
  if (!p) throw notFound('Pago no encontrado.');
  const settings = (await query('SELECT * FROM settings WHERE id = 1')).rows[0];
  const doc = receipt(settings, {
    title: p.status === 'void' ? 'Pago ANULADO' : (p.kind === 'advance' ? 'Comprobante de anticipo' : 'Comprobante de pago'),
    folio: p.folio,
    date: p.created_at,
    blocks: [
      { label: 'Reparación', value: r.folio },
      { label: 'Cliente', value: `${r.customer_first_name} ${r.customer_last_name}`.trim() },
      { label: 'Equipo', value: [EQUIPMENT_LABEL[r.equipment_type], r.brand, r.model].filter(Boolean).join(' ') },
      { label: 'Atendió', value: p.user_name },
    ],
    lines: r.items.map((i) => ({ name: i.description, detail: `${i.quantity} x $${i.unit_price}`, amount: i.line_total })),
    totals: [
      { label: 'Mano de obra y servicios', value: r.breakdown.labor },
      { label: 'Refacciones', value: r.breakdown.parts },
      { label: 'Total reparación', value: r.total, bold: true },
      { label: `Este pago (${METHOD_LABEL[p.method]}${p.card_last4 ? ` ****${p.card_last4}` : ''})`, value: p.amount, bold: true },
      ...(p.method === 'cash' ? [{ label: 'Recibido', value: p.amount_received }, { label: 'Cambio', value: p.change_given }] : []),
      { label: 'Total pagado', value: r.paid },
      { label: 'Saldo pendiente', value: Math.max(Number(r.balance), 0), bold: true },
    ],
    notes: [p.status === 'void' ? `Anulado: ${p.void_reason}` : null, settings.ticket_footer],
  });
  sendPdf(res, doc, `pago-${p.folio}.pdf`);
}));

// ================================================================ historial de cobros
const payments = express.Router();
payments.get('/', requirePermission('repairs.charge'), validate({
  query: pagination.extend({
    search: z.string().max(60).optional(),
    kind: z.enum(['advance', 'payment']).optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
  }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (!can(req, 'sales.view_all')) w.add('rp.user_id = ?', req.user.id);
  if (q.kind) w.add('rp.kind = ?', q.kind);
  if (q.search) w.add(`(rp.folio ILIKE ? OR r.folio ILIKE ? OR (c.first_name || ' ' || c.last_name) ILIKE ?)`, likeEscape(q.search));
  if (q.from) w.add('rp.created_at >= ?::date', q.from);
  if (q.to) w.add("rp.created_at < ?::date + interval '1 day'", q.to);
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT rp.id, rp.folio, rp.kind, rp.method, rp.amount, rp.status, rp.created_at, r.id AS repair_id, r.folio AS repair_folio,
            c.first_name || ' ' || c.last_name AS customer, u.first_name || ' ' || u.last_name AS user_name,
            count(*) OVER() AS total_count, sum(rp.amount) FILTER (WHERE rp.status = 'valid') OVER() AS sum_total
       FROM repair_payments rp JOIN repairs r ON r.id = rp.repair_id JOIN customers c ON c.id = r.customer_id
       JOIN users u ON u.id = rp.user_id
      WHERE ${w.sql}
      ORDER BY rp.created_at DESC, rp.id DESC LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.json({ rows, total: rows[0]?.total_count ?? 0, sumTotal: rows[0]?.sum_total ?? '0' });
}));

module.exports = { router, payments, STATUS_LABEL };
