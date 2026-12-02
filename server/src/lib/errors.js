'use strict';

/** Error controlado cuyo mensaje sí puede mostrarse al usuario. */
class AppError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = true;
  }
}

const badRequest = (msg, details) => new AppError(400, msg, 'BAD_REQUEST', details);
const unauthorized = (msg = 'Inicia sesión para continuar.') => new AppError(401, msg, 'UNAUTHORIZED');
const forbidden = (msg = 'No tienes permiso para realizar esta operación.') => new AppError(403, msg, 'FORBIDDEN');
const notFound = (msg = 'Registro no encontrado.') => new AppError(404, msg, 'NOT_FOUND');
const conflict = (msg, details) => new AppError(409, msg, 'CONFLICT', details);

/** Envuelve un handler async para que los errores lleguen al middleware de errores. */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict, ah };
