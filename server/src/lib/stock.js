'use strict';
const { conflict, notFound } = require('./errors');
const { notify, usersWithPermission } = require('./notify');

/**
 * Bloquea (FOR UPDATE) los productos indicados en orden de id para evitar
 * interbloqueos entre transacciones concurrentes. Devuelve un Map id→producto.
 */
async function lockProducts(client, ids) {
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  const { rows } = await client.query(
    `SELECT id, sku, name, stock, sale_price, cost_price, track_serial, active, refurbish_status
       FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`,
    [unique],
  );
  const map = new Map(rows.map((r) => [r.id, r]));
  for (const id of unique) {
    if (!map.has(id)) throw notFound(`El producto #${id} no existe.`);
  }
  return map;
}

/**
 * Aplica un movimiento de inventario (positivo = entrada, negativo = salida)
 * y lo registra en la bitácora. Nunca permite existencias negativas.
 * Requiere que el producto ya esté bloqueado o lo bloquea aquí.
 */
async function moveStock(client, {
  productId, quantity, type, referenceType = null, referenceId = null, reason = null, unitCost = null, userId,
}) {
  const { rows } = await client.query(
    'SELECT id, sku, name, stock, min_stock FROM products WHERE id = $1 FOR UPDATE',
    [productId],
  );
  const product = rows[0];
  if (!product) throw notFound(`El producto #${productId} no existe.`);
  const before = product.stock;
  const after = before + quantity;
  if (after < 0) {
    throw conflict(`Existencias insuficientes de "${product.name}". Disponibles: ${before}, solicitadas: ${-quantity}.`);
  }
  await client.query('UPDATE products SET stock = $1, updated_at = now() WHERE id = $2', [after, productId]);
  await client.query(
    `INSERT INTO stock_movements(product_id, movement_type, quantity, stock_before, stock_after,
       unit_cost, reference_type, reference_id, reason, user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [productId, type, quantity, before, after, unitCost, referenceType, referenceId, reason, userId],
  );
  // Aviso cuando el producto cruza su stock mínimo (o se agota).
  if (quantity < 0 && after <= product.min_stock && (before > product.min_stock || (after === 0 && before > 0))) {
    const day = new Date().toISOString().slice(0, 10);
    await notify(client, {
      to: await usersWithPermission(client.query.bind(client), 'inventory.manage', 'purchases.manage'),
      type: 'low_stock',
      message: after === 0
        ? `"${product.name}" se agotó.`
        : `"${product.name}" llegó al límite de existencias (${after} de mínimo ${product.min_stock}).`,
      refLabel: `Producto ${product.sku}`,
      link: `/inventario/${product.id}`,
      dedupeKey: `low_stock:${product.id}:${after === 0 ? 'out' : 'low'}:${day}`,
    });
  }
  return { before, after };
}

/**
 * Valida y bloquea números de serie disponibles de un producto.
 */
async function takeSerials(client, productId, serialIds, newStatus) {
  if (!serialIds.length) return [];
  const { rows } = await client.query(
    `SELECT id, serial, status FROM product_serials
      WHERE product_id = $1 AND id = ANY($2::bigint[]) ORDER BY id FOR UPDATE`,
    [productId, serialIds],
  );
  if (rows.length !== new Set(serialIds).size || rows.some((r) => r.status !== 'in_stock')) {
    throw conflict('Uno o más números de serie seleccionados ya no están disponibles.');
  }
  await client.query(
    'UPDATE product_serials SET status = $1, updated_at = now() WHERE id = ANY($2::bigint[])',
    [newStatus, serialIds],
  );
  return rows;
}

/** Registra números de serie nuevos como disponibles. */
async function addSerials(client, productId, serials) {
  const clean = serials.map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (new Set(clean).size !== clean.length) throw conflict('Hay números de serie repetidos.');
  if (!clean.length) return;
  const existing = await client.query(
    `SELECT serial, status FROM product_serials WHERE product_id = $1 AND upper(serial) = ANY($2::text[])`,
    [productId, clean],
  );
  const inStock = existing.rows.filter((r) => r.status === 'in_stock');
  if (inStock.length) throw conflict(`El número de serie ${inStock[0].serial} ya está en existencia.`);
  for (const serial of clean) {
    // Una serie vendida/retirada que regresa (p. ej. devolución) se reactiva.
    await client.query(
      `INSERT INTO product_serials(product_id, serial) VALUES ($1, $2)
       ON CONFLICT (product_id, upper(serial)) DO UPDATE SET status = 'in_stock', updated_at = now()`,
      [productId, serial],
    );
  }
}

module.exports = { lockProducts, moveStock, takeSerials, addSerials };
