'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticator } = require('otplib');
const QRCode = require('qrcode');
const config = require('../config');
const { query, withTransaction } = require('../db');
const {
  hashPassword, verifyPassword, randomToken, sha256, encrypt, decrypt,
} = require('../lib/crypto');
const { AppError, ah, badRequest, unauthorized } = require('../lib/errors');
const { validate, z, email, password } = require('../lib/validate');
const { audit } = require('../lib/audit');
const { sendMail } = require('../lib/mailer');
const { createSession, clearSessionCookie, requireAuth } = require('../middleware/auth');

const router = express.Router();
authenticator.options = { window: 1, step: 30 };

const limiterOpts = { standardHeaders: 'draft-7', legacyHeaders: false, skip: () => config.isTest && !process.env.TEST_RATE_LIMIT };
const loginLimiter = rateLimit({
  ...limiterOpts, windowMs: 15 * 60 * 1000, limit: 20,
  message: { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' },
});
const sensitiveLimiter = rateLimit({
  ...limiterOpts, windowMs: 15 * 60 * 1000, limit: 10,
  message: { error: 'Demasiadas solicitudes. Espera unos minutos.' },
});

function publicUser(req) {
  const u = req.user;
  return {
    id: u.id, firstName: u.firstName, lastName: u.lastName, name: u.name, email: u.email,
    role: u.role, roleName: u.roleName, isAdmin: u.isAdmin, totpEnabled: u.totpEnabled,
    mustChangePassword: u.mustChangePassword, permissions: [...u.permissions],
  };
}

async function revokeSessions(userId, exceptSessionId = null) {
  await query(
    `UPDATE sessions SET revoked_at = now()
      WHERE user_id = $1 AND revoked_at IS NULL AND ($2::bigint IS NULL OR id <> $2)`,
    [userId, exceptSessionId],
  );
}

/** Verifica un código TOTP evitando su reutilización. */
async function checkTotp(userRow, code) {
  if (!userRow.totp_secret || !/^\d{6}$/.test(code)) return false;
  const secret = decrypt(userRow.totp_secret);
  const delta = authenticator.checkDelta(code, secret);
  if (delta === null) return false;
  const step = Math.floor(Date.now() / 30000) + delta;
  if (userRow.totp_last_step && step <= Number(userRow.totp_last_step)) return false;
  await query('UPDATE users SET totp_last_step = $1 WHERE id = $2', [step, userRow.id]);
  return true;
}

// ---------------------------------------------------------------- login
router.post('/login', loginLimiter, validate({
  body: z.object({ email, password: z.string().min(1).max(128) }),
}), ah(async (req, res) => {
  const { email: mail, password: pass } = req.body;
  const { rows } = await query(
    `SELECT u.id, u.password_hash, u.active, u.failed_logins, u.locked_until, u.totp_enabled
       FROM users u WHERE u.email = $1`,
    [mail],
  );
  const user = rows[0];
  const generic = 'Correo o contraseña incorrectos.';

  if (user?.locked_until && new Date(user.locked_until) > new Date()) {
    await verifyPassword(null, pass); // igualar tiempo de respuesta
    throw new AppError(423, 'La cuenta está bloqueada temporalmente por intentos fallidos. Inténtalo más tarde.', 'LOCKED');
  }

  const ok = await verifyPassword(user?.password_hash, pass);
  if (!user || !ok || !user.active) {
    if (user) {
      const failed = user.failed_logins + 1;
      const lock = failed >= config.security.maxFailedLogins;
      await query(
        `UPDATE users SET failed_logins = $1,
                locked_until = CASE WHEN $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
          WHERE id = $4`,
        [lock ? 0 : failed, lock, String(config.security.lockMinutes), user.id],
      );
      await audit(null, { ip: req.ip, user: { id: user.id } }, {
        action: lock ? 'auth.locked' : 'auth.login_failed', entity: 'user', entityId: user.id,
        summary: lock ? 'Cuenta bloqueada por intentos fallidos' : 'Intento de inicio de sesión fallido',
      });
    }
    throw unauthorized(generic);
  }

  await query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);

  if (user.totp_enabled) {
    await createSession(res, req, user.id, { mfaPending: true });
    return res.json({ mfaRequired: true });
  }

  const csrfToken = await createSession(res, req, user.id);
  await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
  await audit(null, { ip: req.ip, user: { id: user.id } }, {
    action: 'auth.login', entity: 'user', entityId: user.id, summary: 'Inicio de sesión',
  });
  return res.json({ mfaRequired: false, csrfToken });
}));

// Segundo paso del inicio de sesión (TOTP)
router.post('/mfa/verify', loginLimiter, requireAuth, validate({
  body: z.object({ code: z.string().regex(/^\d{6}$/, 'Código de 6 dígitos.') }),
}), ah(async (req, res) => {
  if (!req.session.mfaPending) throw badRequest('No hay verificación pendiente.');
  const { rows } = await query('SELECT id, totp_secret, totp_last_step FROM users WHERE id = $1', [req.user.id]);
  if (!(await checkTotp(rows[0], req.body.code))) {
    await audit(null, req, { action: 'auth.mfa_failed', entity: 'user', entityId: req.user.id, summary: 'Código 2FA incorrecto' });
    throw unauthorized('Código de verificación incorrecto.');
  }
  // Rotación de sesión: se revoca la sesión parcial y se crea una completa.
  await query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [req.session.id]);
  const csrfToken = await createSession(res, req, req.user.id);
  await query('UPDATE users SET last_login_at = now() WHERE id = $1', [req.user.id]);
  await audit(null, req, { action: 'auth.login', entity: 'user', entityId: req.user.id, summary: 'Inicio de sesión con 2FA' });
  res.json({ ok: true, csrfToken });
}));

router.post('/logout', ah(async (req, res) => {
  if (req.session) {
    await query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [req.session.id]);
    await audit(null, req, { action: 'auth.logout', entity: 'user', entityId: req.user.id, summary: 'Cierre de sesión' });
  }
  clearSessionCookie(res);
  res.json({ ok: true });
}));

router.get('/me', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    user: publicUser(req),
    csrfToken: req.session.csrfToken,
    mfaPending: req.session.mfaPending,
    mfaSetupRequired: config.security.requireAdmin2fa && req.user.isAdmin && !req.user.totpEnabled,
  });
});

// ---------------------------------------------------- recuperación de contraseña
router.post('/forgot-password', sensitiveLimiter, validate({ body: z.object({ email }) }), ah(async (req, res) => {
  const { rows } = await query('SELECT id, first_name FROM users WHERE email = $1 AND active', [req.body.email]);
  if (rows[0]) {
    const token = randomToken(32);
    await query(
      `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
      [rows[0].id],
    );
    await query(
      `INSERT INTO password_resets(user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '30 minutes')`,
      [rows[0].id, sha256(token)],
    );
    const link = `${config.publicAppUrl}/restablecer?token=${token}`;
    await sendMail({
      to: req.body.email,
      subject: 'Restablecer contraseña',
      text: `Hola ${rows[0].first_name}:\n\nPara crear una nueva contraseña abre este enlace (válido 30 minutos):\n${link}\n\nSi no lo solicitaste, ignora este mensaje.`,
    });
    await audit(null, { ip: req.ip, user: { id: rows[0].id } }, {
      action: 'auth.reset_requested', entity: 'user', entityId: rows[0].id, summary: 'Solicitud de restablecimiento de contraseña',
    });
  }
  // Respuesta idéntica exista o no el correo (evita enumeración de usuarios).
  res.json({ ok: true, message: 'Si el correo está registrado, recibirás instrucciones para restablecer tu contraseña.' });
}));

router.post('/reset-password', sensitiveLimiter, validate({
  body: z.object({ token: z.string().min(20).max(100), password }),
}), ah(async (req, res) => {
  const tokenHash = sha256(req.body.token);
  const userId = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT id, user_id FROM password_resets
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
      [tokenHash],
    );
    if (!rows[0]) throw badRequest('El enlace no es válido o ya expiró. Solicita uno nuevo.');
    const hash = await hashPassword(req.body.password);
    await client.query('UPDATE password_resets SET used_at = now() WHERE id = $1', [rows[0].id]);
    await client.query(
      `UPDATE users SET password_hash=$1, password_changed_at=now(), must_change_password=FALSE,
              failed_logins=0, locked_until=NULL, updated_at=now() WHERE id=$2`,
      [hash, rows[0].user_id],
    );
    await client.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [rows[0].user_id]);
    return rows[0].user_id;
  });
  await audit(null, { ip: req.ip, user: { id: userId } }, {
    action: 'auth.password_reset', entity: 'user', entityId: userId, summary: 'Contraseña restablecida por enlace',
  });
  res.json({ ok: true });
}));

router.post('/change-password', sensitiveLimiter, requireAuth, validate({
  body: z.object({ currentPassword: z.string().min(1).max(128), newPassword: password }),
}), ah(async (req, res) => {
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await verifyPassword(rows[0].password_hash, req.body.currentPassword))) {
    throw badRequest('La contraseña actual es incorrecta.');
  }
  if (req.body.currentPassword === req.body.newPassword) throw badRequest('La nueva contraseña debe ser diferente.');
  await query(
    `UPDATE users SET password_hash=$1, password_changed_at=now(), must_change_password=FALSE, updated_at=now() WHERE id=$2`,
    [await hashPassword(req.body.newPassword), req.user.id],
  );
  await revokeSessions(req.user.id, req.session.id);
  await audit(null, req, { action: 'auth.password_changed', entity: 'user', entityId: req.user.id, summary: 'Cambio de contraseña' });
  res.json({ ok: true });
}));

// -------------------------------------------------------------- sesiones
router.get('/sessions', requireAuth, ah(async (req, res) => {
  const { rows } = await query(
    `SELECT id, ip, user_agent, created_at, last_seen_at, (id = $2) AS current
       FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND NOT mfa_pending
        AND last_seen_at > now() - ($3 || ' minutes')::interval
      ORDER BY last_seen_at DESC`,
    [req.user.id, req.session.id, String(config.session.idleMinutes)],
  );
  res.json(rows);
}));

router.delete('/sessions/:id', requireAuth, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw badRequest('Sesión inválida.');
  await query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2', [id, req.user.id]);
  res.json({ ok: true });
}));

router.post('/sessions/revoke-others', requireAuth, ah(async (req, res) => {
  await revokeSessions(req.user.id, req.session.id);
  res.json({ ok: true });
}));

// ------------------------------------------------------- 2FA (TOTP)
router.post('/2fa/setup', requireAuth, ah(async (req, res) => {
  if (req.user.totpEnabled) throw badRequest('La verificación en dos pasos ya está activa.');
  const secret = authenticator.generateSecret(20);
  await query('UPDATE users SET totp_secret = $1, totp_last_step = NULL WHERE id = $2', [encrypt(secret), req.user.id]);
  const otpauth = authenticator.keyuri(req.user.email, 'Taller PC', secret);
  const qr = await QRCode.toDataURL(otpauth, { margin: 1, width: 220, color: { dark: '#3A2418', light: '#FFFFFF' } });
  res.set('Cache-Control', 'no-store');
  res.json({ secret, qr });
}));

router.post('/2fa/enable', sensitiveLimiter, requireAuth, validate({
  body: z.object({ code: z.string().regex(/^\d{6}$/, 'Código de 6 dígitos.') }),
}), ah(async (req, res) => {
  const { rows } = await query('SELECT id, totp_secret, totp_last_step, totp_enabled FROM users WHERE id = $1', [req.user.id]);
  if (rows[0].totp_enabled) throw badRequest('La verificación en dos pasos ya está activa.');
  if (!(await checkTotp(rows[0], req.body.code))) throw badRequest('Código incorrecto. Verifica la hora de tu teléfono.');
  await query('UPDATE users SET totp_enabled = TRUE WHERE id = $1', [req.user.id]);
  await revokeSessions(req.user.id, req.session.id);
  await audit(null, req, { action: 'auth.2fa_enabled', entity: 'user', entityId: req.user.id, summary: 'Activó verificación en dos pasos' });
  res.json({ ok: true });
}));

router.post('/2fa/disable', sensitiveLimiter, requireAuth, validate({
  body: z.object({ password: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/) }),
}), ah(async (req, res) => {
  if (config.security.requireAdmin2fa && req.user.isAdmin) {
    throw badRequest('La verificación en dos pasos es obligatoria para administradores.');
  }
  const { rows } = await query('SELECT id, password_hash, totp_secret, totp_last_step FROM users WHERE id = $1', [req.user.id]);
  if (!(await verifyPassword(rows[0].password_hash, req.body.password)) || !(await checkTotp(rows[0], req.body.code))) {
    throw badRequest('Contraseña o código incorrectos.');
  }
  await query('UPDATE users SET totp_enabled = FALSE, totp_secret = NULL, totp_last_step = NULL WHERE id = $1', [req.user.id]);
  await audit(null, req, { action: 'auth.2fa_disabled', entity: 'user', entityId: req.user.id, summary: 'Desactivó verificación en dos pasos' });
  res.json({ ok: true });
}));

module.exports = { router, revokeSessions };
