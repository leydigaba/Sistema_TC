'use strict';
const { Pool, types } = require('pg');
const config = require('./config');

// BIGINT (int8) como número JS: los ids nunca superan 2^53 en este sistema.
types.setTypeParser(20, (v) => Number(v));
// DATE como texto 'YYYY-MM-DD' (evita desfases de zona horaria)
types.setTypeParser(1082, (v) => v);

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  // Zona horaria del negocio: "hoy" y los cortes por día se calculan en hora local.
  options: `-c timezone=${config.timezone}`,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
});

pool.on('error', (err) => {
  console.error('[db] error inesperado en cliente inactivo:', err.message);
});

/** Ejecuta una consulta parametrizada. */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Ejecuta `fn(client)` dentro de una transacción. Si `fn` lanza un error se
 * hace ROLLBACK; si no, COMMIT. Devuelve lo que regrese `fn`.
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* conexión rota */ }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
