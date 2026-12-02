import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Ban, Printer } from 'lucide-react';
import { useAuth } from '../../auth';
import { post, openPdf } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { money, dateTime } from '../../lib/format';
import { PAYMENT_METHOD } from '../../lib/labels';
import {
  Alert, Badge, Button, Card, ConfirmDialog, ErrorState, PageHeader, Spinner, Table, useToast,
} from '../../components/ui';

export default function SaleDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data: s, error, loading, reload } = useApi(`/sales/${id}`);
  const [cancel, setCancel] = useState(false);
  const [requestCancel, setRequestCancel] = useState(false);
  if (loading && !s) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!s) return null;
  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Ventas', to: '/ventas' }, { label: s.folio }]}
        title={`Venta ${s.folio}`}
        subtitle={`${dateTime(s.created_at)} · Atendió ${s.user_name}`}
        actions={(
          <>
            <Button icon={Printer} onClick={() => openPdf(`/sales/${s.id}/ticket.pdf`).catch((e) => toast(e.message, 'error'))}>Ticket</Button>
            {can('sales.cancel') && s.status === 'completed' && <Button variant="danger" icon={Ban} onClick={() => setCancel(true)}>Cancelar venta</Button>}
            {!can('sales.cancel') && can('approvals.request') && s.status === 'completed' && <Button icon={Ban} onClick={() => setRequestCancel(true)}>Solicitar cancelación</Button>}
          </>
        )}
      />
      {s.status === 'cancelled' && (
        <div style={{ marginBottom: 16 }}>
          <Alert tone="error">Cancelada el {dateTime(s.cancelled_at)} por {s.cancelled_by_name}. Motivo: {s.cancel_reason}</Alert>
        </div>
      )}
      <div className="grid sidebar-right">
        <Card title="Productos" flush>
          <Table
            rows={s.items}
            columns={[
              { key: 'p', label: 'Producto', render: (i) => <><Link to={`/inventario/${i.product_id}`}>{i.product_name}</Link><div className="small muted mono">{i.sku}{i.serials.length > 0 && ` · S/N ${i.serials.join(', ')}`}</div></> },
              { key: 'q', label: 'Cant.', num: true, render: (i) => i.quantity },
              { key: 'u', label: 'Precio', num: true, render: (i) => money(i.unit_price) },
              { key: 't', label: 'Importe', num: true, render: (i) => <span className="strong">{money(i.line_total)}</span> },
            ]}
          />
        </Card>
        <div className="stack">
          <Card title="Resumen" actions={s.status === 'cancelled' ? <Badge tone="danger">Cancelada</Badge> : <Badge tone="accent">Completada</Badge>}>
            <dl className="kv" style={{ marginBottom: 14 }}>
              <dt>Cliente</dt><dd>{s.customer_id ? <Link to={`/clientes/${s.customer_id}`}>{s.customer_name}</Link> : s.customer_name}</dd>
            </dl>
            <div className="totals">
              <div className="line"><span>Subtotal</span><span>{money(s.subtotal)}</span></div>
              {Number(s.discount) > 0 && <div className="line"><span>Descuento</span><span>−{money(s.discount)}</span></div>}
              <div className="line muted"><span>IVA</span><span>{money(s.tax)}</span></div>
              <div className="line grand"><span>Total</span><span>{money(s.total)}</span></div>
            </div>
          </Card>
          <Card title="Pagos">
            <div className="totals">
              {s.payments.map((p, i) => (
                <div key={i} className="line"><span>{PAYMENT_METHOD[p.method]}{p.card_last4 && ` ****${p.card_last4}`}{p.reference && <span className="muted small"> · {p.reference}</span>}</span><span>{money(p.amount)}</span></div>
              ))}
              <div className="line muted"><span>Recibido</span><span>{money(s.amount_received)}</span></div>
              <div className="line"><span>Cambio</span><span>{money(s.change_given)}</span></div>
            </div>
          </Card>
        </div>
      </div>
      <ConfirmDialog
        open={requestCancel}
        requireReason
        title={`Solicitar cancelación de ${s.folio}`}
        message="Un administrador recibirá la solicitud y decidirá si autoriza la cancelación. Recibirás una notificación con la respuesta."
        confirmLabel="Enviar solicitud"
        onClose={() => setRequestCancel(false)}
        onConfirm={async (reason) => { await post('/approvals', { kind: 'sale_cancel', sale_id: s.id, reason }); toast('Solicitud enviada para autorización.'); }}
      />
      <ConfirmDialog
        open={cancel}
        danger
        requireReason
        title={`Cancelar venta ${s.folio}`}
        message="Las existencias de los productos regresarán al inventario y la venta dejará de contar en los ingresos. Esta acción queda registrada en la bitácora."
        confirmLabel="Cancelar venta"
        onClose={() => setCancel(false)}
        onConfirm={async (reason) => { await post(`/sales/${s.id}/cancel`, { reason, confirm: true }); toast('Venta cancelada.'); reload(); }}
      />
    </>
  );
}
