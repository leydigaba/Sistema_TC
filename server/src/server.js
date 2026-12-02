'use strict';
const config = require('./config');
const { pool, query } = require('./db');
const { createApp } = require('./app');
const { purgeOldKeys } = require('./middleware/idempotency');
const { runReminders } = require('./lib/reminders');
const { dispatchPush } = require('./lib/notify');

const app = createApp();
const server = app.listen(config.port, () => {
  console.info(`[api] escuchando en http://localhost:${config.port} (${config.env})`);
});

// Mantenimiento periódico: sesiones vencidas, tokens y claves de idempotencia.
async function housekeeping() {
  try {
    await purgeOldKeys();
    await query(`DELETE FROM sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`);
    await query(`DELETE FROM password_resets WHERE expires_at < now() - interval '7 days'`);
    await query(`DELETE FROM notifications WHERE created_at < now() - interval '90 days'`);
  } catch (err) {
    console.error('[housekeeping]', err.message);
  }
}
const timer = setInterval(housekeeping, 60 * 60 * 1000);
housekeeping();

// Recordatorios (pendientes, atrasadas, reacondicionamiento) y reenvío de push no entregados.
async function notificationsTick() {
  try {
    await runReminders();
    await dispatchPush();
  } catch (err) {
    console.error('[notificaciones]', err.message);
  }
}
const notifTimer = setInterval(notificationsTick, 15 * 60 * 1000);
setTimeout(notificationsTick, 10000).unref();

function shutdown(signal) {
  console.info(`[api] ${signal} recibido, cerrando...`);
  clearInterval(timer);
  clearInterval(notifTimer);
  server.close(() => pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
