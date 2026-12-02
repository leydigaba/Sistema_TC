/**
 * Cliente HTTP de la API. Envía la cookie de sesión (HttpOnly) y el token
 * CSRF en cada operación de escritura. Nunca se guardan tokens en localStorage.
 */
let csrfToken = null;

export function setCsrfToken(token) {
  csrfToken = token;
}
export const hasSession = () => Boolean(csrfToken);
export const getCsrfToken = () => csrfToken;

export class ApiError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-key`);

function emit(name, detail) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export async function api(path, { method = 'GET', body, form, idempotencyKey, signal, raw = false } = {}) {
  const headers = {};
  if (method !== 'GET') {
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  }
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'same-origin', signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Sin conexión con el servidor. Revisa tu red e inténtalo de nuevo.', 'OFFLINE');
  }
  if (raw && res.ok) return res;
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json().catch(() => ({})) : null;
  if (!res.ok) {
    const message = data?.error || `Error ${res.status}`;
    const code = data?.code;
    if (res.status === 401 && !path.startsWith('/auth/login') && code !== 'MFA_REQUIRED') emit('auth:expired');
    if (code === 'PASSWORD_CHANGE_REQUIRED' || code === 'MFA_SETUP_REQUIRED') emit('auth:required', code);
    throw new ApiError(res.status, message, code, data?.details);
  }
  return data;
}

export const get = (path, opts) => api(path, { ...opts, method: 'GET' });
export const post = (path, body, opts) => api(path, { ...opts, method: 'POST', body });
export const patch = (path, body, opts) => api(path, { ...opts, method: 'PATCH', body });
export const put = (path, body, opts) => api(path, { ...opts, method: 'PUT', body });
export const del = (path, opts) => api(path, { ...opts, method: 'DELETE' });

/** Convierte un objeto en query string omitiendo vacíos. */
export function qs(params) {
  const s = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') s.set(k, v);
  });
  const str = s.toString();
  return str ? `?${str}` : '';
}

/** Abre un PDF (ticket/comprobante/reporte) en una pestaña nueva. */
export async function openPdf(path) {
  const win = window.open('', '_blank');
  try {
    const res = await api(path, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    if (win) win.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    win?.close();
    throw err;
  }
}

/** Descarga un archivo generado por el servidor (Excel). */
export async function download(path, filename) {
  const res = await api(path, { raw: true });
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export const fileUrl = (id) => `/api/inventory/files/${id}`;
