'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const config = require('../config');
const { badRequest } = require('./errors');

/**
 * Las imágenes se reciben en memoria, se validan por su firma binaria
 * ("magic bytes", no por la extensión ni el Content-Type declarado) y se
 * guardan con un nombre aleatorio fuera de cualquier carpeta pública.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxBytes, files: 6, fields: 10 },
});

function detectImageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

function safeOriginalName(name) {
  return String(name || 'imagen').normalize('NFKD').replace(/[^\w.\- ]+/g, '').slice(0, 100) || 'imagen';
}

/** Valida y guarda un archivo. Devuelve el registro para la tabla `files`. */
async function storeImage(client, file, scope, userId) {
  const type = detectImageType(file.buffer);
  if (!type) throw badRequest('Solo se permiten imágenes JPG, PNG o WEBP.');
  const id = crypto.randomUUID();
  const storageName = `${id}.${type.ext}`;
  await fs.mkdir(config.uploads.dir, { recursive: true });
  const fullPath = path.join(config.uploads.dir, storageName);
  await fs.writeFile(fullPath, file.buffer, { flag: 'wx', mode: 0o600 });
  try {
    await client.query(
      `INSERT INTO files(id, storage_name, original_name, mime_type, size_bytes, scope, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, storageName, safeOriginalName(file.originalname), type.mime, file.size, scope, userId],
    );
  } catch (err) {
    await fs.unlink(fullPath).catch(() => {});
    throw err;
  }
  return { id, mime: type.mime };
}

async function removeStoredFile(storageName) {
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(storageName)) return;
  await fs.unlink(path.join(config.uploads.dir, storageName)).catch(() => {});
}

function filePath(storageName) {
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(storageName)) throw badRequest('Archivo inválido.');
  return path.join(config.uploads.dir, storageName);
}

module.exports = { upload, storeImage, removeStoredFile, filePath, detectImageType };
