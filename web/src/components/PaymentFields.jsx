import { Banknote, CreditCard, Landmark } from 'lucide-react';
import { money, cents, fromCents } from '../lib/format';
import { Field, Input, Segmented } from './ui';

export const EMPTY_PAYMENT = { method: 'cash', received: '', reference: '', card_last4: '' };

/**
 * Captura de un pago (efectivo, tarjeta o transferencia).
 * Nunca se pide el número completo de la tarjeta: solo los últimos 4 dígitos.
 */
export default function PaymentFields({ value, onChange, amount }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const received = value.method === 'cash' ? cents(value.received) : cents(amount);
  const change = Math.max(received - cents(amount), 0);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Segmented
        block
        label="Método de pago"
        value={value.method}
        onChange={(m) => onChange({ ...value, method: m })}
        options={[
          { value: 'cash', label: <span className="row" style={{ gap: 6 }}><Banknote size={15} aria-hidden />Efectivo</span> },
          { value: 'card', label: <span className="row" style={{ gap: 6 }}><CreditCard size={15} aria-hidden />Tarjeta</span> },
          { value: 'transfer', label: <span className="row" style={{ gap: 6 }}><Landmark size={15} aria-hidden />Transferencia</span> },
        ]}
      />
      {value.method === 'cash' && (
        <div className="form-grid">
          <Field label="Efectivo recibido" required>
            <Input type="number" min="0" step="0.01" inputMode="decimal" value={value.received} onChange={set('received')} placeholder={fromCents(cents(amount)).toFixed(2)} />
          </Field>
          <Field label="Cambio">
            <Input value={money(fromCents(change))} readOnly tabIndex={-1} />
          </Field>
        </div>
      )}
      {value.method === 'card' && (
        <div className="form-grid">
          <Field label="Últimos 4 dígitos" help="No captures el número completo ni el código de seguridad.">
            <Input inputMode="numeric" maxLength={4} value={value.card_last4} onChange={(e) => onChange({ ...value, card_last4: e.target.value.replace(/\D/g, '').slice(0, 4) })} autoComplete="off" />
          </Field>
          <Field label="Autorización / referencia"><Input value={value.reference} onChange={set('reference')} maxLength={60} autoComplete="off" /></Field>
        </div>
      )}
      {value.method === 'transfer' && (
        <Field label="Referencia o clave de rastreo"><Input value={value.reference} onChange={set('reference')} maxLength={60} autoComplete="off" /></Field>
      )}
    </div>
  );
}

/** ¿El pago capturado cubre el monto? */
export function paymentCovers(p, amount) {
  if (p.method !== 'cash') return true;
  return p.received === '' || cents(p.received) >= cents(amount);
}

/** Convierte el formulario en el pago que espera la API. */
export function toApiPayment(p, amount) {
  const base = { method: p.method, reference: p.reference || null };
  if (p.method === 'card') base.card_last4 = p.card_last4 || null;
  if (p.method === 'cash') return { ...base, amount: p.received === '' ? Number(amount) : Number(p.received) };
  return { ...base, amount: Number(amount) };
}
