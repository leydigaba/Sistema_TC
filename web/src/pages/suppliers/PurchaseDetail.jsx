import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Ban, PackageCheck } from 'lucide-react';
import { post } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { money, dateTime } from '../../lib/format';
import { PURCHASE_STATUS } from '../../lib/labels';
import {
  Alert, Badge, Button, Card, ConfirmDialog, ErrorState, Field, Modal, PageHeader, Spinner, Table, Textarea, useToast,
} from '../../components/ui';
import { purchaseTone } from './SupplierDetail';

export default function PurchaseDetail() {
  const { id } = useParams();
  const toast = useToast();
  const { data: p, error, loading, reload } = useApi(`/purchases/${id}`);
  const [receive, setReceive] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [serials, setSerials] = useState({});
  const [busy, setBusy] = useState(false);
  const [recvError, setRecvError] = useState(null);
  if (loading && !p) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!p) return null;

  const serialItems = p.items.filter((i) => i.track_serial);
  const doReceive = async () => {
    setBusy(true);
    setRecvError(null);
    try {
      const body = {};
      if (serialItems.length) {
        body.serials = Object.fromEntries(serialItems.map((i) => [String(i.id), (serials[i.id] ?? i.serials.join('\n')).split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)]));
      }
      await post(`/purchases/${p.id}/receive`, body);
      toast('Recepción confirmada: existencias actualizadas.');
      setReceive(false);
      reload();
    } catch (err) { setRecvError(err.message); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Compras', to: '/compras' }, { label: p.folio }]}
        title={<span className="row" style={{ gap: 12 }}>Compra {p.folio} <Badge tone={purchaseTone[p.status]}>{PURCHASE_STATUS[p.status]}</Badge></span>}
        subtitle={`${dateTime(p.created_at)} · Registró ${p.created_by_name}`}
        actions={p.status === 'pending' && (
          <>
            <Button variant="danger" icon={Ban} onClick={() => setCancel(true)}>Cancelar</Button>
            <Button variant="primary" icon={PackageCheck} onClick={() => setReceive(true)}>Confirmar recepción</Button>
          </>
        )}
      />
      <div className="grid sidebar-right">
        <Card title="Partidas" flush>
          <Table rows={p.items}
            columns={[
              { key: 'n', label: 'Producto', render: (i) => <><Link to={`/inventario/${i.product_id}`}>{i.name}</Link><div className="small muted mono">{i.sku}{i.serials.length > 0 && ` · S/N ${i.serials.join(', ')}`}</div></> },
              { key: 'q', label: 'Cantidad', num: true, render: (i) => i.quantity },
              { key: 'c', label: 'Costo', num: true, render: (i) => money(i.unit_cost) },
              { key: 't', label: 'Importe', num: true, render: (i) => <span className="strong">{money(i.line_total)}</span> },
            ]}
          />
          <div className="pager"><span /><span>Total: <strong className="strong">{money(p.total)}</strong></span></div>
        </Card>
        <Card title="Datos">
          <dl className="kv">
            <dt>Proveedor</dt><dd><Link to={`/proveedores/${p.supplier_id}`}>{p.supplier}</Link></dd>
            <dt>Factura</dt><dd>{p.invoice_ref || '—'}</dd>
            <dt>Recibida</dt><dd>{p.received_at ? `${dateTime(p.received_at)} · ${p.received_by_name}` : '—'}</dd>
          </dl>
          {p.notes && <><div className="divider" /><p style={{ whiteSpace: 'pre-wrap' }}>{p.notes}</p></>}
        </Card>
      </div>
      <Modal open={receive} title="Confirmar recepción" subtitle="Las existencias de cada producto aumentarán y se actualizará su costo de compra." onClose={() => setReceive(false)}
        footer={<><Button onClick={() => setReceive(false)}>Volver</Button><Button variant="primary" loading={busy} onClick={doReceive}>Confirmar recepción</Button></>}
      >
        <div className="stack">
          {serialItems.map((i) => (
            <Field key={i.id} label={`Números de serie · ${i.name} (${i.quantity})`} help="Uno por línea">
              <Textarea rows={3} value={serials[i.id] ?? i.serials.join('\n')} onChange={(e) => setSerials({ ...serials, [i.id]: e.target.value })} />
            </Field>
          ))}
          {!serialItems.length && <p>Se recibirán {p.items.reduce((a, i) => a + i.quantity, 0)} unidad(es) en {p.items.length} partida(s).</p>}
          {recvError && <Alert tone="error">{recvError}</Alert>}
        </div>
      </Modal>
      <ConfirmDialog open={cancel} danger requireReason title={`Cancelar compra ${p.folio}`} message="La compra pendiente se marcará como cancelada. No afecta existencias."
        confirmLabel="Cancelar compra" onClose={() => setCancel(false)}
        onConfirm={async (reason) => { await post(`/purchases/${p.id}/cancel`, { reason }); toast('Compra cancelada.'); reload(); }}
      />
    </>
  );
}
