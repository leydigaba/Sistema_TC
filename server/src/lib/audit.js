'use strict';
const { query } = require('../db');

/**
 * Registra una acción en la bitácora de auditoría. Si se pasa `client`, el
 * registro forma parte de la misma transacción que la operación auditada.
 */
async function audit(clientOrNull, req, { action, entity, entityId, summary, details }) {
  const run = clientOrNull ? clientOrNull.query.bind(clientOrNull) : query;
  await run(
    `INSERT INTO audit_logs(user_id, action, entity, entity_id, summary, details, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      req?.user?.id ?? null,
      action,
      entity,
      entityId == null ? null : String(entityId),
      summary,
      details ? JSON.stringify(details) : null,
      req?.ip ?? null,
    ],
  );
}

module.exports = { audit };
