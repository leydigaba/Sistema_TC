'use strict';
const crypto = require('node:crypto');
const argon2 = require('argon2');
const config = require('../config');

// Parámetros Argon2id (OWASP: m=19 MiB, t=2, p=1 como mínimo)
const ARGON_OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

const hashPassword = (plain) => argon2.hash(plain, ARGON_OPTS);

// Hash de relleno para igualar tiempos cuando el usuario no existe.
let dummyHash;
async function verifyPassword(hash, plain) {
  if (!hash) {
    dummyHash ||= await argon2.hash('dummy-password-for-timing', ARGON_OPTS);
    await argon2.verify(dummyHash, plain).catch(() => false);
    return false;
  }
  try { return await argon2.verify(hash, plain); } catch { return false; }
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Cifrado simétrico AES-256-GCM para secretos guardados en BD (p. ej. TOTP). */
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.encryptionKey, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

function decrypt(payload) {
  const [iv, tag, data] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { hashPassword, verifyPassword, randomToken, sha256, safeEqual, encrypt, decrypt };
