'use strict';

/**
 * Genera el siguiente folio consecutivo de forma atómica dentro de la
 * transacción actual (el UPDATE bloquea la fila del contador).
 * Prefijos: V = venta, R = reparación, C = compra, P = pago de reparación.
 */
async function nextFolio(client, prefix) {
  const { rows } = await client.query(
    'UPDATE folio_counters SET last_value = last_value + 1 WHERE prefix = $1 RETURNING last_value',
    [prefix],
  );
  if (!rows[0]) throw new Error(`Prefijo de folio desconocido: ${prefix}`);
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

module.exports = { nextFolio };
