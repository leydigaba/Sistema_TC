'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { pool, resetDb, login, createProduct, idem } = require('./helpers');

let admin;
let emp;
let emp2;
before(async () => {
  await resetDb();
  admin = await login('admin@test.local');
  emp = await login('empleado@test.local');
  emp2 = await login('empleada2@test.local');
});
after(() => pool.end());

// ================================================================ ventas
test('venta: calcula totales con precios del servidor, descuenta stock y da cambio', async () => {
  const p = await createProduct(admin, { sale_price: 580, initial_stock: 10 });
  const res = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 2, unit_price: 1 /* ignorado */ }],
    payments: [{ method: 'cash', amount: 1200 }],
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.match(res.body.folio, /^V-\d{6}$/);
  assert.equal(res.body.total, '1160.00');
  assert.equal(res.body.change_given, '40.00');
  const sale = await emp.get(`/api/sales/${res.body.id}`);
  assert.equal(sale.body.tax, '160.00', 'IVA 16% desglosado de 1160');
  assert.equal(sale.body.subtotal, '1160.00');
  const prod = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(prod.body.stock, 8);
  const ticket = await emp.get(`/api/sales/${res.body.id}/ticket.pdf`);
  assert.equal(ticket.status, 200);
  assert.equal(ticket.headers['content-type'], 'application/pdf');
});

test('venta: no permite vender más de lo disponible ni pagar de menos', async () => {
  const p = await createProduct(admin, { initial_stock: 1 });
  const over = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 2 }], payments: [{ method: 'cash', amount: 99999 }],
  });
  assert.equal(over.status, 409);
  const under = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'card', amount: 10, card_last4: '4242' }],
  });
  assert.equal(under.status, 400);
  const fullCard = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'card', amount: 580, card_last4: '1234567812345678' }],
  });
  assert.equal(fullCard.status, 400, 'no acepta número completo de tarjeta');
});

test('venta: la misma clave de idempotencia no duplica la venta', async () => {
  const p = await createProduct(admin, { initial_stock: 5 });
  const key = idem();
  const body = { items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'transfer', amount: 580, reference: 'SPEI-1' }] };
  const [a, b] = await Promise.all([
    emp.post('/api/sales').set('Idempotency-Key', key).send(body),
    emp.post('/api/sales').set('Idempotency-Key', key).send(body),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.ok(statuses[0] === 201 && [201, 409].includes(statuses[1]), `estados: ${statuses}`);
  const c = await emp.post('/api/sales').set('Idempotency-Key', key).send(body);
  assert.equal(c.status, 201);
  assert.equal(c.headers['idempotent-replay'], 'true');
  const prod = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(prod.body.stock, 4, 'solo se descontó una vez');
  const diff = await emp.post('/api/sales').set('Idempotency-Key', key).send({ ...body, notes: 'otra' });
  assert.equal(diff.status, 422);
});

test('venta: ventas concurrentes no sobrevenden', async () => {
  const p = await createProduct(admin, { initial_stock: 3 });
  const body = { items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 580 }] };
  const results = await Promise.all(Array.from({ length: 6 }, () => emp.post('/api/sales').set('Idempotency-Key', idem()).send(body)));
  assert.equal(results.filter((r) => r.status === 201).length, 3);
  const prod = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(prod.body.stock, 0);
});

test('venta: descuentos según permiso y límite del empleado', async () => {
  const p = await createProduct(admin, { initial_stock: 5, sale_price: 1000 });
  const base = { items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 1000 }] };
  const tooMuch = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({ ...base, discount: { type: 'percent', value: 25 } });
  assert.equal(tooMuch.status, 403);
  const ok = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({ ...base, discount: { type: 'percent', value: 10 } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.total, '900.00');
  const adminBig = await admin.post('/api/sales').set('Idempotency-Key', idem()).send({ ...base, discount: { type: 'amount', value: 300 } });
  assert.equal(adminBig.status, 201);
});

test('venta: con número de serie exige seleccionar series y las marca vendidas', async () => {
  const p = await createProduct(admin, { sku: 'LAP-01', track_serial: true, initial_stock: 2, serials: ['AAA1', 'AAA2'], sale_price: 9000 });
  const serials = (await emp.get(`/api/inventory/products/${p.id}/serials`)).body;
  const noSerial = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 9000 }],
  });
  assert.equal(noSerial.status, 400);
  const ok = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 1, serial_ids: [serials[0].id] }], payments: [{ method: 'cash', amount: 9000 }],
  });
  assert.equal(ok.status, 201);
  const left = (await emp.get(`/api/inventory/products/${p.id}/serials`)).body;
  assert.deepEqual(left.map((s) => s.serial), ['AAA2']);
});

test('venta: el empleado solo consulta sus ventas; solo el admin cancela y se repone stock', async () => {
  const p = await createProduct(admin, { initial_stock: 2 });
  const s = await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    items: [{ product_id: p.id, quantity: 2 }], payments: [{ method: 'cash', amount: 2000 }],
  });
  const other = await emp2.get(`/api/sales/${s.body.id}`);
  assert.equal(other.status, 403);
  const list2 = await emp2.get('/api/sales');
  assert.equal(list2.body.rows.length, 0);
  const empCancel = await emp.post(`/api/sales/${s.body.id}/cancel`).send({ reason: 'Error de captura', confirm: true });
  assert.equal(empCancel.status, 403);
  const noConfirm = await admin.post(`/api/sales/${s.body.id}/cancel`).send({ reason: 'Error de captura' });
  assert.equal(noConfirm.status, 400);
  const cancel = await admin.post(`/api/sales/${s.body.id}/cancel`).send({ reason: 'Error de captura', confirm: true });
  assert.equal(cancel.status, 200);
  const prod = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(prod.body.stock, 2);
  const audit = await admin.get('/api/audit?entity=sale');
  assert.ok(audit.body.rows.some((r) => r.action === 'sale.cancel'));
});

// ================================================================ reparaciones
let repair;
test('reparación: registro con cliente y equipo nuevos, anticipo y folio único', async () => {
  const res = await emp.post('/api/repairs').set('Idempotency-Key', idem()).send({
    customer: { first_name: 'Carlos', last_name: 'Pérez', phone: '33 1234 5678' },
    equipment: { equipment_type: 'laptop', brand: 'Lenovo', model: 'IdeaPad 3', serial_number: 'PF2ABC' },
    accessories: 'Cargador',
    reported_problem: 'No enciende',
    advance: { method: 'cash', amount: 200, amount_received: 500 },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.match(res.body.folio, /^R-\d{6}$/);
  assert.equal(res.body.payment.change_given, '300.00');
  repair = res.body;
  const d = await emp.get(`/api/repairs/${repair.id}`);
  assert.equal(d.body.status, 'received');
  assert.equal(d.body.paid, '200.00');
  assert.equal(d.body.history.length, 1);
});

test('reparación: conceptos, refacciones descuentan inventario y saldo se recalcula', async () => {
  const part = await createProduct(admin, { sku: 'PANT-156', name: 'Pantalla 15.6', product_type: 'spare_part', sale_price: 1500, initial_stock: 2 });
  const svc = await admin.post('/api/services').send({ name: 'Cambio de pantalla', default_price: 400 });
  const labor = await emp.post(`/api/repairs/${repair.id}/items`).send({ item_type: 'labor', service_id: svc.body.id });
  assert.equal(labor.status, 201);
  const pi = await emp.post(`/api/repairs/${repair.id}/items`).send({ item_type: 'part', product_id: part.id, quantity: 1 });
  assert.equal(pi.status, 201);
  let prod = await admin.get(`/api/inventory/products/${part.id}`);
  assert.equal(prod.body.stock, 1);
  const d = await emp.get(`/api/repairs/${repair.id}`);
  assert.equal(d.body.total, '1900.00');
  assert.equal(d.body.balance, '1700.00');
  assert.equal(d.body.breakdown.labor, '400.00');
  assert.equal(d.body.breakdown.parts, '1500.00');
  assert.equal(d.body.breakdown.advances, '200.00');
  // quitar refacción la regresa al inventario
  const rm = await emp.del(`/api/repairs/${repair.id}/items/${pi.body.id}`);
  assert.equal(rm.status, 200);
  prod = await admin.get(`/api/inventory/products/${part.id}`);
  assert.equal(prod.body.stock, 2);
  await emp.post(`/api/repairs/${repair.id}/items`).send({ item_type: 'part', product_id: part.id, quantity: 1 });
});

test('reparación: cobro por folio, no se entrega con saldo, pago no excede saldo', async () => {
  const byFolio = await emp.get(`/api/repairs/by-folio/${repair.folio.replace(/-0+/, '-')}`);
  assert.equal(byFolio.status, 200);
  assert.equal(byFolio.body.id, repair.id);
  await emp.post(`/api/repairs/${repair.id}/status`).send({ status: 'finished' });
  const deliver = await emp.post(`/api/repairs/${repair.id}/status`).send({ status: 'delivered' });
  assert.equal(deliver.status, 409);
  const over = await emp.post(`/api/repairs/${repair.id}/payments`).set('Idempotency-Key', idem()).send({ kind: 'payment', method: 'card', amount: 5000, card_last4: '9999' });
  assert.equal(over.status, 400);
  const pay = await emp.post(`/api/repairs/${repair.id}/payments`).set('Idempotency-Key', idem()).send({ kind: 'payment', method: 'card', amount: 1700, card_last4: '9999' });
  assert.equal(pay.status, 201);
  assert.equal(pay.body.balance, '0.00');
  const receipt = await emp.get(`/api/repairs/${repair.id}/payments/${pay.body.id}/receipt.pdf`);
  assert.equal(receipt.headers['content-type'], 'application/pdf');
  const ok = await emp.post(`/api/repairs/${repair.id}/status`).send({ status: 'delivered', note: 'Entregado al cliente' });
  assert.equal(ok.status, 200);
  const closed = await emp.post(`/api/repairs/${repair.id}/items`).send({ item_type: 'other', description: 'Extra', unit_price: 10 });
  assert.equal(closed.status, 409);
  const hist = await emp.get('/api/repair-payments');
  assert.equal(hist.body.rows.length, 2, 'historial independiente de cobros');
});

test('reparación: anulación de pagos solo por admin y cancelación devuelve refacciones', async () => {
  const part = await createProduct(admin, { sku: 'SSD-480', initial_stock: 1 });
  const r = await emp.post('/api/repairs').set('Idempotency-Key', idem()).send({
    customer: { first_name: 'Lucía' }, equipment: { equipment_type: 'desktop' }, reported_problem: 'Lento',
    advance: { method: 'transfer', amount: 100, reference: 'SPEI 77' },
  });
  await emp.post(`/api/repairs/${r.body.id}/items`).send({ item_type: 'part', product_id: part.id });
  const cancelWithPay = await emp.post(`/api/repairs/${r.body.id}/status`).send({ status: 'cancelled' });
  assert.equal(cancelWithPay.status, 409);
  const empVoid = await emp.post(`/api/repairs/${r.body.id}/payments/${r.body.payment.id}/void`).send({ reason: 'Cliente desistió', confirm: true });
  assert.equal(empVoid.status, 403);
  const v = await admin.post(`/api/repairs/${r.body.id}/payments/${r.body.payment.id}/void`).send({ reason: 'Cliente desistió', confirm: true });
  assert.equal(v.status, 200);
  const c = await emp.post(`/api/repairs/${r.body.id}/status`).send({ status: 'cancelled' });
  assert.equal(c.status, 200);
  const prod = await admin.get(`/api/inventory/products/${part.id}`);
  assert.equal(prod.body.stock, 1);
});

test('cliente: historial de compras, reparaciones, equipos y saldo pendiente', async () => {
  const c = await emp.post('/api/customers').send({ first_name: 'María', last_name: 'López', email: 'MARIA@correo.com' });
  assert.equal(c.status, 201);
  const p = await createProduct(admin, { initial_stock: 3 });
  await emp.post('/api/sales').set('Idempotency-Key', idem()).send({
    customer_id: c.body.id, items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'cash', amount: 580 }],
  });
  const r = await emp.post('/api/repairs').set('Idempotency-Key', idem()).send({
    customer_id: c.body.id, equipment: { equipment_type: 'laptop', brand: 'HP' }, reported_problem: 'Teclado',
  });
  await emp.post(`/api/repairs/${r.body.id}/items`).send({ item_type: 'other', description: 'Teclado', unit_price: 350 });
  const d = await emp.get(`/api/customers/${c.body.id}`);
  assert.equal(d.body.email, 'maria@correo.com');
  assert.equal(d.body.sales.length, 1);
  assert.equal(d.body.repairs.length, 1);
  assert.equal(d.body.equipment.length, 1);
  assert.equal(d.body.summary.pending_balance, '350.00');
});

// ================================================================ reportes y panel
test('reportes con datos reales y exportación a Excel y PDF', async () => {
  const sales = await admin.get('/api/reports/sales');
  assert.equal(sales.status, 200);
  const today = sales.body.rows[sales.body.rows.length - 1];
  assert.ok(Number(today.sales_count) >= 5);
  assert.ok(Number(today.repair_income) >= 1900);
  for (const key of ['top_products', 'stock', 'out_of_stock', 'movements', 'repairs', 'repair_income', 'services', 'sales_by_employee', 'purchases_by_supplier', 'frequent_customers']) {
    const r = await admin.get(`/api/reports/${key}`);
    assert.equal(r.status, 200, key);
  }
  const top = await admin.get('/api/reports/services');
  assert.equal(top.body.rows[0].service, 'Cambio de pantalla');
  const xlsx = await admin.get('/api/reports/sales?format=xlsx').buffer(true).parse((res, cb) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.body.subarray(0, 2).toString(), 'PK', 'archivo xlsx válido');
  const pdf = await admin.get('/api/reports/stock?format=pdf');
  assert.equal(pdf.headers['content-type'], 'application/pdf');
});

test('panel: el admin ve ingresos generales; el empleado solo los suyos', async () => {
  const a = await admin.get('/api/dashboard');
  const e = await emp2.get('/api/dashboard');
  assert.equal(a.body.scope, 'business');
  assert.equal(e.body.scope, 'own');
  assert.ok(Number(a.body.today.income) > 0);
  assert.equal(e.body.today.salesTotal, '0');
  assert.equal(e.body.pendingPayments.amount, null);
  assert.equal(a.body.chart.length, 14);
  const n = await admin.get('/api/notifications');
  assert.equal(n.status, 200);
  assert.ok(n.body.items.some((i) => i.type === 'low_stock' && /se agotó/.test(i.message)), 'aviso de agotado al administrador');
  assert.ok(n.body.unread > 0);
});
