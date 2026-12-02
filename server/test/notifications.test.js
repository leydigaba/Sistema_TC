'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  pool, resetDb, login, createProduct, idem,
} = require('./helpers');
const { runReminders } = require('../src/lib/reminders');
const { dispatchPush } = require('../src/lib/notify');

let admin;
let emp;
let emp2;
let ids;
before(async () => {
  await resetDb();
  admin = await login('admin@test.local');
  emp = await login('empleado@test.local');
  emp2 = await login('empleada2@test.local');
  const { rows } = await pool.query('SELECT id, email FROM users');
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]));
});
after(() => pool.end());

const inbox = async (s) => (await s.get('/api/notifications')).body;
const has = (box, type, re) => box.items.some((i) => i.type === type && (!re || re.test(i.message) || re.test(i.ref_label || '')));

test('asignar un trabajo notifica al técnico; reasignarlo avisa del cambio de responsable', async () => {
  const r = await admin.post('/api/repairs').set('Idempotency-Key', idem()).send({
    customer: { first_name: 'Ana' }, equipment: { equipment_type: 'laptop' }, reported_problem: 'Pantalla rota', technician_id: ids.empleado,
  });
  assert.equal(r.status, 201);
  let box = await inbox(emp);
  assert.ok(has(box, 'job_assigned', /Pantalla rota/));
  assert.equal(box.items[0].category, 'Trabajo asignado');
  assert.match(box.items[0].ref_label, /^Reparación R-\d{6}$/);

  await admin.patch(`/api/repairs/${r.body.id}`).send({ technician_id: ids.empleada2 });
  box = await inbox(emp);
  assert.ok(has(box, 'responsible_changed', /reasignada a Elena/));
  assert.ok(has(await inbox(emp2), 'job_assigned'));

  // Trabajo terminado → avisa a quien recibió el equipo (admin), no a quien lo terminó
  await emp2.post(`/api/repairs/${r.body.id}/status`).send({ status: 'finished' });
  assert.ok(has(await inbox(admin), 'job_finished'));
  assert.ok(!has(await inbox(emp2), 'job_finished'));
});

test('stock bajo: se avisa una sola vez al cruzar el mínimo', async () => {
  const p = await createProduct(admin, { initial_stock: 4, min_stock: 2, name: 'Mouse inalámbrico' });
  const sell = (q) => emp.post('/api/sales').set('Idempotency-Key', idem()).send({ items: [{ product_id: p.id, quantity: q }], payments: [{ method: 'cash', amount: 5000 }] });
  await sell(1); // 3: aún sobre el mínimo
  let box = await inbox(admin);
  assert.ok(!has(box, 'low_stock', /Mouse/));
  await sell(1); // 2: cruza el mínimo
  await sell(1); // 1: ya estaba bajo, no repite
  box = await inbox(admin);
  assert.equal(box.items.filter((i) => i.type === 'low_stock' && /Mouse/.test(i.message)).length, 1);
  // El empleado sin permisos de inventario/compras no recibe el aviso
  assert.ok(!has(await inbox(emp), 'low_stock', /Mouse/));
});

test('compras registradas notifican a quienes gestionan compras', async () => {
  const sup = await admin.post('/api/suppliers').send({ business_name: 'Mayorista Norte' });
  const roles = await admin.get('/api/roles');
  const role = roles.body.roles.find((r) => r.code === 'employee');
  await admin.put(`/api/roles/${role.id}/permissions`).send({ permissions: [...role.permissions, 'purchases.manage'] });
  const p = await createProduct(admin);
  const pu = await admin.post('/api/purchases').set('Idempotency-Key', idem()).send({ supplier_id: sup.body.id, items: [{ product_id: p.id, quantity: 2, unit_cost: 10 }] });
  assert.equal(pu.status, 201);
  assert.ok(has(await inbox(emp), 'purchase_registered'));
  const opts = await emp.get('/api/suppliers/options');
  assert.deepEqual(opts.body.map((s) => s.business_name), ['Mayorista Norte']);
  await admin.put(`/api/roles/${role.id}/permissions`).send({ permissions: role.permissions });
});

test('reacondicionamiento: aviso a técnicos y no se puede vender hasta terminar', async () => {
  const p = await createProduct(admin, { name: 'Laptop usada Lenovo T480', condition: 'used', refurbish_status: 'pending', initial_stock: 1 });
  assert.ok(has(await inbox(emp), 'refurbish_pending', /T480/));
  const blocked = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({ items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 1000 }] });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /reacondicionamiento/);
  const list = await emp.get('/api/inventory/products?refurbish=pending');
  assert.ok(list.body.rows.some((r) => r.id === p.id));
  assert.equal((await emp.post(`/api/inventory/products/${p.id}/refurbish`).send({ status: 'in_progress', notes: 'Cambio de batería' })).status, 200);
  assert.equal((await emp.post(`/api/inventory/products/${p.id}/refurbish`).send({ status: 'done' })).status, 200);
  const detail = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(detail.body.condition, 'refurbished');
  const ok = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({ items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 1000 }] });
  assert.equal(ok.status, 201);
});

test('autorizaciones: el empleado solicita cancelar una venta y el administrador la aprueba', async () => {
  const p = await createProduct(admin, { initial_stock: 5 });
  const sale = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({ items: [{ product_id: p.id, quantity: 2 }], payments: [{ method: 'cash', amount: 2000 }] });
  const reqA = await emp.post('/api/approvals').send({ kind: 'sale_cancel', sale_id: sale.body.id, reason: 'El cliente devolvió el producto' });
  assert.equal(reqA.status, 201);
  const dup = await emp.post('/api/approvals').send({ kind: 'sale_cancel', sale_id: sale.body.id, reason: 'Otra vez la misma' });
  assert.equal(dup.status, 409, 'una sola solicitud pendiente por venta');
  assert.ok(has(await inbox(admin), 'approval_required'));
  // Otro empleado no puede resolverla ni solicitar sobre ventas ajenas
  assert.equal((await emp2.post(`/api/approvals/${reqA.body.id}/approve`).send({})).status, 403);
  assert.equal((await emp2.post('/api/approvals').send({ kind: 'sale_cancel', sale_id: sale.body.id, reason: 'No es mía pero...' })).status, 403);

  const approve = await admin.post(`/api/approvals/${reqA.body.id}/approve`).send({ note: 'Revisado' });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const s = await admin.get(`/api/sales/${sale.body.id}`);
  assert.equal(s.body.status, 'cancelled');
  assert.equal((await admin.get(`/api/inventory/products/${p.id}`)).body.stock, 5, 'existencias repuestas');
  assert.ok(has(await inbox(emp), 'approval_resolved', /autorizó/));
  assert.equal((await admin.post(`/api/approvals/${reqA.body.id}/approve`).send({})).status, 409);
});

test('autorizaciones: ajuste de inventario aprobado aplica la diferencia; rechazo notifica', async () => {
  const p = await createProduct(admin, { initial_stock: 10 });
  const a = await emp.post('/api/approvals').send({ kind: 'inventory_adjustment', product_id: p.id, counted_quantity: 8, reason: 'Conteo físico semanal' });
  assert.equal(a.status, 201);
  // Mientras tanto se vende 1 unidad: la diferencia (-2) se aplica sobre la existencia actual
  await emp.post('/api/sales').set('Idempotency-Key', idem()).send({ items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 1000 }] });
  assert.equal((await admin.post(`/api/approvals/${a.body.id}/approve`).send({})).status, 200);
  assert.equal((await admin.get(`/api/inventory/products/${p.id}`)).body.stock, 7);

  const b = await emp.post('/api/approvals').send({ kind: 'inventory_adjustment', product_id: p.id, counted_quantity: 1, reason: 'Faltan piezas' });
  assert.equal((await admin.post(`/api/approvals/${b.body.id}/reject`).send({ note: 'Recontar' })).status, 200);
  assert.ok(has(await inbox(emp), 'approval_resolved', /rechazó/));
  const list = await emp.get('/api/approvals');
  assert.ok(list.body.rows.every((r) => r.requested_by === ids.empleado), 'el empleado solo ve sus solicitudes');
});

test('recordatorios de pendientes y atrasadas no se duplican en el mismo día', async () => {
  const r = await admin.post('/api/repairs').set('Idempotency-Key', idem()).send({
    customer: { first_name: 'Luis' }, equipment: { equipment_type: 'desktop' }, reported_problem: 'Lento', technician_id: ids.empleado,
    estimated_delivery: '2020-01-01',
  });
  await pool.query(`UPDATE repairs SET updated_at = now() - interval '2 days' WHERE id = $1`, [r.body.id]);
  await runReminders();
  await runReminders();
  const box = await inbox(emp);
  const ref = new RegExp(r.body.folio);
  assert.equal(box.items.filter((i) => i.type === 'repair_pending' && ref.test(i.ref_label)).length, 1);
  assert.equal(box.items.filter((i) => i.type === 'repair_overdue' && ref.test(i.ref_label)).length, 1);
  const n = box.items.find((i) => i.type === 'repair_pending');
  assert.equal(n.message, 'Hay una reparación pendiente de atención.');
  assert.equal(n.category, 'Trabajo pendiente');
});

test('bandeja: marcar como leído y solo ver avisos propios', async () => {
  const box = await inbox(emp);
  const id = box.items[0].id;
  assert.equal((await emp2.post(`/api/notifications/${id}/read`)).status, 200);
  assert.equal((await inbox(emp)).items[0].read_at, null, 'otro usuario no puede marcar avisos ajenos');
  await emp.post(`/api/notifications/${id}/read`);
  assert.ok((await inbox(emp)).items[0].read_at);
  await emp.post('/api/notifications/read-all');
  assert.equal((await inbox(emp)).unread, 0);
});

test('push: suscripción validada, preferencias, envío tolerante a fallos y baja', async () => {
  const cfg = await emp.get('/api/push/config');
  assert.equal(cfg.body.enabled, true);
  assert.ok(cfg.body.publicKey.length > 40);
  const insecure = await emp.post('/api/push/subscribe').send({ endpoint: 'http://push.example/x', keys: { p256dh: 'x'.repeat(30), auth: 'y'.repeat(12) } });
  assert.equal(insecure.status, 400);
  const ecdh = require('node:crypto').createECDH('prime256v1');
  ecdh.generateKeys();
  const sub = {
    endpoint: 'https://127.0.0.1:9/push/abc',
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: require('node:crypto').randomBytes(16).toString('base64url') },
  };
  assert.equal((await emp.post('/api/push/subscribe').send(sub)).status, 201);
  assert.equal((await emp.put('/api/push/preferences').send({ muted: ['low_stock'] })).status, 200);
  assert.ok((await emp.get('/api/push/config')).body.types.find((t) => t.type === 'low_stock').muted);
  assert.equal((await emp.post('/api/push/test')).status, 200);
  // El endpoint no responde: el aviso queda marcado como procesado y la suscripción acumula fallos
  await dispatchPush();
  const { rows } = await pool.query('SELECT failures FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]);
  assert.equal(rows[0].failures, 1, 'un solo fallo por corrida aunque haya varios avisos');
  const pending = await pool.query('SELECT count(*)::int AS n FROM notifications WHERE pushed_at IS NULL');
  assert.equal(pending.rows[0].n, 0);
  assert.equal((await emp.post('/api/push/unsubscribe').send({ endpoint: sub.endpoint })).status, 200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n, 0);
});

test('movimientos de inventario con la misma clave no se duplican (sincronización offline)', async () => {
  const p = await createProduct(admin, { initial_stock: 1 });
  const key = idem();
  const body = { product_id: p.id, type: 'manual_in', quantity: 3, reason: 'Entrada capturada sin conexión' };
  const a = await admin.post('/api/inventory/movements').set('Idempotency-Key', key).send(body);
  const b = await admin.post('/api/inventory/movements').set('Idempotency-Key', key).send(body);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(b.headers['idempotent-replay'], 'true');
  assert.equal((await admin.get(`/api/inventory/products/${p.id}`)).body.stock, 4);
});
