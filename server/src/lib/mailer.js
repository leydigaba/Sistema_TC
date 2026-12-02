'use strict';
const nodemailer = require('nodemailer');
const config = require('../config');

let transport;
function getTransport() {
  if (!config.smtp.host) return null;
  transport ||= nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    requireTLS: config.smtp.port !== 465,
  });
  return transport;
}

/**
 * Envía un correo. Si no hay SMTP configurado, en desarrollo se imprime en la
 * consola del servidor; en producción se registra un aviso sin el contenido.
 */
async function sendMail({ to, subject, text }) {
  const t = getTransport();
  if (!t) {
    if (config.isProduction) {
      console.warn('[mail] SMTP no configurado: no se pudo enviar un correo.');
    } else if (!config.isTest) {
      console.info(`[mail:dev] Para: ${to}\nAsunto: ${subject}\n${text}\n`);
    }
    return false;
  }
  await t.sendMail({ from: config.smtp.from, to, subject, text });
  return true;
}

module.exports = { sendMail };
