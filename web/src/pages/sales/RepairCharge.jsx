import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Printer, Search } from 'lucide-react';
import { get, newKey, openPdf } from '../../lib/api';
import { submitOrQueue } from '../../pwa/outbox';
import { useAuth } from '../../auth';
import { useOnline } from '../../lib/hooks';
import { money, cents, fullName, dateTime } from '../../lib/format';
import { REPAIR_STATUS, REPAIR_TONE, EQUIPMENT_TYPE, PAYMENT_METHOD } from '../../lib/labels';
import {
  Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Segmented, Table, useToast,
} from '../../components/ui';
import PaymentFields, { EMPTY_PAYMENT, paymentCovers, toApiPayment } from '../../components/PaymentFields';

/** Cobro de reparación: buscar por folio, revisar conceptos y anticipos, registrar pago. */
export default function RepairCharge() {
  const [params] = useSearchParams();
  const { user } = useAuth();
  const online = useOnline();
  const toast = useToast();
  const [folio, setFolio] = useState(params.get('folio') || '');
  const [repair, setRepair] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [kind, setKind] = useState('payment');
  const [amount, setAmount] = useState('');
  const [payment, setPayment] = useState(EMPTY_PAYMENT);
  const [busy, setBusy] = useState(false);
  const [payError, setPayError] = useState(null);
  const [done, setDone] = useState(null);
  const keyRef = useRef(newKey());

  const load = async (f = folio) => {
    if (!f.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const r = await get(`/repairs/by-folio/${encodeURIComponent(f.trim().toUpperCase())}`);
      setRepair(r);
      const bal = Math.max(Number(r.balance), 0);
      setKind(bal > 0 && r.total > 0 ? 'payment' : 'advance');
      setAmount(bal > 0 ? bal.toFixed(2) : '');
      setPayment(EMPTY_PAYMENT);
      keyRef.current = newKey();
    } catch (err) {
      setRepair(null);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { if (params.get('folio')) load(params.get('folio')); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const balance = repair ? Number(repair.balance) : 0;
  const closed = repair && ['delivered', 'cancelled'].includes(repair.status);
  const amountOk = cents(amount) > 0 && (kind === 'advance' || cents(amount) <= cents(balance));

  const pay = async () => {
    setBusy(true);
    setPayError(null);
    try {
      const p = toApiPayment(payment, amount);
      const res = await submitOrQueue(`/repairs/${repair.id}/payments`, {
        kind, method: p.method, amount: Number(amount), amount_received: p.method === 'cash' ? p.amount : undefined,
        reference: p.reference, card_last4: p.card_last4,
      }, {
        kind: 'repair_payment', userId: user.id, idempotencyKey: keyRef.current,
        label: `${kind === 'advance' ? 'Anticipo' : 'Pago'} de ${money(amount)} a ${repair.folio}`,
      });
      keyRef.current = newKey();
      if (res.queued) {
        setDone({ queued: true, amount });
      } else {
        setDone(res.data);
        await load(repair.folio);
      }
    } catch (err) {
      setPayError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Cobro de reparación" subtitle="Busca la reparación por folio para registrar anticipos o pagos." actions={<Link className="btn" to="/ventas/nueva">¿Vender productos?</Link>} />
      <Card>
        <form className="row" style={{ flexWrap: 'nowrap' }} onSubmit={(e) => { e.preventDefault(); load(); }}>
          <Input placeholder="Folio, ej. R-000123" value={folio} onChange={(e) => setFolio(e.target.value)} autoFocus aria-label="Folio de reparación" style={{ textTransform: 'uppercase' }} />
          <Button type="submit" variant="primary" icon={Search} loading={loading}>Buscar</Button>
        </form>
        {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
      </Card>

      {repair && (
        <div className="grid sidebar-right" style={{ marginTop: 16 }}>
          <div className="stack">
            <Card title={<span>Reparación <Link to={`/reparaciones/${repair.id}`}>{repair.folio}</Link></span>} actions={<Badge tone={REPAIR_TONE[repair.status]}>{REPAIR_STATUS[repair.status]}</Badge>}>
              <div className="grid cols-2">
                <dl className="kv">
                  <dt>Cliente</dt><dd><Link to={`/clientes/${repair.customer_id}`}>{fullName(repair.customer_first_name, repair.customer_last_name)}</Link></dd>
                  <dt>Teléfono</dt><dd>{repair.customer_phone || '—'}</dd>
                  <dt>Recepción</dt><dd>{dateTime(repair.created_at)}</dd>
                </dl>
                <dl className="kv">
                  <dt>Equipo</dt><dd>{[EQUIPMENT_TYPE[repair.equipment_type], repair.brand, repair.model].filter(Boolean).join(' ')}</dd>
                  <dt>Serie</dt><dd className="mono">{repair.serial_number || '—'}</dd>
                  <dt>Técnico</dt><dd>{repair.technician || 'Sin asignar'}</dd>
                </dl>
              </div>
              <div className="divider" />
              <dl className="kv">
                <dt>Falla</dt><dd>{repair.reported_problem}</dd>
                <dt>Diagnóstico</dt><dd>{repair.diagnosis || <span className="muted">Pendiente</span>}</dd>
              </dl>
            </Card>
            <Card title="Conceptos registrados" flush>
              <Table
                rows={repair.items}
                empty={<p className="muted" style={{ padding: 18 }}>Aún no hay conceptos de cobro. Puedes registrar un anticipo.</p>}
                columns={[
                  { key: 'd', label: 'Concepto', render: (i) => <><div className="strong">{i.description}</div><div className="small muted">{i.item_type === 'part' ? `Refacción ${i.sku || ''}` : i.item_type === 'labor' ? 'Mano de obra' : 'Otro cargo'}</div></> },
                  { key: 'q', label: 'Cant.', num: true, render: (i) => i.quantity },
                  { key: 'p', label: 'Precio', num: true, render: (i) => money(i.unit_price) },
                  { key: 't', label: 'Importe', num: true, render: (i) => money(i.line_total) },
                ]}
              />
            </Card>
            <Card title="Anticipos y pagos" flush>
              <Table
                rows={repair.payments}
                empty={<p className="muted" style={{ padding: 18 }}>Sin pagos registrados.</p>}
                columns={[
                  { key: 'f', label: 'Folio', render: (p) => <span className="mono">{p.folio}</span> },
                  { key: 'k', label: 'Tipo', render: (p) => (p.kind === 'advance' ? 'Anticipo' : 'Pago') },
                  { key: 'm', label: 'Método', render: (p) => PAYMENT_METHOD[p.method] },
                  { key: 'd', label: 'Fecha', render: (p) => dateTime(p.created_at) },
                  { key: 'a', label: 'Monto', num: true, render: (p) => (p.status === 'void' ? <s className="muted">{money(p.amount)}</s> : money(p.amount)) },
                  { key: 'r', label: '', render: (p) => <Button size="sm" variant="ghost" icon={Printer} aria-label="Comprobante" onClick={() => openPdf(`/repairs/${repair.id}/payments/${p.id}/receipt.pdf`)} /> },
                ]}
              />
            </Card>
          </div>
          <div className="cart-sticky">
            <Card title="Resumen">
              <div className="totals">
                <div className="line"><span>Mano de obra y servicios</span><span>{money(repair.breakdown.labor)}</span></div>
                <div className="line"><span>Refacciones</span><span>{money(repair.breakdown.parts)}</span></div>
                <div className="line muted"><span>IVA {repair.breakdown.pricesIncludeTax ? 'incluido' : ''}</span><span>{money(repair.breakdown.tax)}</span></div>
                <div className="line strong"><span>Total</span><span>{money(repair.total)}</span></div>
                <div className="line"><span>Anticipos</span><span>−{money(repair.breakdown.advances)}</span></div>
                <div className="line"><span>Otros pagos</span><span>−{money(Math.max(Number(repair.paid) - Number(repair.breakdown.advances), 0))}</span></div>
                <div className="line grand"><span>{balance < 0 ? 'Saldo a favor' : 'Saldo pendiente'}</span><span>{money(Math.abs(balance))}</span></div>
              </div>
              <div className="divider" />
              {closed ? <Alert>La reparación está {REPAIR_STATUS[repair.status].toLowerCase()}; no admite pagos.</Alert> : (
                <div className="stack">
                  <Segmented block label="Tipo de pago" value={kind} onChange={setKind}
                    options={[{ value: 'payment', label: 'Pago de saldo' }, { value: 'advance', label: 'Anticipo' }]}
                  />
                  <Field label="Monto a pagar" required error={cents(amount) > 0 && !amountOk ? 'No puede exceder el saldo pendiente.' : null}>
                    <Input type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); keyRef.current = newKey(); }} />
                  </Field>
                  <PaymentFields value={payment} onChange={(p) => { setPayment(p); keyRef.current = newKey(); }} amount={amount || '0'} />
                  {kind === 'payment' && balance <= 0 && <Alert>No hay saldo pendiente.</Alert>}
                  {!online && <Alert tone="warn">Sin conexión: el pago quedará pendiente y no se considera confirmado hasta que el servidor lo valide.</Alert>}
                  {payError && <Alert tone="error">{payError}</Alert>}
                  <Button variant="primary" size="lg" block loading={busy} disabled={!amountOk || !paymentCovers(payment, amount)} onClick={pay}>
                    Registrar {kind === 'advance' ? 'anticipo' : 'pago'} {cents(amount) > 0 && money(amount)}
                  </Button>
                </div>
              )}
            </Card>
          </div>
        </div>
      )}

      <Modal open={Boolean(done)} title={done?.queued ? 'Pago pendiente de confirmación' : 'Pago registrado'} onClose={() => setDone(null)}
        footer={done?.queued ? <Button variant="primary" onClick={() => setDone(null)}>Entendido</Button> : (
          <>
            <Button icon={Printer} onClick={() => openPdf(`/repairs/${repair.id}/payments/${done.id}/receipt.pdf`).catch((e) => toast(e.message, 'error'))}>Imprimir comprobante</Button>
            <Button variant="primary" onClick={() => setDone(null)}>Listo</Button>
          </>
        )}
      >
        {done?.queued && (
          <Alert tone="warn">
            El pago de {money(done.amount)} se guardó en este dispositivo y se enviará al recuperar la conexión. No está confirmado:
            el comprobante se genera cuando el servidor lo valida.
          </Alert>
        )}
        {done && !done.queued && (
          <div className="stack" style={{ textAlign: 'center', justifyItems: 'center' }}>
            <CheckCircle2 size={48} color="var(--salmon-600)" aria-hidden />
            <div className="strong" style={{ fontSize: '1.3rem' }}>{done.folio}</div>
            <div>Monto: <strong>{money(done.amount)}</strong></div>
            {Number(done.change_given) > 0 && <div style={{ fontSize: '1.15rem' }}>Cambio: <strong>{money(done.change_given)}</strong></div>}
            <div className="muted">Saldo restante: {money(Math.max(Number(done.balance), 0))}</div>
          </div>
        )}
      </Modal>
    </>
  );
}

