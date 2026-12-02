'use strict';
const { query } = require('../db');
const { sha256 } = require('../lib/crypto');
const { AppError, badRequest } = require('../lib/errors');

const KEY_RE = /^[A-Za-z0-9-]{16,64}$/;

/**
 * Garantiza que una operación con el mismo encabezado Idempotency-Key se
 * ejecute una sola vez (doble clic, reintentos de red o sincronización
 * offline). Las respuestas exitosas se guardan y se repiten tal cual.
 */
function idempotent({ required = true } = {}) {
  return async (req, res, next) => {
    const key = req.get('idempotency-key');
    if (!key) {
      return required ? next(badRequest('Falta el encabezado Idempotency-Key.')) : next();
    }
    if (!KEY_RE.test(key)) return next(badRequest('Idempotency-Key inválida.'));

    const methodPath = `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;
    const requestHash = sha256(JSON.stringify(req.body ?? {}));
    try {
      const inserted = await query(
        `INSERT INTO idempotency_keys(key, user_id, method_path, request_hash)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING key`,
        [key, req.user.id, methodPath, requestHash],
      );
      if (!inserted.rowCount) {
        const { rows } = await query(
          `SELECT method_path, request_hash, status_code, response_body, created_at
             FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
          [req.user.id, key],
        );
        const prev = rows[0];
        if (prev.method_path !== methodPath || prev.request_hash !== requestHash) {
          return next(new AppError(422, 'Esta clave de operación ya se usó con datos diferentes.', 'IDEMPOTENCY_MISMATCH'));
        }
        if (prev.status_code == null) {
          return next(new AppError(409, 'La operación ya se está procesando. Espera un momento.', 'IN_PROGRESS'));
        }
        res.set('Idempotent-Replay', 'true');
        return res.status(prev.status_code).json(prev.response_body);
      }
    } catch (err) {
      return next(err);
    }

    // Captura la respuesta para guardarla (solo si fue exitosa).
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      const status = res.statusCode;
      const persist = status < 300
        ? query('UPDATE idempotency_keys SET status_code=$1, response_body=$2 WHERE user_id=$3 AND key=$4',
          [status, JSON.stringify(body), req.user.id, key])
        : query('DELETE FROM idempotency_keys WHERE user_id=$1 AND key=$2', [req.user.id, key]);
      persist.catch((e) => console.error('[idempotency]', e.message)).finally(() => originalJson(body));
      return res;
    };
    return next();
  };
}

/** Limpieza periódica de claves antiguas. */
async function purgeOldKeys() {
  await query(`DELETE FROM idempotency_keys
                WHERE created_at < now() - interval '7 days'
                   OR (status_code IS NULL AND created_at < now() - interval '10 minutes')`);
}

module.exports = { idempotent, purgeOldKeys };
