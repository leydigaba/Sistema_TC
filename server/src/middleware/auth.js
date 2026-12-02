'use strict';
const config = require('../config');
const { query } = require('../db');
const { sha256, safeEqual, randomToken } = require('../lib/crypto');
const { AppError, unauthorized, forbidden } = require('../lib/errors');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function cookieOptions(maxAgeMs) {
  return {
    httpOnly: true,
    secure: config.session.secureCookie,
    sameSite: 'strict',
    path: '/',
    maxAge: maxAgeMs,
  };
}

/** Crea una sesión en BD y coloca la cookie. Devuelve el token CSRF. */
async function createSession(res, req, userId, { mfaPending = false } = {}) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const maxMs = mfaPending ? 5 * 60 * 1000 : config.session.maxHours * 3600 * 1000;
  await query(
    `INSERT INTO sessions(user_id, token_hash, csrf_token, mfa_pending, ip, user_agent, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + ($7 || ' milliseconds')::interval)`,
    [userId, sha256(token), csrf, mfaPending, req.ip, String(req.get('user-agent') || '').slice(0, 300), String(maxMs)],
  );
  res.cookie(config.session.cookieName, token, cookieOptions(maxMs));
  return csrf;
}

function clearSessionCookie(res) {
  res.clearCookie(config.session.cookieName, { ...cookieOptions(0), maxAge: undefined });
}

/**
 * Carga la sesión (si existe) y el usuario con sus permisos.
 * No rechaza la petición: eso lo hace requireAuth.
 */
async function loadSession(req, _res, next) {
  try {
    const token = req.cookies?.[config.session.cookieName];
    if (!token || token.length > 100) return next();
    const { rows } = await query(
      `SELECT s.id AS session_id, s.csrf_token, s.mfa_pending, s.last_seen_at, s.expires_at,
              u.id, u.first_name, u.last_name, u.email, u.active, u.totp_enabled,
              u.must_change_password, r.code AS role, r.name AS role_name, r.is_admin,
              CASE WHEN r.is_admin THEN ARRAY(SELECT code FROM permissions ORDER BY code)
                   ELSE ARRAY(SELECT permission_code FROM role_permissions WHERE role_id = r.id ORDER BY 1)
              END AS permissions
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN roles r ON r.id = u.role_id
        WHERE s.token_hash = $1
          AND s.revoked_at IS NULL
          AND s.expires_at > now()
          AND s.last_seen_at > now() - ($2 || ' minutes')::interval`,
      [sha256(token), String(config.session.idleMinutes)],
    );
    const row = rows[0];
    if (!row || !row.active) return next();
    req.session = {
      id: row.session_id, csrfToken: row.csrf_token, mfaPending: row.mfa_pending,
    };
    req.user = {
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      name: `${row.first_name} ${row.last_name}`.trim(),
      email: row.email,
      role: row.role,
      roleName: row.role_name,
      isAdmin: row.is_admin,
      totpEnabled: row.totp_enabled,
      mustChangePassword: row.must_change_password,
      permissions: new Set(row.permissions),
    };
    // Renueva la actividad como máximo una vez por minuto.
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60000) {
      await query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.session_id]);
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

// Rutas que se permiten durante un inicio de sesión con 2FA pendiente o con configuración obligatoria.
const MFA_PENDING_ALLOWED = new Set(['/api/auth/mfa/verify', '/api/auth/logout', '/api/auth/me']);
const SETUP_ALLOWED_PREFIX = '/api/auth/';

function requireAuth(req, _res, next) {
  if (!req.user) return next(unauthorized('Tu sesión expiró. Vuelve a iniciar sesión.'));
  const path = req.originalUrl.split('?')[0];
  if (req.session.mfaPending && !MFA_PENDING_ALLOWED.has(path)) {
    return next(new AppError(401, 'Confirma el código de verificación en dos pasos.', 'MFA_REQUIRED'));
  }
  if (!path.startsWith(SETUP_ALLOWED_PREFIX)) {
    if (config.security.requireAdmin2fa && req.user.isAdmin && !req.user.totpEnabled) {
      return next(new AppError(403, 'Activa la verificación en dos pasos para continuar.', 'MFA_SETUP_REQUIRED'));
    }
    if (req.user.mustChangePassword) {
      return next(new AppError(403, 'Debes cambiar tu contraseña temporal.', 'PASSWORD_CHANGE_REQUIRED'));
    }
  }
  return next();
}

/** Verifica que el usuario tenga TODOS los permisos indicados. */
function requirePermission(...codes) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    const missing = codes.filter((c) => !req.user.permissions.has(c));
    if (missing.length) return next(forbidden());
    return next();
  };
}

/** Verifica que el usuario tenga AL MENOS UNO de los permisos indicados. */
function requireAnyPermission(...codes) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!codes.some((c) => req.user.permissions.has(c))) return next(forbidden());
    return next();
  };
}

const can = (req, code) => Boolean(req.user?.permissions.has(code));

/**
 * Protección CSRF (patrón de token sincronizado): toda petición que modifica
 * datos con sesión activa debe enviar el encabezado X-CSRF-Token correcto.
 */
function csrfProtection(req, _res, next) {
  if (SAFE_METHODS.has(req.method) || !req.session) return next();
  const header = req.get('x-csrf-token');
  if (!header || !safeEqual(header, req.session.csrfToken)) {
    return next(new AppError(403, 'La solicitud no es válida. Recarga la página e inténtalo de nuevo.', 'CSRF'));
  }
  return next();
}

/** Rechaza peticiones que modifican datos desde orígenes no permitidos. */
function originCheck(req, _res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next(); // clientes no navegador; siguen sujetos a CSRF + cookie SameSite
  const self = `${req.protocol}://${req.get('host')}`;
  if (origin === self || config.allowedOrigins.includes(origin)) return next();
  return next(forbidden('Origen no permitido.'));
}

module.exports = {
  createSession, clearSessionCookie, loadSession, requireAuth, requirePermission,
  requireAnyPermission, can, csrfProtection, originCheck,
};
