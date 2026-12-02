'use strict';
/**
 * Toda la aritmética monetaria se hace en centavos enteros para evitar
 * errores de redondeo de punto flotante.
 */

const toCents = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(String(value));
  if (!Number.isFinite(n)) throw new Error(`Monto inválido: ${value}`);
  return Math.round(n * 100);
};

const fromCents = (cents) => (cents / 100).toFixed(2);

/**
 * Calcula impuestos sobre un importe neto (ya con descuento).
 * - Si los precios incluyen impuesto, se desglosa.
 * - Si no, se agrega encima.
 */
function computeTax(netCents, taxRate, pricesIncludeTax) {
  const rate = Number(taxRate);
  if (pricesIncludeTax) {
    const base = Math.round(netCents / (1 + rate));
    return { tax: netCents - base, total: netCents };
  }
  const tax = Math.round(netCents * rate);
  return { tax, total: netCents + tax };
}

module.exports = { toCents, fromCents, computeTax };
