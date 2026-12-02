'use strict';
/**
 * Crea el administrador inicial a partir de ADMIN_EMAIL / ADMIN_PASSWORD.
 * Con --demo agrega catálogos básicos (categorías, marcas y servicios) para
 * empezar a trabajar; no crea ventas ni movimientos ficticios.
 */
const { pool, withTransaction } = require('../src/db');
const { hashPassword } = require('../src/lib/crypto');

async function seed({ demo = process.argv.includes('--demo') } = {}) {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email || password.length < 12 || !/\d/.test(password) || !/[A-Za-z]/.test(password)) {
    throw new Error('Configura ADMIN_EMAIL y ADMIN_PASSWORD (mínimo 12 caracteres con letras y números).');
  }
  await withTransaction(async (client) => {
    const exists = await client.query('SELECT id FROM users WHERE email = $1', [email]);
    if (!exists.rows[0]) {
      await client.query(
        `INSERT INTO users(role_id, first_name, last_name, email, password_hash)
         VALUES ((SELECT id FROM roles WHERE code = 'admin'), $1, $2, $3, $4)`,
        [process.env.ADMIN_FIRST_NAME || 'Administrador', process.env.ADMIN_LAST_NAME || '', email, await hashPassword(password)],
      );
      console.info(`[seed] administrador creado: ${email}`);
    } else {
      console.info('[seed] el administrador ya existe; no se modificó.');
    }
    if (demo) {
      for (const c of ['Laptops', 'Computadoras de escritorio', 'Componentes', 'Almacenamiento', 'Memoria RAM', 'Accesorios', 'Redes', 'Refacciones']) {
        await client.query('INSERT INTO categories(name) VALUES ($1) ON CONFLICT DO NOTHING', [c]);
      }
      for (const b of ['HP', 'Dell', 'Lenovo', 'Asus', 'Acer', 'Kingston', 'Logitech', 'Samsung', 'Genérica']) {
        await client.query('INSERT INTO brands(name) VALUES ($1) ON CONFLICT DO NOTHING', [b]);
      }
      const services = [
        ['Diagnóstico general', 250], ['Mantenimiento preventivo', 450], ['Formateo e instalación de sistema', 500],
        ['Cambio de pantalla', 400], ['Cambio de teclado', 300], ['Limpieza y cambio de pasta térmica', 350],
        ['Recuperación de información', 800], ['Reparación de placa', 1200], ['Eliminación de virus', 350],
      ];
      for (const [name, price] of services) {
        await client.query('INSERT INTO services(name, default_price) VALUES ($1,$2) ON CONFLICT DO NOTHING', [name, price]);
      }
      console.info('[seed] catálogos base creados');
    }
  });
}

module.exports = { seed };

if (require.main === module) {
  seed().then(() => pool.end()).catch((err) => {
    console.error(err.message);
    pool.end().finally(() => process.exit(1));
  });
}
