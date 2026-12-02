'use strict';
/**
 * Recordatorios periódicos. Cada aviso lleva una clave diaria (dedupe_key),
 * así que ejecutar esto varias veces al día no repite notificaciones.
 */
const { query } = require('../db');
const { notify, admins, usersWithPermission } = require('./notify');

async function runReminders() {
  const run = query;
  const day = (await query(`SELECT to_char(current_date, 'YYYY-MM-DD') AS d`)).rows[0].d;
  const adminIds = await admins(run);
  let created = 0;

  // Reparaciones sin atención: recibidas hace más de 24 h, esperando autorización más de 48 h
  // o esperando refacciones más de 72 h.
  const pending = await query(
    `SELECT id, folio, status, technician_id FROM repairs
      WHERE (status IN ('received','pending_diagnosis') AND updated_at < now() - interval '24 hours')
         OR (status = 'awaiting_approval' AND updated_at < now() - interval '48 hours')
         OR (status = 'awaiting_parts' AND updated_at < now() - interval '72 hours')`,
  );
  for (const r of pending.rows) {
    created += await notify(null, {
      to: r.technician_id ? [r.technician_id] : adminIds,
      type: 'repair_pending',
      message: r.status === 'awaiting_approval'
        ? 'Hay una reparación esperando autorización del cliente desde hace más de 2 días.'
        : r.status === 'awaiting_parts'
          ? 'Hay una reparación esperando refacciones desde hace más de 3 días.'
          : 'Hay una reparación pendiente de atención.',
      refLabel: `Reparación ${r.folio}`, link: `/reparaciones/${r.id}`, dedupeKey: `repair_pending:${r.id}:${day}`,
    });
  }

  // Reparaciones atrasadas respecto a la fecha estimada de entrega
  const overdue = await query(
    `SELECT id, folio, technician_id, to_char(estimated_delivery, 'DD/MM/YYYY') AS eta FROM repairs
      WHERE estimated_delivery < current_date AND status NOT IN ('finished','ready','delivered','cancelled')`,
  );
  for (const r of overdue.rows) {
    created += await notify(null, {
      to: [r.technician_id, ...adminIds].filter(Boolean),
      type: 'repair_overdue',
      message: `Una reparación superó su fecha estimada de entrega (${r.eta}).`,
      refLabel: `Reparación ${r.folio}`, link: `/reparaciones/${r.id}`, dedupeKey: `repair_overdue:${r.id}:${day}`,
    });
  }

  // Resumen diario de productos pendientes de reacondicionamiento
  const refurb = (await query(`SELECT count(*) AS n FROM products WHERE active AND refurbish_status IN ('pending','in_progress')`)).rows[0].n;
  if (refurb > 0) {
    created += await notify(null, {
      to: await usersWithPermission(run, 'inventory.refurbish'),
      type: 'refurbish_pending',
      message: `Hay ${refurb} producto(s) pendientes de reacondicionamiento.`,
      link: '/inventario?reacondicionamiento=1', dedupeKey: `refurbish_daily:${day}`,
    });
  }
  return created;
}

module.exports = { runReminders };
