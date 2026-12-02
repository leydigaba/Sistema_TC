'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { authenticator } = require('otplib');
const {
  app, pool, request, resetDb, login, PASSWORD,
} = require('./helpers');

before(resetDb);
after(() => pool.end());

test('inicio de sesión correcto crea cookie HttpOnly SameSite=Strict', async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@test.local', password: PASSWORD });
  assert.equal(res.status, 200);
  assert.ok(res.body.csrfToken);
  const cookie = res.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.ok(!JSON.stringify(res.body).includes('password'), 'no expone hashes');
});

test('credenciales incorrectas devuelven mensaje genérico', async () => {
  const a = await request(app).post('/api/auth/login').send({ email: 'admin@test.local', password: 'incorrecta-123456' });
  const b = await request(app).post('/api/auth/login').send({ email: 'noexiste@test.local', password: 'incorrecta-123456' });
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal(a.body.error, b.body.error);
});

test('la cuenta se bloquea tras intentos fallidos', async () => {
  for (let i = 0; i < 5; i += 1) {
    await request(app).post('/api/auth/login').send({ email: 'empleada2@test.local', password: 'mala-contrasena-1' });
  }
  const res = await request(app).post('/api/auth/login').send({ email: 'empleada2@test.local', password: PASSWORD });
  assert.equal(res.status, 423);
  await pool.query(`UPDATE users SET locked_until = NULL WHERE email = 'empleada2@test.local'`);
});

test('/me devuelve permisos y cerrar sesión invalida la cookie', async () => {
  const s = await login('empleado@test.local');
  const me = await s.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'employee');
  assert.ok(me.body.user.permissions.includes('sales.create'));
  assert.ok(!me.body.user.permissions.includes('users.manage'));
  const out = await s.post('/api/auth/logout');
  assert.equal(out.status, 200);
  const after = await s.get('/api/auth/me');
  assert.equal(after.status, 401);
});

test('sin token CSRF no se permiten operaciones de escritura', async () => {
  const s = await login('admin@test.local');
  const res = await s.agent.post('/api/customers').send({ first_name: 'Sin', last_name: 'Csrf' });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'CSRF');
});

test('peticiones desde un origen no permitido se rechazan', async () => {
  const s = await login('admin@test.local');
  const res = await s.post('/api/customers').set('Origin', 'https://malicioso.example').send({ first_name: 'X' });
  assert.equal(res.status, 403);
});

test('la sesión expira por inactividad', async () => {
  const s = await login('empleado@test.local');
  await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '2 hours'`);
  const res = await s.get('/api/auth/me');
  assert.equal(res.status, 401);
});

test('cambio de contraseña valida la actual y la política', async () => {
  const s = await login('empleado@test.local');
  const weak = await s.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: 'corta' });
  assert.equal(weak.status, 400);
  const wrong = await s.post('/api/auth/change-password').send({ currentPassword: 'otra-cosa-123', newPassword: 'NuevaClave-2026-ok' });
  assert.equal(wrong.status, 400);
  const ok = await s.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: 'NuevaClave-2026-ok' });
  assert.equal(ok.status, 200);
  // restaurar
  await s.post('/api/auth/change-password').send({ currentPassword: 'NuevaClave-2026-ok', newPassword: PASSWORD });
});

test('recuperación de contraseña: respuesta uniforme y token de un solo uso', async () => {
  const a = await request(app).post('/api/auth/forgot-password').send({ email: 'empleado@test.local' });
  const b = await request(app).post('/api/auth/forgot-password').send({ email: 'nadie@test.local' });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, b.body);
  // Simula el enlace: genera un token conocido directamente
  const crypto = require('node:crypto');
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  await pool.query(
    `INSERT INTO password_resets(user_id, token_hash, expires_at)
     VALUES ((SELECT id FROM users WHERE email='empleado@test.local'), $1, now() + interval '10 minutes')`,
    [hash],
  );
  const r1 = await request(app).post('/api/auth/reset-password').send({ token, password: 'Restablecida-2026' });
  assert.equal(r1.status, 200);
  const r2 = await request(app).post('/api/auth/reset-password').send({ token, password: 'Otra-Clave-2026x' });
  assert.equal(r2.status, 400);
  const l = await request(app).post('/api/auth/login').send({ email: 'empleado@test.local', password: 'Restablecida-2026' });
  assert.equal(l.status, 200);
  await pool.query(`UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE email='admin@test.local') WHERE email='empleado@test.local'`);
});

test('2FA: activación, login en dos pasos y rechazo de código reutilizado', async () => {
  const s = await login('admin@test.local');
  const setup = await s.post('/api/auth/2fa/setup');
  assert.equal(setup.status, 200);
  const { secret } = setup.body;
  const code = authenticator.generate(secret);
  const en = await s.post('/api/auth/2fa/enable').send({ code });
  assert.equal(en.status, 200);

  const agent = request.agent(app);
  const step1 = await agent.post('/api/auth/login').send({ email: 'admin@test.local', password: PASSWORD });
  assert.equal(step1.body.mfaRequired, true);
  // Con la sesión parcial no se accede a datos
  const blocked = await agent.get('/api/dashboard');
  assert.equal(blocked.status, 401);
  // El mismo código ya usado se rechaza (anti-repetición)
  const me = await agent.get('/api/auth/me');
  const reuse = await agent.post('/api/auth/mfa/verify').set('X-CSRF-Token', me.body.csrfToken).send({ code });
  assert.equal(reuse.status, 401);
  // Desactivar para las demás pruebas
  await pool.query(`UPDATE users SET totp_enabled = FALSE, totp_secret = NULL WHERE email = 'admin@test.local'`);
});
