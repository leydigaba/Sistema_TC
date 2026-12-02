'use strict';
/**
 * Respaldo cifrado de la base de datos.
 *
 *   node scripts/backup.js            → crea un respaldo
 *   node scripts/backup.js --restore <archivo.enc>  → restaura (¡sobrescribe la BD!)
 *
 * Usa pg_dump/pg_restore (formato custom), cifra con AES-256-GCM usando
 * BACKUP_KEY (64 caracteres hex) y conserva los últimos BACKUP_KEEP archivos.
 * Prográmalo con el Programador de tareas de Windows o cron.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const key = Buffer.from(process.env.BACKUP_KEY || '', 'hex');
if (key.length !== 32) {
  console.error('Configura BACKUP_KEY con 32 bytes en hexadecimal (64 caracteres).');
  process.exit(1);
}
const dir = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups'));
const keep = Number(process.env.BACKUP_KEEP || 30);
const bin = (name) => (process.env.PG_BIN ? path.join(process.env.PG_BIN, name) : name);
const url = process.env.DATABASE_URL;

function run(cmd, args, opts = {}) {
  const r = spawnSync(bin(cmd), args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024 * 1024, ...opts });
  if (r.status !== 0) {
    throw new Error(`${cmd} falló: ${(r.stderr || '').toString().trim() || r.error?.message}`);
  }
  return r.stdout;
}

function backup() {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dump = run('pg_dump', ['--format=custom', '--no-owner', '--dbname', url]);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(dump), cipher.final()]);
  const out = Buffer.concat([Buffer.from('TPCBK1'), iv, cipher.getAuthTag(), enc]);
  const name = `respaldo_${new Date().toISOString().replace(/[:.]/g, '-')}.dump.enc`;
  fs.writeFileSync(path.join(dir, name), out, { mode: 0o600 });
  console.info(`[backup] ${name} (${(out.length / 1024).toFixed(1)} KB)`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.dump.enc')).sort();
  for (const f of files.slice(0, Math.max(files.length - keep, 0))) fs.unlinkSync(path.join(dir, f));
}

function restore(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 6).toString() !== 'TPCBK1') throw new Error('Archivo de respaldo inválido.');
  const iv = buf.subarray(6, 18);
  const tag = buf.subarray(18, 34);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const dump = Buffer.concat([decipher.update(buf.subarray(34)), decipher.final()]);
  const tmp = path.join(require('node:os').tmpdir(), `restore-${crypto.randomUUID()}.dump`);
  fs.writeFileSync(tmp, dump, { mode: 0o600 });
  try {
    run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--dbname', url, tmp]);
    console.info('[backup] restauración completada');
  } finally {
    fs.unlinkSync(tmp);
  }
}

try {
  const i = process.argv.indexOf('--restore');
  if (i > -1) restore(process.argv[i + 1]);
  else backup();
} catch (err) {
  console.error(`[backup] ${err.message}`);
  process.exit(1);
}
