import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Undo2, X } from 'lucide-react';
import { post, qs } from '../lib/api';
import { useApi } from '../lib/hooks';
import { money, dateTime, relative } from '../lib/format';
import {
  Badge, Button, Card, ConfirmDialog, Empty, ErrorState, PageHeader, Pager, Spinner, Tabs, useToast,
} from '../components/ui';

const KIND = { sale_cancel: 'Cancelación de venta', inventory_adjustment: 'Ajuste de inventario' };
const STATUS = {
  pending: { label: 'Pendiente', tone: 'warn' },
  approved: { label: 'Autorizada', tone: 'accent' },
  rejected: { label: 'Rechazada', tone: 'danger' },
  withdrawn: { label: 'Retirada', tone: 'outline' },
};

export default function Approvals() {
  const toast = useToast();
  const [tab, setTab] = useState('pending');
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi(`/approvals${qs({ status: tab === 'pending' ? 'pending' : undefined, page, pageSize: 20 })}`);
  const [action, setAction] = useState(null);
  const approver = (data?.approverKinds || []).length > 0;

  const rows = (data?.rows || []).filter((r) => tab === 'pending' || r.status !== 'pending');
  return (
    <>
      <PageHeader
        title="Autorizaciones"
        subtitle={approver ? 'Operaciones que el personal solicitó y requieren tu autorización.' : 'Solicitudes que enviaste para autorización.'}
      />
      <Tabs value={tab} onChange={(v) => { setTab(v); setPage(1); }} tabs={[{ value: 'pending', label: 'Pendientes' }, { value: 'history', label: 'Historial' }]} />
      {loading && !data && <Spinner />}
      <ErrorState error={error} onRetry={reload} />
      {data && (
        <div className="stack">
          {rows.length === 0 && <Card><Empty title={tab === 'pending' ? 'No hay solicitudes pendientes' : 'Sin historial'} /></Card>}
          {rows.map((r) => (
            <Card key={r.id}>
              <div className="row between" style={{ alignItems: 'flex-start' }}>
                <div className="stack" style={{ gap: 6 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong className="strong">{KIND[r.kind]}</strong>
                    <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                  </div>
                  {r.kind === 'sale_cancel' ? (
                    <div>Venta <Link to={`/ventas/${r.sale_id}`} className="mono">{r.sale_folio}</Link> por {money(r.sale_total)}</div>
                  ) : (
                    <div>
                      <Link to={`/inventario/${r.product_id}`}>{r.product_name}</Link> <span className="muted mono small">{r.product_sku}</span>
                      <div className="small">
                        Registrado al solicitar: <strong>{r.stock_at_request}</strong> · Contado: <strong>{r.counted_quantity}</strong> ·
                        Diferencia: <strong>{r.counted_quantity - r.stock_at_request > 0 ? '+' : ''}{r.counted_quantity - r.stock_at_request}</strong>
                        {r.status === 'pending' && <span className="muted"> · existencia actual {r.product_stock}</span>}
                      </div>
                    </div>
                  )}
                  <div className="small"><span className="muted">Motivo:</span> {r.reason}</div>
                  <div className="small muted">Solicitó {r.requested_by_name} · {relative(r.requested_at)}</div>
                  {r.status !== 'pending' && r.resolved_by_name && (
                    <div className="small muted">
                      {STATUS[r.status].label} por {r.resolved_by_name} el {dateTime(r.resolved_at)}{r.resolution_note && ` · “${r.resolution_note}”`}
                    </div>
                  )}
                </div>
                {r.status === 'pending' && (
                  <div className="row" style={{ gap: 6 }}>
                    {r.can_resolve && <Button variant="primary" icon={Check} onClick={() => setAction({ type: 'approve', r })}>Autorizar</Button>}
                    {r.can_resolve && <Button variant="danger" icon={X} onClick={() => setAction({ type: 'reject', r })}>Rechazar</Button>}
                    {!r.can_resolve && <Button variant="ghost" icon={Undo2} onClick={() => setAction({ type: 'withdraw', r })}>Retirar</Button>}
                  </div>
                )}
              </div>
            </Card>
          ))}
          <Pager page={page} pageSize={20} total={data.total} onPage={setPage} />
        </div>
      )}
      <ConfirmDialog
        open={Boolean(action)}
        danger={action?.type !== 'approve'}
        requireReason={action?.type === 'reject'}
        title={{ approve: 'Autorizar operación', reject: 'Rechazar solicitud', withdraw: 'Retirar solicitud' }[action?.type] || ''}
        message={action?.type === 'approve'
          ? (action.r.kind === 'sale_cancel'
            ? 'La venta se cancelará y las existencias regresarán al inventario. Queda registrado en la bitácora.'
            : 'La diferencia contada se aplicará como ajuste de inventario. Queda registrado en la bitácora.')
          : action?.type === 'reject' ? 'Indica el motivo; se notificará a quien hizo la solicitud.' : 'La solicitud dejará de estar pendiente.'}
        confirmLabel={{ approve: 'Autorizar', reject: 'Rechazar', withdraw: 'Retirar' }[action?.type]}
        onClose={() => setAction(null)}
        onConfirm={async (reason) => {
          const { type, r } = action;
          if (type === 'approve') await post(`/approvals/${r.id}/approve`, {});
          if (type === 'reject') await post(`/approvals/${r.id}/reject`, { note: reason });
          if (type === 'withdraw') await post(`/approvals/${r.id}/withdraw`, {});
          toast('Listo.');
          reload();
        }}
      />
    </>
  );
}
