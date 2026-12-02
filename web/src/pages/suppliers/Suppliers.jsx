import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useAuth } from '../../auth';
import { post, patch, qs } from '../../lib/api';
import { useApi, useDebounced } from '../../lib/hooks';
import { date } from '../../lib/format';
import {
  Alert, Badge, Button, Card, Check, Empty, ErrorState, Field, Input, Modal, PageHeader, Pager, Spinner, Table, Textarea,
  fieldErrors, useToast,
} from '../../components/ui';

const EMPTY = { business_name: '', rfc: '', contact_name: '', phone: '', email: '', address: '', notes: '', active: true };

export function SupplierForm({ open, supplier, onClose, onSaved }) {
  const [f, setF] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (open) { setErrors({}); setError(null); setF(supplier ? Object.fromEntries(Object.keys(EMPTY).map((k) => [k, supplier[k] ?? EMPTY[k]])) : EMPTY); }
  }, [open, supplier]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'string' ? v.trim() || null : v]));
    try {
      if (supplier) { await patch(`/suppliers/${supplier.id}`, body); onSaved(supplier.id); } else { const r = await post('/suppliers', body); onSaved(r.id); }
      toast('Proveedor guardado.');
      onClose();
    } catch (err) { setErrors(fieldErrors(err)); setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} wide title={supplier ? 'Editar proveedor' : 'Nuevo proveedor'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!f.business_name.trim()} onClick={save}>Guardar</Button></>}
    >
      <div className="form-grid">
        <Field label="Razón social" required className="full" error={errors.business_name}><Input value={f.business_name} onChange={set('business_name')} maxLength={160} /></Field>
        <Field label="RFC" error={errors.rfc} help="12 o 13 caracteres, cuando corresponda"><Input value={f.rfc || ''} onChange={set('rfc')} maxLength={13} style={{ textTransform: 'uppercase' }} /></Field>
        <Field label="Contacto"><Input value={f.contact_name || ''} onChange={set('contact_name')} maxLength={120} /></Field>
        <Field label="Teléfono" error={errors.phone}><Input type="tel" value={f.phone || ''} onChange={set('phone')} maxLength={20} /></Field>
        <Field label="Correo" error={errors.email}><Input type="email" value={f.email || ''} onChange={set('email')} maxLength={160} /></Field>
        <Field label="Dirección" className="full"><Input value={f.address || ''} onChange={set('address')} maxLength={300} /></Field>
        <Field label="Notas" className="full"><Textarea value={f.notes || ''} onChange={set('notes')} rows={2} maxLength={1000} /></Field>
        {supplier && <div className="full"><Check label="Proveedor activo" checked={f.active} onChange={set('active')} /></div>}
      </div>
      {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
    </Modal>
  );
}

export default function Suppliers() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [page, setPage] = useState(1);
  const [create, setCreate] = useState(false);
  useEffect(() => { setPage(1); }, [debounced]);
  const { data, error, loading, reload } = useApi(`/suppliers${qs({ search: debounced, page, pageSize: 25, includeInactive: '1' })}`);
  return (
    <>
      <PageHeader title="Proveedores" subtitle="Datos de contacto, productos suministrados y compras."
        actions={can('suppliers.manage') && <Button variant="primary" icon={Plus} onClick={() => setCreate(true)}>Nuevo proveedor</Button>}
      />
      <div className="filters"><Input className="grow" placeholder="Buscar por razón social, contacto o RFC…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar proveedores" /></div>
      <Card flush>
        {loading && !data && <Spinner />}
        <ErrorState error={error} onRetry={reload} />
        {data && (
          <>
            <Table rows={data.rows} onRowClick={(r) => navigate(`/proveedores/${r.id}`)} empty={<Empty title="Sin proveedores" />}
              columns={[
                { key: 'n', label: 'Razón social', render: (r) => <><div className="strong">{r.business_name}</div>{r.rfc && <div className="small muted mono">{r.rfc}</div>}</> },
                { key: 'c', label: 'Contacto', render: (r) => <>{r.contact_name || '—'}<div className="small muted">{[r.phone, r.email].filter(Boolean).join(' · ')}</div></> },
                { key: 'p', label: 'Productos', num: true, render: (r) => r.products },
                { key: 'l', label: 'Última compra', render: (r) => date(r.last_purchase_at) },
                { key: 'a', label: 'Estado', render: (r) => (r.active ? <Badge tone="accent">Activo</Badge> : <Badge>Inactivo</Badge>) },
              ]}
            />
            <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
      <SupplierForm open={create} onClose={() => setCreate(false)} onSaved={(id) => navigate(`/proveedores/${id}`)} />
    </>
  );
}
