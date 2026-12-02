import { useEffect, useState } from 'react';
import { UserPlus, X } from 'lucide-react';
import { useAuth } from '../auth';
import { get, post, qs, newKey } from '../lib/api';
import { useDebounced } from '../lib/hooks';
import { fullName } from '../lib/format';
import {
  Alert, Button, Field, Input, Modal, Textarea, fieldErrors,
} from './ui';

export const EMPTY_CUSTOMER = { first_name: '', last_name: '', phone: '', email: '', address: '', rfc: '', notes: '' };

export function CustomerFields({ value, onChange, errors = {} }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="form-grid">
      <Field label="Nombre(s)" required error={errors.first_name}><Input value={value.first_name} onChange={set('first_name')} maxLength={80} /></Field>
      <Field label="Apellidos" error={errors.last_name}><Input value={value.last_name} onChange={set('last_name')} maxLength={120} /></Field>
      <Field label="Teléfono" error={errors.phone}><Input type="tel" value={value.phone || ''} onChange={set('phone')} maxLength={20} /></Field>
      <Field label="Correo" error={errors.email}><Input type="email" value={value.email || ''} onChange={set('email')} maxLength={160} /></Field>
      <Field label="Dirección" className="full" error={errors.address}><Input value={value.address || ''} onChange={set('address')} maxLength={300} /></Field>
      <Field label="RFC" error={errors.rfc} help="Opcional, para facturación"><Input value={value.rfc || ''} onChange={set('rfc')} maxLength={13} style={{ textTransform: 'uppercase' }} /></Field>
      <Field label="Notas" className="full"><Textarea value={value.notes || ''} onChange={set('notes')} rows={2} maxLength={1000} /></Field>
    </div>
  );
}

/** Limpia campos vacíos antes de enviar. */
export const customerPayload = (c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === 'string' ? (v.trim() || (k === 'last_name' ? '' : null)) : v]));

export function CustomerModal({ open, onClose, onCreated }) {
  const [c, setC] = useState(EMPTY_CUSTOMER);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setC(EMPTY_CUSTOMER); setErrors({}); setError(null); } }, [open]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await post('/customers', customerPayload(c), { idempotencyKey: newKey() });
      onCreated(res);
      onClose();
    } catch (err) { setErrors(fieldErrors(err)); setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} wide title="Nuevo cliente" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!c.first_name.trim()} onClick={save}>Guardar cliente</Button></>}
    >
      <CustomerFields value={c} onChange={setC} errors={errors} />
      {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
    </Modal>
  );
}

/** Selector de cliente con búsqueda y alta rápida. `value` = cliente o null. */
export default function CustomerPicker({ value, onChange, allowGeneral = false, label = 'Cliente' }) {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const debounced = useDebounced(q, 250);
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [create, setCreate] = useState(false);

  useEffect(() => {
    if (!debounced.trim()) { setResults([]); return; }
    get(`/customers${qs({ search: debounced, pageSize: 8 })}`).then((r) => setResults(r.rows)).catch(() => setResults([]));
  }, [debounced]);

  if (value) {
    return (
      <Field label={label}>
        <div className="row between card" style={{ padding: '8px 12px', boxShadow: 'none' }}>
          <div>
            <div className="strong">{fullName(value.first_name, value.last_name)}</div>
            <div className="small muted">{[value.phone, value.email].filter(Boolean).join(' · ') || 'Sin datos de contacto'}</div>
          </div>
          <Button size="sm" variant="ghost" icon={X} aria-label="Quitar cliente" onClick={() => onChange(null)} />
        </div>
      </Field>
    );
  }
  return (
    <Field label={label} help={allowGeneral ? 'Déjalo vacío para venta a público general.' : null}>
      <div className="row" style={{ position: 'relative', flexWrap: 'nowrap' }}>
        <Input
          placeholder="Buscar por nombre, teléfono o correo…"
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
        />
        {can('customers.manage') && <Button icon={UserPlus} aria-label="Nuevo cliente" onClick={() => setCreate(true)} />}
        {open && results.length > 0 && (
          <div className="dropdown" style={{ left: 0, right: 'auto', width: '100%' }}>
            <div className="list">
              {results.map((r) => (
                <button key={r.id} type="button" className="menu-item" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(r); setQ(''); setOpen(false); }}>
                  <div>
                    <div className="strong">{fullName(r.first_name, r.last_name)}</div>
                    <div className="small muted">{[r.phone, r.email].filter(Boolean).join(' · ')}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <CustomerModal open={create} onClose={() => setCreate(false)} onCreated={(c) => onChange(c)} />
    </Field>
  );
}
