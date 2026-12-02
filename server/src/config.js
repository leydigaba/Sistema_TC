'use strict';
/**
 * Configuración centralizada. Todas las claves y credenciales provienen de
 * variables de entorno; el proceso se detiene si falta algo obligatorio.
 */
const path = require('node:path');
require('dotenv').config({ path: process.env.DOTENV_PATH || path.join(__dirname, '..', '.env') });

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable de entorno obligatoria ${name}.`);
  return value;
}

function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function int(name, fallback) {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) ? v : fallback;
}

const env = process.env.NODE_ENV || 'development';
const isProduction = env === 'production';

const encryptionKey = Buffer.from(required('APP_ENCRYPTION_KEY'), 'hex');
if (encryptionKey.length !== 32) {
  throw new Error('APP_ENCRYPTION_KEY debe ser de 32 bytes en hexadecimal (64 caracteres).');
}

const config = {
  env,
  isProduction,
  isTest: env === 'test',
  port: int('PORT', 4000),
  databaseUrl: required('DATABASE_URL'),
  encryptionKey,
  allowedOrigins: (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
    .split(',').map((o) => o.trim()).filter(Boolean),
  publicAppUrl: process.env.PUBLIC_APP_URL || 'http://localhost:5173',
  trustProxy: int('TRUST_PROXY', 0),
  timezone: process.env.APP_TIMEZONE || 'America/Mexico_City',
  session: {
    idleMinutes: int('SESSION_IDLE_MINUTES', 30),
    maxHours: int('SESSION_MAX_HOURS', 12),
    cookieName: isProduction ? '__Host-tpc_sid' : 'tpc_sid',
    secureCookie: isProduction || bool('COOKIE_SECURE', false),
  },
  security: {
    maxFailedLogins: int('MAX_FAILED_LOGINS', 5),
    lockMinutes: int('LOCK_MINUTES', 15),
    requireAdmin2fa: bool('REQUIRE_ADMIN_2FA', false),
    apiRateLimitPerMinute: int('API_RATE_LIMIT_PER_MINUTE', 300),
  },
  uploads: {
    dir: path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads')),
    maxBytes: int('MAX_UPLOAD_MB', 5) * 1024 * 1024,
  },
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: int('SMTP_PORT', 587),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'no-reply@localhost',
  },
  push: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:soporte@localhost',
  },
  webDist: path.resolve(__dirname, '..', '..', 'web', 'dist'),
};

if (isProduction) {
  if (!config.publicAppUrl.startsWith('https://')) {
    throw new Error('En producción PUBLIC_APP_URL debe usar HTTPS.');
  }
  if (config.allowedOrigins.some((o) => !o.startsWith('https://'))) {
    throw new Error('En producción CLIENT_ORIGIN solo admite orígenes HTTPS.');
  }
}

module.exports = config;
