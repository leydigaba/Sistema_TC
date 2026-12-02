'use strict';
/**
 * Utilidades de pruebas de integración. Usan una base de datos separada
 * (TEST_DATABASE_URL) que se reinicia por completo en cada archivo de prueba.
 */
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL
  || process.env.DATABASE_URL.replace(/\/([^/?]+)(\?|$)/, '/$1_test$2');
process.env.UPLOAD_DIR = path.join(os.tmpdir(), `tpc-test-uploads-${process.pid}`);

const request = require('supertest');
const { pool } = require('../src/db');
const { migrate } = require('../scripts/migrate');
const { hashPassword } = require('../src/lib/crypto');
const { createApp } = require('../src/app');

const app = createApp();
const PASSWORD = 'Contrasena-Segura-123';

async function resetDb() {
  if (!/_test\b/.test(process.env.DATABASE_URL)) throw new Error('Las pruebas solo corren sobre una BD *_test.');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate({ quiet: true });
  const hash = await hashPassword(PASSWORD);
  await pool.query(
    `INSERT INTO users(role_id, first_name, last_name, email, password_hash) VALUES
       ((SELECT id FROM roles WHERE code='admin'), 'Ana', 'Admin', 'admin@test.local', $1),
       ((SELECT id FROM roles WHERE code='employee'), 'Ernesto', 'Empleado', 'empleado@test.local', $1),
       ((SELECT id FROM roles WHERE code='employee'), 'Elena', 'Empleada', 'empleada2@test.local', $1)`,
    [hash],
  );
}

/** Inicia sesión y devuelve un cliente con cookie y token CSRF. */
async function login(email) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`Login falló (${res.status}): ${JSON.stringify(res.body)}`);
  const csrf = res.body.csrfToken;
  const wrap = (method) => (url) => agent[method](url).set('X-CSRF-Token', csrf);
  return {
    agent,
    csrf,
    get: (url) => agent.get(url),
    post: wrap('post'),
    patch: wrap('patch'),
    put: wrap('put'),
    del: wrap('delete'),
  };
}

const idem = () => crypto.randomUUID();

async function createProduct(admin, overrides = {}) {
  const res = await admin.post('/api/inventory/products').send({
    sku: `SKU-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    name: 'Memoria RAM 8GB DDR4',
    product_type: 'component',
    cost_price: 300,
    sale_price: 580,
    min_stock: 2,
    initial_stock: 10,
    ...overrides,
  });
  if (res.status !== 201) throw new Error(`createProduct ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

module.exports = { app, pool, request, resetDb, login, idem, createProduct, PASSWORD };
