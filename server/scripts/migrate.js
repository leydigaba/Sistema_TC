'use strict';
/**
 * Aplica las migraciones SQL pendientes de db/migrations en orden.
 * Cada migración se ejecuta en su propia transacción y se registra en
 * schema_migrations con su suma de verificación.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pool } = require('../src/db');

async function migrate({ quiet = false } = {}) {
  const dir = path.join(__dirname, '..', 'db', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const { rows } = await client.query('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));
    for (const file of files) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      if (applied.has(file)) {
        if (applied.get(file) !== checksum) {
          throw new Error(`La migración ${file} cambió después de aplicarse. Crea una migración nueva en su lugar.`);
        }
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name, checksum) VALUES ($1,$2)', [file, checksum]);
        await client.query('COMMIT');
        if (!quiet) console.info(`[migrate] aplicada ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Error en ${file}: ${err.message}`);
      }
    }
    if (!quiet) console.info('[migrate] base de datos actualizada');
  } finally {
    client.release();
  }
}

module.exports = { migrate };

if (require.main === module) {
  migrate().then(() => pool.end()).catch((err) => {
    console.error(err.message);
    pool.end().finally(() => process.exit(1));
  });
}
