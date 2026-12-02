'use strict';
const express = require('express');
const fs = require('node:fs');
const { query, withTransaction } = require('../db');
const { ah, badRequest, notFound, conflict, forbidden } = require('../lib/errors');
const {
  validate, z, text, optText, money, id, optId, qty, idParam, pagination, dateStr,
} = require('../lib/validate');
const { audit } = require('../lib/audit');
const { notify, usersWithPermission } = require('../lib/notify');
const { idempotent } = require('../middleware/idempotency');
const { moveStock, addSerials, takeSerials } = require('../lib/stock');
const { whereBuilder, likeEscape } = require('../lib/sql');
const { upload, storeImage, removeStoredFile, filePath } = require('../lib/files');
const { requirePermission, requireAnyPermission, can } = require('../middleware/auth');

const router = express.Router();

const PRODUCT_TYPES = ['computer', 'laptop', 'component', 'accessory', 'spare_part', 'other'];
const sku = z.string().transform((s) => s.trim().toUpperCase()).pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,39}$/, 'SKU inválido: usa letras, números, guion o guion bajo (2 a 40).'));

/** Oculta el costo si el usuario no tiene permiso de verlo. */
function shapeProduct(req, p) {
  if (!p) return p;
  if (!can(req, 'inventory.view_cost')) {
    const { cost_price: _c, ...rest } = p;
    return rest;
  }
  return p;
}

// ================================================================ categorías y marcas
for (const [table, entity, label] of [['categories', 'category', 'categoría'], ['brands', 'brand', 'marca']]) {
  router.get(`/${table}`, requireAnyPermission('inventory.view', 'sales.create'), ah(async (req, res) => {
    const all = req.query.all === '1';
    const { rows } = await query(
      `SELECT t.*, (SELECT count(*) FROM products p WHERE p.${entity}_id = t.id AND p.active) AS product_count
         FROM ${table} t ${all ? '' : 'WHERE t.active'} ORDER BY t.name`,
    );
    res.json(rows);
  }));

  const body = z.object({ name: text(80), description: optText(300), active: z.boolean().default(true) });
  router.post(`/${table}`, requirePermission('inventory.manage'), validate({ body }), ah(async (req, res) => {
    const cols = entity === 'category' ? 'name, description, active' : 'name, active';
    const vals = entity === 'category' ? [req.body.name, req.body.description, req.body.active] : [req.body.name, req.body.active];
    const { rows } = await query(
      `INSERT INTO ${table}(${cols}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`,
      vals,
    );
    await audit(null, req, { action: `${entity}.create`, entity, entityId: rows[0].id, summary: `Alta de ${label} ${req.body.name}` });
    res.status(201).json(rows[0]);
  }));

  router.patch(`/${table}/:id`, requirePermission('inventory.manage'), validate({ params: idParam, body }), ah(async (req, res) => {
    const set = entity === 'category' ? 'name=$2, active=$3, description=$4' : 'name=$2, active=$3';
    const vals = [req.params.id, req.body.name, req.body.active];
    if (entity === 'category') vals.push(req.body.description);
    const { rowCount } = await query(`UPDATE ${table} SET ${set} WHERE id=$1`, vals);
    if (!rowCount) throw notFound();
    await audit(null, req, { action: `${entity}.update`, entity, entityId: req.params.id, summary: `Editó ${label} ${req.body.name}` });
    res.json({ ok: true });
  }));
}

// ================================================================ productos
const listQuery = pagination.extend({
  search: z.string().max(100).optional(),
  categoryId: id.optional(),
  brandId: id.optional(),
  supplierId: id.optional(),
  type: z.enum(PRODUCT_TYPES).optional(),
  stock: z.enum(['low', 'out', 'ok', 'available']).optional(),
  refurbish: z.enum(['pending']).optional(),
  includeInactive: z.enum(['0', '1']).optional(),
  sort: z.enum(['name', 'stock', 'price', 'recent']).default('name'),
});

router.get('/products', requireAnyPermission('inventory.view', 'sales.create', 'repairs.update'), validate({ query: listQuery }), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (q.includeInactive !== '1') w.raw('p.active');
  if (q.search) w.add('(p.name ILIKE ? OR p.sku ILIKE ? OR p.model ILIKE ?)', likeEscape(q.search));
  if (q.categoryId) w.add('p.category_id = ?', q.categoryId);
  if (q.brandId) w.add('p.brand_id = ?', q.brandId);
  if (q.supplierId) w.add('p.supplier_id = ?', q.supplierId);
  if (q.type) w.add('p.product_type = ?', q.type);
  if (q.stock === 'out') w.raw('p.stock = 0');
  if (q.stock === 'low') w.raw('p.stock > 0 AND p.stock <= p.min_stock');
  if (q.stock === 'ok') w.raw('p.stock > p.min_stock');
  if (q.stock === 'available') w.raw('p.stock > 0');
  if (q.refurbish === 'pending') w.raw(`p.refurbish_status IN ('pending','in_progress')`);
  const order = { name: 'p.name', stock: 'p.stock, p.name', price: 'p.sale_price DESC', recent: 'p.created_at DESC' }[q.sort];
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT p.id, p.sku, p.name, p.model, p.product_type, p.track_serial, p.cost_price, p.sale_price,
            p.stock, p.min_stock, p.location, p.active, p.condition, p.refurbish_status, c.name AS category, b.name AS brand,
            (SELECT file_id FROM product_images pi WHERE pi.product_id = p.id ORDER BY is_primary DESC, position LIMIT 1) AS image_id,
            count(*) OVER() AS total_count
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN brands b ON b.id = p.brand_id
      WHERE ${w.sql}
      ORDER BY ${order}
      LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.set('Cache-Control', 'private, no-store');
  res.json({ rows: rows.map((r) => shapeProduct(req, r)), total: rows[0]?.total_count ?? 0 });
}));

// Catálogo mínimo y no sensible para consulta sin conexión (lo guarda el service worker).
router.get('/catalog/offline', requireAnyPermission('inventory.view', 'sales.create'), ah(async (_req, res) => {
  const { rows } = await query(
    `SELECT p.id, p.sku, p.name, p.model, p.product_type, p.sale_price, p.stock, p.min_stock, p.track_serial,
            p.condition, p.refurbish_status, c.name AS category, b.name AS brand
       FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN brands b ON b.id = p.brand_id
      WHERE p.active ORDER BY p.name LIMIT 5000`,
  );
  res.set('Cache-Control', 'private, no-cache');
  res.json({ generatedAt: new Date().toISOString(), products: rows });
}));

router.get('/products/:id', requireAnyPermission('inventory.view', 'sales.create', 'repairs.update'), validate({ params: idParam }), ah(async (req, res) => {
  const { rows } = await query(
    `SELECT p.*, c.name AS category, b.name AS brand, s.business_name AS supplier,
            cu.first_name || ' ' || cu.last_name AS created_by_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN users cu ON cu.id = p.created_by
      WHERE p.id = $1`,
    [req.params.id],
  );
  if (!rows[0]) throw notFound('Producto no encontrado.');
  const [images, serials, stats] = await Promise.all([
    query('SELECT file_id, is_primary FROM product_images WHERE product_id = $1 ORDER BY is_primary DESC, position', [req.params.id]),
    rows[0].track_serial
      ? query(`SELECT id, serial, status FROM product_serials WHERE product_id = $1 ORDER BY status = 'in_stock' DESC, serial LIMIT 500`, [req.params.id])
      : { rows: [] },
    query(
      `SELECT
         COALESCE((SELECT sum(si.quantity) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                    WHERE si.product_id = $1 AND s.status = 'completed'), 0) AS units_sold,
         COALESCE((SELECT sum(ri.quantity) FROM repair_items ri WHERE ri.product_id = $1), 0) AS units_used_in_repairs,
         (SELECT max(created_at) FROM stock_movements WHERE product_id = $1) AS last_movement_at`,
      [req.params.id],
    ),
  ]);
  res.set('Cache-Control', 'private, no-store');
  res.json({
    ...shapeProduct(req, rows[0]),
    images: images.rows,
    serials: serials.rows,
    stats: stats.rows[0],
  });
}));

router.get('/products/:id/serials', requireAnyPermission('inventory.view', 'sales.create', 'repairs.update'), validate({ params: idParam }), ah(async (req, res) => {
  const { rows } = await query(
    `SELECT id, serial FROM product_serials WHERE product_id = $1 AND status = 'in_stock' ORDER BY serial`,
    [req.params.id],
  );
  res.json(rows);
}));

const productBody = z.object({
  sku,
  name: text(160),
  description: optText(2000),
  category_id: optId,
  brand_id: optId,
  model: optText(120),
  supplier_id: optId,
  product_type: z.enum(PRODUCT_TYPES),
  track_serial: z.boolean().default(false),
  cost_price: money.default(0),
  sale_price: money,
  min_stock: z.coerce.number().int().min(0).max(100000).default(0),
  location: optText(80),
  condition: z.enum(['new', 'used', 'refurbished']).default('new'),
  refurbish_status: z.enum(['not_required', 'pending', 'in_progress', 'done']).default('not_required'),
});

const REFURBISH_LABEL = { not_required: 'No requiere', pending: 'Pendiente', in_progress: 'En proceso', done: 'Terminado' };

async function notifyRefurbish(client, req, product) {
  await notify(client, {
    to: await usersWithPermission(client.query.bind(client), 'inventory.refurbish'), exclude: req.user.id,
    type: 'refurbish_pending', message: `"${product.name}" está pendiente de reacondicionamiento.`,
    refLabel: `Producto ${product.sku}`, link: `/inventario/${product.id}`,
  });
}

router.post('/products', requirePermission('inventory.manage'), validate({
  body: productBody.extend({
    initial_stock: z.coerce.number().int().min(0).max(100000).default(0),
    serials: z.array(z.string().max(80)).max(1000).default([]),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  if (b.track_serial && b.serials.length !== b.initial_stock) {
    throw badRequest('Captura un número de serie por cada unidad en existencia inicial.');
  }
  const product = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO products(sku, name, description, category_id, brand_id, model, supplier_id, product_type,
         track_serial, cost_price, sale_price, stock, min_stock, location, created_by, condition, refurbish_status, refurbish_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12,$13,$14,$15,$16, now()) RETURNING id, sku, name`,
      [b.sku, b.name, b.description, b.category_id, b.brand_id, b.model, b.supplier_id, b.product_type,
        b.track_serial, b.cost_price, b.sale_price, b.min_stock, b.location, req.user.id, b.condition, b.refurbish_status],
    );
    const p = rows[0];
    if (b.initial_stock > 0) {
      if (b.track_serial) await addSerials(client, p.id, b.serials);
      await moveStock(client, {
        productId: p.id, quantity: b.initial_stock, type: 'initial', referenceType: 'manual',
        reason: 'Existencia inicial', unitCost: b.cost_price, userId: req.user.id,
      });
    }
    await audit(client, req, { action: 'product.create', entity: 'product', entityId: p.id, summary: `Alta de producto ${p.sku} · ${p.name}` });
    if (b.refurbish_status === 'pending') await notifyRefurbish(client, req, p);
    return p;
  });
  res.status(201).json(product);
}));

router.patch('/products/:id', requirePermission('inventory.manage'), validate({
  params: idParam, body: productBody.extend({ active: z.boolean().default(true) }),
}), ah(async (req, res) => {
  const b = req.body;
  await withTransaction(async (client) => {
    const prev = await client.query('SELECT * FROM products WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!prev.rows[0]) throw notFound('Producto no encontrado.');
    const old = prev.rows[0];
    if (old.track_serial !== b.track_serial && old.stock > 0) {
      throw conflict('No se puede cambiar el control por número de serie mientras haya existencias.');
    }
    await client.query(
      `UPDATE products SET sku=$2, name=$3, description=$4, category_id=$5, brand_id=$6, model=$7, supplier_id=$8,
         product_type=$9, track_serial=$10, cost_price=$11, sale_price=$12, min_stock=$13, location=$14, active=$15,
         condition=$16, refurbish_status=$17,
         refurbish_updated_at = CASE WHEN refurbish_status <> $17 THEN now() ELSE refurbish_updated_at END, updated_at=now()
       WHERE id=$1`,
      [req.params.id, b.sku, b.name, b.description, b.category_id, b.brand_id, b.model, b.supplier_id,
        b.product_type, b.track_serial, b.cost_price, b.sale_price, b.min_stock, b.location, b.active, b.condition, b.refurbish_status],
    );
    if (b.refurbish_status === 'pending' && old.refurbish_status !== 'pending') {
      await notifyRefurbish(client, req, { id: old.id, sku: b.sku, name: b.name });
    }
    const changes = {};
    for (const k of Object.keys(b)) {
      if (String(old[k] ?? '') !== String(b[k] ?? '')) changes[k] = { from: old[k], to: b[k] };
    }
    await audit(client, req, {
      action: 'product.update', entity: 'product', entityId: req.params.id,
      summary: `Editó producto ${b.sku}`, details: changes,
    });
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- reacondicionamiento
router.post('/products/:id/refurbish', requireAnyPermission('inventory.refurbish', 'inventory.manage'), validate({
  params: idParam,
  body: z.object({ status: z.enum(['not_required', 'pending', 'in_progress', 'done']), notes: optText(1000) }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT id, sku, name, refurbish_status FROM products WHERE id = $1 FOR UPDATE', [req.params.id]);
    const p = rows[0];
    if (!p) throw notFound('Producto no encontrado.');
    if (p.refurbish_status === req.body.status && !req.body.notes) throw badRequest('El producto ya tiene ese estado.');
    await client.query(
      `UPDATE products SET refurbish_status = $2, refurbish_notes = COALESCE($3, refurbish_notes), refurbish_updated_at = now(),
              condition = CASE WHEN $2 = 'done' THEN 'refurbished' ELSE condition END, updated_at = now()
        WHERE id = $1`,
      [p.id, req.body.status, req.body.notes],
    );
    await audit(client, req, {
      action: 'product.refurbish', entity: 'product', entityId: p.id,
      summary: `Reacondicionamiento de ${p.sku}: ${REFURBISH_LABEL[p.refurbish_status]} → ${REFURBISH_LABEL[req.body.status]}`,
      details: { notes: req.body.notes },
    });
    if (req.body.status === 'pending' && p.refurbish_status !== 'pending') await notifyRefurbish(client, req, p);
  });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- imágenes
router.post('/products/:id/images', requirePermission('inventory.manage'), upload.array('images', 6), validate({ params: idParam }), ah(async (req, res) => {
  if (!req.files?.length) throw badRequest('Selecciona al menos una imagen.');
  const created = await withTransaction(async (client) => {
    const p = await client.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!p.rows[0]) throw notFound('Producto no encontrado.');
    const count = await client.query('SELECT count(*)::int AS n FROM product_images WHERE product_id = $1', [req.params.id]);
    if (count.rows[0].n + req.files.length > 8) throw badRequest('Máximo 8 imágenes por producto.');
    const out = [];
    for (const [i, file] of req.files.entries()) {
      const stored = await storeImage(client, file, 'product', req.user.id);
      await client.query(
        'INSERT INTO product_images(product_id, file_id, is_primary, position) VALUES ($1,$2,$3,$4)',
        [req.params.id, stored.id, count.rows[0].n === 0 && i === 0, count.rows[0].n + i],
      );
      out.push(stored.id);
    }
    await audit(client, req, { action: 'product.images', entity: 'product', entityId: req.params.id, summary: `Agregó ${out.length} imagen(es)` });
    return out;
  });
  res.status(201).json({ files: created });
}));

router.post('/products/:id/images/:fileId/primary', requirePermission('inventory.manage'), validate({
  params: z.object({ id, fileId: z.string().uuid() }),
}), ah(async (req, res) => {
  await withTransaction(async (client) => {
    await client.query('UPDATE product_images SET is_primary = (file_id = $2) WHERE product_id = $1', [req.params.id, req.params.fileId]);
  });
  res.json({ ok: true });
}));

router.delete('/products/:id/images/:fileId', requirePermission('inventory.manage'), validate({
  params: z.object({ id, fileId: z.string().uuid() }),
}), ah(async (req, res) => {
  const storage = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `DELETE FROM product_images WHERE product_id = $1 AND file_id = $2 RETURNING file_id`,
      [req.params.id, req.params.fileId],
    );
    if (!rows[0]) throw notFound('Imagen no encontrada.');
    const f = await client.query('DELETE FROM files WHERE id = $1 RETURNING storage_name', [req.params.fileId]);
    await audit(client, req, { action: 'product.image_delete', entity: 'product', entityId: req.params.id, summary: 'Eliminó una imagen' });
    return f.rows[0]?.storage_name;
  });
  if (storage) await removeStoredFile(storage);
  res.json({ ok: true });
}));

// ================================================================ movimientos
router.get('/movements', requirePermission('inventory.view'), validate({
  query: pagination.extend({
    productId: id.optional(),
    type: z.string().max(30).optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
  }),
}), ah(async (req, res) => {
  const q = req.query;
  const w = whereBuilder();
  if (q.productId) w.add('m.product_id = ?', q.productId);
  if (q.type) w.add('m.movement_type = ?', q.type);
  if (q.from) w.add('m.created_at >= ?::date', q.from);
  if (q.to) w.add("m.created_at < ?::date + interval '1 day'", q.to);
  const lim = w.param(q.pageSize);
  const off = w.param((q.page - 1) * q.pageSize);
  const { rows } = await query(
    `SELECT m.id, m.product_id, p.sku, p.name AS product_name, m.movement_type, m.quantity, m.stock_before,
            m.stock_after, m.reference_type, m.reference_id, m.reason, m.created_at,
            u.first_name || ' ' || u.last_name AS user_name,
            CASE m.reference_type
              WHEN 'sale' THEN (SELECT folio FROM sales WHERE id = m.reference_id)
              WHEN 'purchase' THEN (SELECT folio FROM purchases WHERE id = m.reference_id)
              WHEN 'repair' THEN (SELECT folio FROM repairs WHERE id = m.reference_id)
            END AS reference_folio,
            count(*) OVER() AS total_count
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       JOIN users u ON u.id = m.user_id
      WHERE ${w.sql}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ${lim} OFFSET ${off}`,
    w.params,
  );
  res.json({ rows, total: rows[0]?.total_count ?? 0 });
}));

/**
 * Entradas/salidas manuales y ajustes por conteo físico.
 * - manual_in / manual_out: requieren inventory.move.
 * - adjustment: fija la existencia contada; requiere inventory.adjust (solo admin).
 */
router.post('/movements', requireAnyPermission('inventory.move', 'inventory.adjust'), idempotent({ required: false }), validate({
  body: z.object({
    product_id: id,
    type: z.enum(['manual_in', 'manual_out', 'adjustment']),
    quantity: z.coerce.number().int().min(0).max(100000),
    reason: text(300, 3),
    serials: z.array(z.string().max(80)).max(1000).default([]),
    serial_ids: z.array(id).max(1000).default([]),
  }),
}), ah(async (req, res) => {
  const b = req.body;
  if (b.type === 'adjustment' && !can(req, 'inventory.adjust')) throw forbidden('Los ajustes requieren autorización del administrador.');
  if (b.type !== 'adjustment' && !can(req, 'inventory.move')) throw forbidden();
  if (b.type !== 'adjustment' && b.quantity < 1) throw badRequest('La cantidad debe ser mayor a cero.');

  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT id, sku, name, stock, track_serial, cost_price FROM products WHERE id = $1 FOR UPDATE', [b.product_id]);
    const p = rows[0];
    if (!p) throw notFound('Producto no encontrado.');
    let delta;
    if (b.type === 'adjustment') {
      if (p.track_serial) throw badRequest('Para productos con número de serie usa entradas o salidas indicando las series.');
      delta = b.quantity - p.stock;
      if (delta === 0) throw badRequest('La existencia contada es igual a la registrada; no hay nada que ajustar.');
    } else {
      delta = b.type === 'manual_in' ? b.quantity : -b.quantity;
      if (p.track_serial) {
        if (b.type === 'manual_in') {
          if (b.serials.length !== b.quantity) throw badRequest('Captura un número de serie por unidad.');
          await addSerials(client, p.id, b.serials);
        } else {
          if (b.serial_ids.length !== b.quantity) throw badRequest('Selecciona las series que salen.');
          await takeSerials(client, p.id, b.serial_ids, 'removed');
        }
      }
    }
    const mv = await moveStock(client, {
      productId: p.id, quantity: delta, type: b.type, referenceType: 'manual', reason: b.reason,
      unitCost: p.cost_price, userId: req.user.id,
    });
    const labels = { manual_in: 'Entrada manual', manual_out: 'Salida manual', adjustment: 'Ajuste de inventario' };
    await audit(client, req, {
      action: `inventory.${b.type}`, entity: 'product', entityId: p.id,
      summary: `${labels[b.type]} de ${p.sku}: ${delta > 0 ? '+' : ''}${delta} (${mv.before} → ${mv.after})`,
      details: { reason: b.reason },
    });
    return mv;
  });
  res.status(201).json(result);
}));

// ================================================================ archivos privados
router.get('/files/:fileId', validate({ params: z.object({ fileId: z.string().uuid() }) }), ah(async (req, res) => {
  const { rows } = await query('SELECT storage_name, mime_type, scope FROM files WHERE id = $1', [req.params.fileId]);
  const f = rows[0];
  if (!f) throw notFound('Archivo no encontrado.');
  const needed = f.scope === 'repair' ? ['repairs.view'] : ['inventory.view', 'sales.create', 'repairs.update'];
  if (!needed.some((p) => can(req, p))) throw forbidden();
  const full = filePath(f.storage_name);
  if (!fs.existsSync(full)) throw notFound('Archivo no encontrado.');
  res.set({
    'Content-Type': f.mime_type,
    'Cache-Control': 'private, max-age=86400',
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; sandbox",
  });
  fs.createReadStream(full).pipe(res);
}));

module.exports = { router };
