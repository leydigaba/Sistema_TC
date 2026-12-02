const mxnFmt = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const intFmt = new Intl.NumberFormat('es-MX');

export const money = (v) => mxnFmt.format(Number(v || 0));
export const int = (v) => intFmt.format(Number(v || 0));

export function dateTime(v) {
  if (!v) return '—';
  return new Date(v).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
}
export function date(v) {
  if (!v) return '—';
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00`) : new Date(v);
  return d.toLocaleDateString('es-MX', { dateStyle: 'medium' });
}
export function relative(v) {
  const diff = (Date.now() - new Date(v).getTime()) / 1000;
  if (diff < 60) return 'hace un momento';
  const plural = (n, w) => `hace ${n} ${w}${n === 1 ? '' : 's'}`;
  if (diff < 3600) return plural(Math.floor(diff / 60), 'minuto');
  if (diff < 86400) return plural(Math.floor(diff / 3600), 'hora');
  if (diff < 7 * 86400) return plural(Math.floor(diff / 86400), 'día');
  return dateTime(v);
}
/** Fecha local AAAA-MM-DD */
export function isoDay(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const fullName = (a, b) => [a, b].filter(Boolean).join(' ');
export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';

/** Centavos enteros para cálculos en pantalla (el servidor recalcula todo). */
export const cents = (v) => Math.round(Number(v || 0) * 100);
export const fromCents = (c) => c / 100;
