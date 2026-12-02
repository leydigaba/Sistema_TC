'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { pool, resetDb, login, createProduct } = require('./helpers');

let admin;
let emp;
before(async () => {
  await resetDb();
  admin = await login('admin@test.local');
  emp = await login('empleado@test.local');
});
after(() => pool.end());

test('el empleado no puede gestionar usuarios, configuración, auditoría ni reportes financieros', async () => {
  const checks = [
    ['get', '/api/users'],
    ['get', '/api/roles'],
    ['get', '/api/audit'],
    ['get', '/api/reports/sales'],
    ['get', '/api/reports/sales_by_employee'],
  ];
  for (const [m, url] of checks) {
    const res = await emp[m](url);
    assert.equal(res.status, 403, `${m} ${url} debería ser 403`);
  }
  const put = await emp.put('/api/settings').send({ business_name: 'Hack', tax_rate: 0, prices_include_tax: true, max_employee_discount: 100 });
  assert.equal(put.status, 403);
  const user = await emp.post('/api/users').send({ firstName: 'X', email: 'x@x.com', password: 'Contrasena-123456', role: 'admin' });
  assert.equal(user.status, 403);
});

test('el empleado no puede crear productos ni hacer ajustes, pero sí consultar inventario', async () => {
  const p = await createProduct(admin);
  const list = await emp.get('/api/inventory/products');
  assert.equal(list.status, 200);
  assert.ok(!('cost_price' in list.body.rows[0]), 'el costo se oculta al empleado');
  const create = await emp.post('/api/inventory/products').send({ sku: 'X-1', name: 'X', product_type: 'other', sale_price: 1 });
  assert.equal(create.status, 403);
  const adj = await emp.post('/api/inventory/movements').send({ product_id: p.id, type: 'adjustment', quantity: 1, reason: 'robo' });
  assert.equal(adj.status, 403);
});

test('el empleado puede consultar reportes de existencias', async () => {
  const res = await emp.get('/api/reports/stock');
  assert.equal(res.status, 200);
  assert.ok(!res.body.columns.some((c) => c.key === 'stock_value'), 'sin columnas de costo');
});

test('los permisos del rol empleado se pueden ampliar, pero nunca con permisos exclusivos', async () => {
  const roles = await admin.get('/api/roles');
  const role = roles.body.roles.find((r) => r.code === 'employee');
  const bad = await admin.put(`/api/roles/${role.id}/permissions`).send({ permissions: [...role.permissions, 'users.manage'] });
  assert.equal(bad.status, 400);
  const ok = await admin.put(`/api/roles/${role.id}/permissions`).send({ permissions: [...role.permissions, 'inventory.view_cost'] });
  assert.equal(ok.status, 200);
  const list = await emp.get('/api/inventory/products');
  assert.ok('cost_price' in list.body.rows[0], 'ahora sí ve el costo');
  const adminRole = roles.body.roles.find((r) => r.code === 'admin');
  const reduce = await admin.put(`/api/roles/${adminRole.id}/permissions`).send({ permissions: [] });
  assert.equal(reduce.status, 403);
});

test('el administrador gestiona usuarios; los nuevos deben cambiar su contraseña temporal', async () => {
  const res = await admin.post('/api/users').send({ firstName: 'Nuevo', lastName: 'Empleado', email: 'nuevo@test.local', password: 'Temporal-12345', role: 'employee' });
  assert.equal(res.status, 201);
  const s = await login('nuevo@test.local').catch(() => null);
  assert.equal(s, null, 'la contraseña es distinta a la de pruebas');
  const { request, app } = require('./helpers');
  const agent = request.agent(app);
  const l = await agent.post('/api/auth/login').send({ email: 'nuevo@test.local', password: 'Temporal-12345' });
  assert.equal(l.status, 200);
  const blocked = await agent.get('/api/dashboard');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');
  const deact = await admin.patch(`/api/users/${res.body.id}`).send({ active: false });
  assert.equal(deact.status, 200);
  const me = await agent.get('/api/auth/me');
  assert.equal(me.status, 401, 'al desactivar se cierran sus sesiones');
});

test('el administrador no puede desactivarse a sí mismo', async () => {
  const me = await admin.get('/api/auth/me');
  const res = await admin.patch(`/api/users/${me.body.user.id}`).send({ active: false });
  assert.equal(res.status, 400);
});
