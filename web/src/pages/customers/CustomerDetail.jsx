import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Laptop, Pencil, Plus, Wrench } from 'lucide-react';
import { useAuth } from '../../auth';
import { patch, post } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { money, dateTime, fullName, date } from '../../lib/format';
import { EQUIPMENT_TYPE } from '../../lib/labels';
import {
  Alert, Badge, Button, Card, Empty, ErrorState, Field, Input, LinkButton, Modal, PageHeader, Select, Spinner, Stat, Table, Tabs,
  fieldErrors, useToast,
} from '../../components/ui';
import { CustomerFields, customerPayload } from '../../components/CustomerPicker';
import { RepairStatus } from '../repairs/Repairs';

function EquipmentModal({ open, customerId, equipment, onClose, onSaved }) {
  const [e, setE] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setError(null); setE(equipment || { equipment_type: 'laptop', brand: '', model: '', serial_number: '', description: '' }); }
  }, [open, equipment]);
  const set = (k) => (ev) => setE({ ...e, [k]: ev.target.value });
  const save = async () => {
    setBusy(true);
    const body = Object.fromEntries(['equipment_type', 'brand', 'model', 'serial_number', 'description'].map((k) => [k, (e[k] || '').trim?.() || e[k] || null]));
    try {
      if (equipment) await patch(`/customers/${customerId}/equipment/${equipment.id}`, body);
      else await post(`/customers/${customerId}/equipment`, body);
      onSaved();
      onClose();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} title={equipment ? 'Editar equipo' : 'Registrar equipo'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} onClick={save}>Guardar</Button></>}
    >
      <div className="form-grid">
        <Field label="Tipo" required>
          <Select value={e.equipment_type || 'laptop'} onChange={set('equipment_type')}>
            {Object.entries(EQUIPMENT_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Marca"><Input value={e.brand || ''} onChange={set('brand')} maxLength={80} /></Field>
        <Field label="Modelo"><Input value={e.model || ''} onChange={set('model')} maxLength={120} /></Field>
        <Field label="Número de serie"><Input value={e.serial_number || ''} onChange={set('serial_number')} maxLength={80} /></Field>
        <Field label="Descripción" className="full"><Input value={e.description || ''} onChange={set('description')} maxLength={500} /></Field>
      </div>
      {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
    </Modal>
  );
}

export default function CustomerDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { data: c, error, loading, reload } = useApi(`/customers/${id}`);
  const [tab, setTab] = useState('reparaciones');
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [eqModal, setEqModal] = useState(null);

  if (loading && !c) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!c) return null;

  const save = async () => {
    setBusy(true);
    try {
      await patch(`/customers/${c.id}`, customerPayload(form));
      toast('Cliente actualizado.');
      setEdit(false);
      reload();
    } catch (err) { setErrors(fieldErrors(err)); toast(err.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Clientes', to: '/clientes' }, { label: fullName(c.first_name, c.last_name) }]}
        title={fullName(c.first_name, c.last_name)}
        subtitle={`Cliente desde ${date(c.created_at)}`}
        actions={(
          <>
            {can('repairs.create') && <LinkButton to="/reparaciones/nueva" icon={Wrench}>Nueva reparación</LinkButton>}
            {can('customers.manage') && <Button variant="primary" icon={Pencil} onClick={() => { setForm({ first_name: c.first_name, last_name: c.last_name, phone: c.phone || '', email: c.email || '', address: c.address || '', rfc: c.rfc || '', notes: c.notes || '' }); setErrors({}); setEdit(true); }}>Editar</Button>}
          </>
        )}
      />
      <div className="grid cols-3" style={{ marginBottom: 16 }}>
        <Stat label="Total en compras" value={money(c.summary.total_purchased)} hint={`${c.sales.length} compra(s)`} />
        <Stat label="Pagado en reparaciones" value={money(c.summary.total_repair_payments)} hint={`${c.repairs.length} reparación(es)`} />
        <Stat label="Saldo pendiente" value={money(c.summary.pending_balance)} tone={Number(c.summary.pending_balance) > 0 ? 'warn' : ''} />
      </div>
      <div className="grid sidebar-right">
        <div>
          <Tabs value={tab} onChange={setTab} tabs={[
            { value: 'reparaciones', label: 'Reparaciones', count: c.repairs.length },
            { value: 'compras', label: 'Compras', count: c.sales.length },
            { value: 'equipos', label: 'Equipos', count: c.equipment.length },
          ]}
          />
          {tab === 'reparaciones' && (
            <Card flush>
              <Table rows={c.repairs} onRowClick={(r) => navigate(`/reparaciones/${r.id}`)} empty={<Empty title="Sin reparaciones" />}
                columns={[
                  { key: 'f', label: 'Folio', render: (r) => <span className="mono strong">{r.folio}</span> },
                  { key: 'e', label: 'Equipo', render: (r) => [EQUIPMENT_TYPE[r.equipment_type], r.brand, r.model].filter(Boolean).join(' ') },
                  { key: 's', label: 'Estado', render: (r) => <RepairStatus status={r.status} /> },
                  { key: 'd', label: 'Fecha', render: (r) => dateTime(r.created_at) },
                  { key: 't', label: 'Total', num: true, render: (r) => money(r.total) },
                  { key: 'b', label: 'Saldo', num: true, render: (r) => (Number(r.balance) > 0 ? <span className="strong">{money(r.balance)}</span> : '—') },
                ]}
              />
            </Card>
          )}
          {tab === 'compras' && (
            <Card flush>
              <Table rows={c.sales} onRowClick={(r) => navigate(`/ventas/${r.id}`)} empty={<Empty title="Sin compras registradas" />}
                columns={[
                  { key: 'f', label: 'Folio', render: (r) => <span className="mono strong">{r.folio}</span> },
                  { key: 'd', label: 'Fecha', render: (r) => dateTime(r.created_at) },
                  { key: 'u', label: 'Vendió', render: (r) => r.user_name },
                  { key: 's', label: 'Estado', render: (r) => (r.status === 'cancelled' ? <Badge tone="danger">Cancelada</Badge> : <Badge tone="accent">Completada</Badge>) },
                  { key: 't', label: 'Total', num: true, render: (r) => money(r.total) },
                ]}
              />
            </Card>
          )}
          {tab === 'equipos' && (
            <Card flush actions={can('customers.manage') && <Button size="sm" icon={Plus} onClick={() => setEqModal({})}>Registrar equipo</Button>} title="Equipos registrados">
              <Table rows={c.equipment} empty={<Empty icon={Laptop} title="Sin equipos" />}
                columns={[
                  { key: 't', label: 'Tipo', render: (e) => EQUIPMENT_TYPE[e.equipment_type] },
                  { key: 'm', label: 'Marca / modelo', render: (e) => [e.brand, e.model].filter(Boolean).join(' ') || '—' },
                  { key: 's', label: 'Serie', render: (e) => <span className="mono">{e.serial_number || '—'}</span> },
                  { key: 'd', label: 'Descripción', render: (e) => e.description || '—' },
                  ...(can('customers.manage') ? [{ key: 'x', label: '', render: (e) => <Button size="sm" variant="ghost" icon={Pencil} aria-label="Editar equipo" onClick={() => setEqModal({ equipment: e })} /> }] : []),
                ]}
              />
            </Card>
          )}
        </div>
        <Card title="Datos de contacto">
          <dl className="kv">
            <dt>Teléfono</dt><dd>{c.phone || '—'}</dd>
            <dt>Correo</dt><dd>{c.email || '—'}</dd>
            <dt>Dirección</dt><dd>{c.address || '—'}</dd>
            <dt>RFC</dt><dd>{c.rfc || '—'}</dd>
          </dl>
          {c.notes && <><div className="divider" /><p style={{ whiteSpace: 'pre-wrap' }}>{c.notes}</p></>}
        </Card>
      </div>
      <Modal open={edit} wide title="Editar cliente" onClose={() => setEdit(false)}
        footer={<><Button onClick={() => setEdit(false)}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!form?.first_name?.trim()} onClick={save}>Guardar</Button></>}
      >
        {form && <CustomerFields value={form} onChange={setForm} errors={errors} />}
      </Modal>
      <EquipmentModal open={Boolean(eqModal)} customerId={c.id} equipment={eqModal?.equipment} onClose={() => setEqModal(null)} onSaved={reload} />
    </>
  );
}

