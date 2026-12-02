import { useEffect, useState } from 'react';
import { Pencil, Plus, Save } from 'lucide-react';
import { patch, post, put } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { money } from '../../lib/format';
import {
  Alert, Badge, Button, Card, Check, Field, Input, Modal, PageHeader, Spinner, Table, Tabs, Textarea, fieldErrors, useToast,
} from '../../components/ui';

function BusinessSettings() {
  const { data, loading, reload } = useApi('/settings');
  const [f, setF] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (data) setF({ ...data, tax_rate: (Number(data.tax_rate) * 100).toString() }); }, [data]);
  if (loading || !f) return <Spinner />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      await put('/settings', {
        business_name: f.business_name, legal_name: f.legal_name || null, rfc: f.rfc || null, address: f.address || null,
        phone: f.phone || null, email: f.email || null, tax_rate: Number(f.tax_rate) / 100, prices_include_tax: f.prices_include_tax,
        max_employee_discount: Number(f.max_employee_discount), ticket_footer: f.ticket_footer || null, repair_terms: f.repair_terms || null,
      });
      toast('Configuración guardada.');
      reload();
    } catch (err) { setErrors(fieldErrors(err)); toast(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <div className="grid cols-2">
      <Card title="Datos del negocio" subtitle="Aparecen en tickets y comprobantes.">
        <div className="form-grid">
          <Field label="Nombre comercial" required className="full" error={errors.business_name}><Input value={f.business_name} onChange={set('business_name')} maxLength={120} /></Field>
          <Field label="Razón social" className="full"><Input value={f.legal_name || ''} onChange={set('legal_name')} maxLength={160} /></Field>
          <Field label="RFC" error={errors.rfc}><Input value={f.rfc || ''} onChange={set('rfc')} maxLength={13} style={{ textTransform: 'uppercase' }} /></Field>
          <Field label="Teléfono" error={errors.phone}><Input value={f.phone || ''} onChange={set('phone')} maxLength={20} /></Field>
          <Field label="Correo" className="full" error={errors.email}><Input type="email" value={f.email || ''} onChange={set('email')} /></Field>
          <Field label="Dirección" className="full"><Input value={f.address || ''} onChange={set('address')} maxLength={300} /></Field>
        </div>
      </Card>
      <div className="stack">
        <Card title="Impuestos y descuentos">
          <div className="form-grid">
            <Field label="Tasa de IVA (%)" error={errors.tax_rate}><Input type="number" min="0" max="50" step="0.01" value={f.tax_rate} onChange={set('tax_rate')} /></Field>
            <Field label="Descuento máximo de empleados (%)" error={errors.max_employee_discount}><Input type="number" min="0" max="100" step="0.5" value={f.max_employee_discount} onChange={set('max_employee_discount')} /></Field>
            <div className="full"><Check label="Los precios de venta ya incluyen IVA" checked={f.prices_include_tax} onChange={set('prices_include_tax')} /></div>
          </div>
        </Card>
        <Card title="Textos de comprobantes">
          <div className="stack">
            <Field label="Pie de ticket"><Textarea rows={2} value={f.ticket_footer || ''} onChange={set('ticket_footer')} maxLength={300} /></Field>
            <Field label="Condiciones de servicio (orden de reparación)"><Textarea rows={3} value={f.repair_terms || ''} onChange={set('repair_terms')} maxLength={1000} /></Field>
          </div>
        </Card>
        <div><Button variant="primary" icon={Save} loading={busy} onClick={save}>Guardar configuración</Button></div>
      </div>
    </div>
  );
}

function Services() {
  const { data, loading, reload } = useApi('/services?all=1');
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { name: edit.name, description: edit.description || null, default_price: Number(edit.default_price || 0), active: edit.active };
    try {
      if (edit.id) await patch(`/services/${edit.id}`, body); else await post('/services', body);
      toast('Servicio guardado.');
      setEdit(null);
      reload();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Card title="Catálogo de servicios" subtitle="Conceptos de mano de obra para reparaciones." flush
      actions={<Button size="sm" variant="primary" icon={Plus} onClick={() => { setError(null); setEdit({ name: '', description: '', default_price: '', active: true }); }}>Nuevo servicio</Button>}
    >
      {loading && !data ? <Spinner /> : (
        <Table rows={data || []}
          columns={[
            { key: 'n', label: 'Servicio', render: (s) => <><div className="strong">{s.name}</div>{s.description && <div className="small muted">{s.description}</div>}</> },
            { key: 'p', label: 'Precio sugerido', num: true, render: (s) => money(s.default_price) },
            { key: 'a', label: 'Estado', render: (s) => (s.active ? <Badge tone="accent">Activo</Badge> : <Badge>Inactivo</Badge>) },
            { key: 'e', label: '', render: (s) => <Button size="sm" variant="ghost" icon={Pencil} aria-label="Editar" onClick={() => { setError(null); setEdit(s); }} /> },
          ]}
        />
      )}
      <Modal open={Boolean(edit)} title={edit?.id ? 'Editar servicio' : 'Nuevo servicio'} onClose={() => setEdit(null)}
        footer={<><Button onClick={() => setEdit(null)}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!edit?.name?.trim()} onClick={save}>Guardar</Button></>}
      >
        {edit && (
          <div className="stack">
            <Field label="Nombre" required><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={120} /></Field>
            <Field label="Descripción"><Input value={edit.description || ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={300} /></Field>
            <Field label="Precio sugerido"><Input type="number" min="0" step="0.01" value={edit.default_price} onChange={(e) => setEdit({ ...edit, default_price: e.target.value })} /></Field>
            <Check label="Activo" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />
            {error && <Alert tone="error">{error}</Alert>}
          </div>
        )}
      </Modal>
    </Card>
  );
}

export default function Settings() {
  const [tab, setTab] = useState('negocio');
  return (
    <>
      <PageHeader title="Configuración" subtitle="Datos del negocio, impuestos y catálogo de servicios." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'negocio', label: 'Negocio' }, { value: 'servicios', label: 'Servicios' }]} />
      {tab === 'negocio' ? <BusinessSettings /> : <Services />}
    </>
  );
}
