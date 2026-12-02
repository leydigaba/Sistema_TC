'use strict';
const config = require('../config');

// Traduce errores de restricciones de PostgreSQL a mensajes comprensibles.
const PG_MESSAGES = {
  '23505': 'Ya existe un registro con esos datos (valor duplicado).',
  '23503': 'El registro está relacionado con información inexistente o en uso.',
  '23514': 'Los datos no cumplen las reglas de validación.',
  '22P02': 'Formato de dato inválido.',
  '22001': 'Un texto excede la longitud permitida.',
  '40P01': 'La operación coincidió con otra al mismo tiempo. Inténtalo de nuevo.',
};

const DUPLICATE_FIELDS = {
  products_sku_uq: 'Ya existe un producto con ese SKU.',
  users_email_uq: 'Ya existe un usuario con ese correo.',
  categories_name_uq: 'Ya existe una categoría con ese nombre.',
  brands_name_uq: 'Ya existe una marca con ese nombre.',
  services_name_uq: 'Ya existe un servicio con ese nombre.',
  product_serials_uq: 'Ese número de serie ya está registrado para el producto.',
};

function notFoundHandler(req, res) {
  res.status(404).json({ error: 'Ruta no encontrada.' });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'La información enviada es demasiado grande.' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'El cuerpo de la petición no es JSON válido.' });
  }
  if (err.name === 'MulterError') {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo excede el tamaño máximo permitido.' : 'Archivo inválido.';
    return res.status(400).json({ error: msg });
  }
  if (err.expose && err.status) {
    return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
  }
  if (err.code && PG_MESSAGES[err.code]) {
    const status = err.code === '40P01' ? 409 : (err.code === '23505' ? 409 : 400);
    return res.status(status).json({ error: DUPLICATE_FIELDS[err.constraint] || PG_MESSAGES[err.code] });
  }
  // Error inesperado: se registra en el servidor y al usuario solo se le muestra un mensaje genérico.
  const ref = Math.random().toString(36).slice(2, 10).toUpperCase();
  console.error(`[error ${ref}] ${req.method} ${req.originalUrl}`, config.isProduction ? err.message : err);
  return res.status(500).json({ error: `Ocurrió un error inesperado. Referencia: ${ref}` });
}

module.exports = { errorHandler, notFoundHandler };
