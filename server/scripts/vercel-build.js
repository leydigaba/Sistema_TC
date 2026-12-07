'use strict';
/**
 * Se ejecuta en cada despliegue de Vercel (script "build" de server/package.json).
 * Aplica las migraciones pendientes y, si ADMIN_EMAIL y ADMIN_PASSWORD están
 * definidas, crea el administrador inicial (no modifica uno que ya exista).
 * Ambos pasos son seguros de repetir.
 */
const { pool } = require('../src/db');
const { migrate } = require('./migrate');
const { seed } = require('./seed');

(async () => {
  try {
    await migrate();
    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      await seed({ demo: false });
    } else {
      console.info('[vercel-build] sin ADMIN_EMAIL/ADMIN_PASSWORD: no se crea administrador.');
    }
  } catch (err) {
    console.error('[vercel-build]', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
