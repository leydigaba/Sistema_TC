'use strict';
const { z } = require('zod');
const { badRequest } = require('./errors');

// Elimina caracteres de control (excepto saltos de línea y tabulador).
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const clean = (s) => s.replace(CONTROL_CHARS, '').trim();

/** Texto obligatorio, limpio y con longitud máxima. */
const text = (max = 200, min = 1) => z.string().transform(clean).pipe(z.string().min(min, 'Campo obligatorio.').max(max, `Máximo ${max} caracteres.`));

/** Texto opcional: '' y null se convierten en null. */
const optText = (max = 500) => z.union([z.string(), z.null()]).optional()
  .transform((v) => (v == null ? null : clean(v) || null))
  .pipe(z.string().max(max, `Máximo ${max} caracteres.`).nullable());

const email = z.string().transform((s) => clean(s).toLowerCase()).pipe(z.string().email('Correo inválido.').max(160));
const optEmail = z.union([z.string(), z.null()]).optional()
  .transform((v) => (v == null ? null : clean(v).toLowerCase() || null))
  .pipe(z.string().email('Correo inválido.').max(160).nullable());

const phone = z.union([z.string(), z.null()]).optional()
  .transform((v) => (v == null ? null : clean(v) || null))
  .pipe(z.string().regex(/^[0-9+()\-\s]{7,20}$/, 'Teléfono inválido.').nullable());

/** Monto con máximo 2 decimales, >= 0. Acepta número o texto. */
const money = z.union([z.number(), z.string()])
  .transform((v) => (typeof v === 'string' ? v.trim() : v))
  .refine((v) => /^\d{1,9}(\.\d{1,2})?$/.test(String(v)), 'Monto inválido (máximo 2 decimales).')
  .transform((v) => Number(v));

const positiveMoney = money.refine((v) => v > 0, 'El monto debe ser mayor a cero.');

const id = z.coerce.number().int().positive();
const optId = z.union([id, z.null()]).optional().transform((v) => v ?? null);
const qty = z.coerce.number().int('Cantidad entera.').positive('La cantidad debe ser mayor a cero.').max(100000);

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD).');

const password = z.string()
  .min(12, 'La contraseña debe tener al menos 12 caracteres.')
  .max(128, 'La contraseña es demasiado larga.')
  .refine((p) => /[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(p) && /\d/.test(p), 'La contraseña debe incluir letras y números.');

const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const rfc = z.union([z.string(), z.null()]).optional()
  .transform((v) => (v == null ? null : clean(v).toUpperCase() || null))
  .pipe(z.string().regex(/^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/, 'RFC inválido.').nullable());

function formatZodError(err) {
  return err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
}

/**
 * Middleware de validación. Reemplaza req.body/query/params por los datos
 * validados y normalizados (los campos desconocidos se descartan).
 */
function validate(schemas) {
  return (req, _res, next) => {
    try {
      for (const key of ['params', 'query', 'body']) {
        if (!schemas[key]) continue;
        if (key === 'body') {
          // Claves enviadas realmente (para actualizaciones parciales).
          req.bodyKeys = new Set(Object.keys(req.body && typeof req.body === 'object' ? req.body : {}));
        }
        const result = schemas[key].safeParse(req[key] ?? {});
        if (!result.success) {
          const details = formatZodError(result.error);
          return next(badRequest(details[0]?.message || 'Datos inválidos.', details));
        }
        if (key === 'query') {
          Object.defineProperty(req, 'query', { value: result.data, writable: true, configurable: true });
        } else {
          req[key] = result.data;
        }
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const idParam = z.object({ id });

module.exports = {
  z, validate, text, optText, email, optEmail, phone, money, positiveMoney, id, optId, qty,
  dateStr, password, pagination, rfc, idParam, formatZodError,
};
