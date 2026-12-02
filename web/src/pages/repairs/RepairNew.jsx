import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CloudUpload, Save } from 'lucide-react';
import { useAuth } from '../../auth';
import { get, newKey } from '../../lib/api';
import { useApi, useOnline } from '../../lib/hooks';
import { EQUIPMENT_TYPE } from '../../lib/labels';
import { submitOrQueue } from '../../pwa/outbox';
import {
  Alert, Button, Card, Check, Field, Input, PageHeader, Segmented, Select, Textarea, fieldErrors, useToast,
} from '../../components/ui';
import CustomerPicker, { CustomerFields, EMPTY_CUSTOMER, customerPayload } from '../../components/CustomerPicker';
import PaymentFields, { EMPTY_PAYMENT, toApiPayment } from '../../components/PaymentFields';

const EMPTY_EQ = { equipment_type: 'laptop', brand: '', model: '', serial_number: '', description: '' };
const clean = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v.trim() || null : v]));

export default function RepairNew() {
  const { can, user } = useAuth();
  const online = useOnline();
  const navigate = useNavigate();
  const toast = useToast();
  const techs = useApi(online ? '/users/technicians' : null);
  const [customerMode, setCustomerMode] = useState('existing');
  const [customer, setCustomer] = useState(null);
  const [newCustomer, setNewCustomer] = useState(EMPTY_CUSTOMER);
  const [equipmentList, setEquipmentList] = useState([]);
  const [equipmentId, setEquipmentId] = useState('');
  const [eq, setEq] = useState(EMPTY_EQ);
  const [f, setF] = useState({ reported_problem: '', accessories: '', observations: '', technician_id: '', estimated_cost: '', estimated_delivery: '' });
  const [withAdvance, setWithAdvance] = useState(false);
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [payment, setPayment] = useState(EMPTY_PAYMENT);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef(newKey());

  useEffect(() => {
    setEquipmentId('');
    if (customer && online) get(`/customers/${customer.id}/equipment`).then(setEquipmentList).catch(() => setEquipmentList([]));
    else setEquipmentList([]);
  }, [customer, online]);

  const mode = online ? customerMode : 'new'; // sin conexión solo se registran clientes nuevos
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setE = (k) => (e) => setEq({ ...eq, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setErrors({});
    const body = {
      ...(mode === 'existing' ? { customer_id: customer?.id } : { customer: customerPayload(newCustomer) }),
      ...(equipmentId ? { equipment_id: Number(equipmentId) } : { equipment: clean(eq) }),
      reported_problem: f.reported_problem,
      accessories: f.accessories || null,
      observations: f.observations || null,
      technician_id: f.technician_id ? Number(f.technician_id) : null,
      estimated_cost: f.estimated_cost === '' ? null : Number(f.estimated_cost),
      estimated_delivery: f.estimated_delivery || null,
    };
    if (withAdvance) {
      const p = toApiPayment(payment, advanceAmount);
      body.advance = { method: p.method, amount: Number(advanceAmount), amount_received: p.method === 'cash' ? p.amount : undefined, reference: p.reference, card_last4: p.card_last4 };
    }
    setBusy(true);
    try {
      const res = await submitOrQueue('/repairs', body, {
        kind: 'repair', userId: user.id, idempotencyKey: keyRef.current,
        label: `${eq.brand || EQUIPMENT_TYPE[eq.equipment_type]} — ${f.reported_problem.slice(0, 50)}`,
      });
      if (res.queued) {
        toast('Sin conexión: la reparación quedó pendiente y se registrará al reconectar.');
        navigate('/reparaciones');
        return;
      }
      toast(`Reparación ${res.data.folio} registrada.`);
      navigate(`/reparaciones/${res.data.id}?nueva=1`);
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const customerOk = mode === 'existing' ? Boolean(customer) : newCustomer.first_name.trim().length > 0;
  const valid = customerOk && f.reported_problem.trim() && (!withAdvance || Number(advanceAmount) > 0);

  return (
    <>
      <PageHeader crumbs={[{ label: 'Reparaciones', to: '/reparaciones' }, { label: 'Nueva' }]} title="Recepción de equipo" subtitle="Registra el cliente, el equipo y la falla reportada." />
      {!online && <div style={{ marginBottom: 12 }}><Alert tone="warn">Sin conexión: registra al cliente como nuevo. La recepción (y su anticipo) quedará pendiente hasta que el servidor la valide.</Alert></div>}
      <form onSubmit={submit} className="grid sidebar-right" noValidate>
        <div className="stack">
          <Card title="Cliente" actions={can('customers.manage') && (
            <Segmented label="Cliente" value={mode} onChange={setCustomerMode}
              options={[...(online ? [{ value: 'existing', label: 'Existente' }] : []), { value: 'new', label: 'Nuevo' }]}
            />
          )}
          >
            {mode === 'existing'
              ? <CustomerPicker value={customer} onChange={setCustomer} label="Buscar cliente" />
              : <CustomerFields value={newCustomer} onChange={setNewCustomer} errors={Object.fromEntries(Object.entries(errors).map(([k, v]) => [k.replace('customer.', ''), v]))} />}
          </Card>
          <Card title="Equipo">
            <div className="stack">
              {equipmentList.length > 0 && (
                <Field label="Equipos registrados del cliente">
                  <Select value={equipmentId} onChange={(e) => setEquipmentId(e.target.value)}>
                    <option value="">Registrar un equipo nuevo</option>
                    {equipmentList.map((x) => <option key={x.id} value={x.id}>{[EQUIPMENT_TYPE[x.equipment_type], x.brand, x.model, x.serial_number && `S/N ${x.serial_number}`].filter(Boolean).join(' · ')}</option>)}
                  </Select>
                </Field>
              )}
              {!equipmentId && (
                <div className="form-grid">
                  <Field label="Tipo de equipo" required>
                    <Select value={eq.equipment_type} onChange={setE('equipment_type')}>
                      {Object.entries(EQUIPMENT_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </Select>
                  </Field>
                  <Field label="Marca"><Input value={eq.brand} onChange={setE('brand')} maxLength={80} /></Field>
                  <Field label="Modelo"><Input value={eq.model} onChange={setE('model')} maxLength={120} /></Field>
                  <Field label="Número de serie"><Input value={eq.serial_number} onChange={setE('serial_number')} maxLength={80} /></Field>
                  <Field label="Descripción / estado físico" className="full" help="Golpes, rayones, color…"><Input value={eq.description} onChange={setE('description')} maxLength={500} /></Field>
                </div>
              )}
              <Field label="Accesorios recibidos" help="Cargador, funda, batería, mouse…"><Input value={f.accessories} onChange={set('accessories')} maxLength={500} /></Field>
            </div>
          </Card>
          <Card title="Servicio">
            <div className="stack">
              <Field label="Problema reportado por el cliente" required error={errors.reported_problem}>
                <Textarea value={f.reported_problem} onChange={set('reported_problem')} maxLength={2000} rows={3} />
              </Field>
              <Field label="Observaciones de recepción"><Textarea value={f.observations} onChange={set('observations')} maxLength={2000} rows={2} /></Field>
            </div>
          </Card>
        </div>
        <div className="stack cart-sticky">
          <Card title="Asignación">
            <div className="stack">
              <Field label="Técnico">
                <Select value={f.technician_id} onChange={set('technician_id')} disabled={!online}>
                  <option value="">Sin asignar</option>
                  {(techs.data || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
              <Field label="Costo estimado"><Input type="number" min="0" step="0.01" value={f.estimated_cost} onChange={set('estimated_cost')} /></Field>
              <Field label="Entrega estimada"><Input type="date" value={f.estimated_delivery} onChange={set('estimated_delivery')} /></Field>
            </div>
          </Card>
          {can('repairs.charge') && (
            <Card title="Anticipo">
              <div className="stack">
                <Check label="Registrar anticipo" checked={withAdvance} onChange={(e) => setWithAdvance(e.target.checked)} />
                {withAdvance && (
                  <>
                    <Field label="Monto del anticipo" required><Input type="number" min="0" step="0.01" value={advanceAmount} onChange={(e) => setAdvanceAmount(e.target.value)} /></Field>
                    <PaymentFields value={payment} onChange={setPayment} amount={advanceAmount || '0'} />
                  </>
                )}
              </div>
            </Card>
          )}
          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!valid} icon={online ? Save : CloudUpload}>
            {online ? 'Registrar reparación' : 'Guardar para sincronizar'}
          </Button>
        </div>
      </form>
    </>
  );
}
