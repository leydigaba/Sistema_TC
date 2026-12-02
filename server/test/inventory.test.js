'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { pool, resetDb, login, createProduct, idem } = require('./helpers');

let admin;
before(async () => {
  await resetDb();
  admin = await login('admin@test.local');
});
after(() => pool.end());

test('registro y edición de productos con existencia inicial y bitácora', async () => {
  const p = await createProduct(admin, { sku: 'ram-8gb', initial_stock: 5 });
  assert.equal(p.sku, 'RAM-8GB', 'SKU normalizado a mayúsculas');
  const dup = await admin.post('/api/inventory/products').send({ sku: 'RAM-8GB', name: 'Otro', product_type: 'other', sale_price: 1 });
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /SKU/);

  const detail = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(detail.body.stock, 5);
  const edit = await admin.patch(`/api/inventory/products/${p.id}`).send({
    ...detail.body, sale_price: 620, description: 'Kingston', brand_id: null, category_id: null, supplier_id: null,
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  const after2 = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(after2.body.sale_price, '620.00');
  assert.equal(after2.body.stock, 5, 'editar no altera existencias');

  const mv = await admin.get(`/api/inventory/movements?productId=${p.id}`);
  assert.equal(mv.body.rows.length, 1);
  assert.equal(mv.body.rows[0].movement_type, 'initial');
});

test('entradas, salidas y ajustes actualizan existencias sin permitir negativos', async () => {
  const p = await createProduct(admin, { initial_stock: 3 });
  const inn = await admin.post('/api/inventory/movements').send({ product_id: p.id, type: 'manual_in', quantity: 4, reason: 'Donación' });
  assert.equal(inn.status, 201);
  assert.equal(inn.body.after, 7);
  const out = await admin.post('/api/inventory/movements').send({ product_id: p.id, type: 'manual_out', quantity: 10, reason: 'Merma' });
  assert.equal(out.status, 409, 'no permite existencias negativas');
  const adj = await admin.post('/api/inventory/movements').send({ product_id: p.id, type: 'adjustment', quantity: 6, reason: 'Conteo físico' });
  assert.equal(adj.status, 201);
  assert.equal(adj.body.after, 6);
  // La bitácora es inmutable a nivel BD
  await assert.rejects(pool.query('DELETE FROM stock_movements'), /inmutable/);
});

test('productos con número de serie requieren una serie por unidad', async () => {
  const bad = await admin.post('/api/inventory/products').send({
    sku: 'LAP-HP-01', name: 'Laptop HP 15', product_type: 'laptop', track_serial: true, sale_price: 9999, initial_stock: 2, serials: ['A1'],
  });
  assert.equal(bad.status, 400);
  const p = await createProduct(admin, { sku: 'LAP-HP-02', product_type: 'laptop', track_serial: true, initial_stock: 2, serials: ['sn-001', 'SN-002'] });
  const serials = await admin.get(`/api/inventory/products/${p.id}/serials`);
  assert.deepEqual(serials.body.map((s) => s.serial), ['SN-001', 'SN-002']);
});

test('compra a proveedor: al recibirla se suman existencias y se actualiza el costo', async () => {
  const sup = await admin.post('/api/suppliers').send({ business_name: 'Distribuidora Centro SA', rfc: 'DCE010101AB1', phone: '555-123-4567' });
  assert.equal(sup.status, 201, JSON.stringify(sup.body));
  const p = await createProduct(admin, { initial_stock: 1, cost_price: 100 });
  const pu = await admin.post('/api/purchases').set('Idempotency-Key', idem()).send({
    supplier_id: sup.body.id, invoice_ref: 'F-889', items: [{ product_id: p.id, quantity: 5, unit_cost: 120 }],
  });
  assert.equal(pu.status, 201);
  let prod = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(prod.body.stock, 1, 'pendiente: aún no suma');
  const rec = await admin.post(`/api/purchases/${pu.body.id}/receive`).send({});
  assert.equal(rec.status, 200);
  prod = await admin.get(`/api/inventory/products/${p.id}`);
  assert.equal(prod.body.stock, 6);
  assert.equal(prod.body.cost_price, '120.00');
  const again = await admin.post(`/api/purchases/${pu.body.id}/receive`).send({});
  assert.equal(again.status, 409, 'no se recibe dos veces');
  const supDetail = await admin.get(`/api/suppliers/${sup.body.id}`);
  assert.equal(supDetail.body.purchases.length, 1);
  assert.ok(supDetail.body.products.some((x) => x.id === p.id));
});

test('validación de datos y protección contra inyección SQL en búsquedas', async () => {
  const bad = await admin.post('/api/inventory/products').send({ sku: 'X Y', name: '', product_type: 'nave', sale_price: -5 });
  assert.equal(bad.status, 400);
  const inj = await admin.get(`/api/inventory/products?search=${encodeURIComponent("' OR 1=1; DROP TABLE products; --")}`);
  assert.equal(inj.status, 200);
  assert.equal(inj.body.rows.length, 0);
  const still = await admin.get('/api/inventory/products');
  assert.ok(still.body.rows.length > 0, 'la tabla sigue intacta');
});

test('las imágenes se validan por contenido, no por extensión', async () => {
  const p = await createProduct(admin);
  const fake = await admin.post(`/api/inventory/products/${p.id}/images`)
    .attach('images', Buffer.from('MZ\x90\x00 ejecutable disfrazado'), { filename: 'foto.jpg', contentType: 'image/jpeg' });
  assert.equal(fake.status, 400);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a80000000049454e44ae426082', 'hex');
  const ok = await admin.post(`/api/inventory/products/${p.id}/images`).attach('images', png, { filename: '../../evil.png', contentType: 'image/png' });
  assert.equal(ok.status, 201);
  const fileId = ok.body.files[0];
  const img = await admin.get(`/api/inventory/files/${fileId}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers['content-type'], 'image/png');
  assert.equal(img.headers['x-content-type-options'], 'nosniff');
});
