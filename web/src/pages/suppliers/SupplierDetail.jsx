import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Pencil, PackagePlus } from 'lucide-react';
import { useAuth } from '../../auth';
import { useApi } from '../../lib/hooks';
import { money, dateTime } from '../../lib/format';
import { PURCHASE_STATUS } from '../../lib/labels';
import {
  Badge, Button, Card, Empty, ErrorState, LinkButton, PageHeader, Spinner, Stat, Table, Tabs,
} from '../../components/ui';
import { SupplierForm } from './Suppliers';
import { StockBadge } from '../inventory/Products';

export const purchaseTone = { pending: 'warn', received: 'accent', cancelled: 'danger' };

export default function SupplierDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data: s, error, loading, reload } = useApi(`/suppliers/${id}`);
  const [tab, setTab] = useState('productos');
  const [edit, setEdit] = useState(false);
  if (loading && !s) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!s) return null;
  const showPurchases = can('purchases.manage') || can('reports.financial');
  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Proveedores', to: '/proveedores' }, { label: s.business_name }]}
        title={s.business_name}
        subtitle={[s.rfc, s.contact_name].filter(Boolean).join(' · ')}
        actions={(
          <>
            {can('purchases.manage') && <LinkButton to={`/compras/nueva?proveedor=${s.id}`} icon={PackagePlus}>Registrar entrada</LinkButton>}
            {can('suppliers.manage') && <Button variant="primary" icon={Pencil} onClick={() => setEdit(true)}>Editar</Button>}
          </>
        )}
      />
      <div className="grid sidebar-right">
        <div>
          {showPurchases && (
            <div className="grid cols-2" style={{ marginBottom: 16 }}>
              <Stat label="Total comprado" value={money(s.summary.total_purchased)} />
              <Stat label="Compras pendientes de recibir" value={s.summary.pending_orders} tone={s.summary.pending_orders > 0 ? 'warn' : ''} />
            </div>
          )}
          <Tabs value={tab} onChange={setTab} tabs={[
            { value: 'productos', label: 'Productos suministrados', count: s.products.length },
            ...(showPurchases ? [{ value: 'compras', label: 'Historial de compras', count: s.purchases.length }] : []),
          ]}
          />
          {tab === 'productos' && (
            <Card flush>
              <Table rows={s.products} onRowClick={(p) => navigate(`/inventario/${p.id}`)} empty={<Empty title="Sin productos asociados" />}
                columns={[
                  { key: 'n', label: 'Producto', render: (p) => <><div className="strong">{p.name}</div><div className="small muted mono">{p.sku}</div></> },
                  ...(s.products[0]?.cost_price !== undefined ? [{ key: 'c', label: 'Costo', num: true, render: (p) => money(p.cost_price) }] : []),
                  { key: 'p', label: 'Venta', num: true, render: (p) => money(p.sale_price) },
                  { key: 's', label: 'Existencia', num: true, render: (p) => <StockBadge stock={p.stock} min={p.min_stock} /> },
                ]}
              />
            </Card>
          )}
          {tab === 'compras' && (
            <Card flush>
              <Table rows={s.purchases} onRowClick={(p) => navigate(`/compras/${p.id}`)} empty={<Empty title="Sin compras" />}
                columns={[
                  { key: 'f', label: 'Folio', render: (p) => <span className="mono strong">{p.folio}</span> },
                  { key: 'd', label: 'Fecha', render: (p) => dateTime(p.created_at) },
                  { key: 'i', label: 'Factura', render: (p) => p.invoice_ref || '—' },
                  { key: 'n', label: 'Partidas', num: true, render: (p) => p.items },
                  { key: 's', label: 'Estado', render: (p) => <Badge tone={purchaseTone[p.status]}>{PURCHASE_STATUS[p.status]}</Badge> },
                  { key: 't', label: 'Total', num: true, render: (p) => money(p.total) },
                ]}
              />
            </Card>
          )}
        </div>
        <Card title="Datos del proveedor" actions={s.active ? <Badge tone="accent">Activo</Badge> : <Badge>Inactivo</Badge>}>
          <dl className="kv">
            <dt>RFC</dt><dd className="mono">{s.rfc || '—'}</dd>
            <dt>Contacto</dt><dd>{s.contact_name || '—'}</dd>
            <dt>Teléfono</dt><dd>{s.phone || '—'}</dd>
            <dt>Correo</dt><dd>{s.email || '—'}</dd>
            <dt>Dirección</dt><dd>{s.address || '—'}</dd>
          </dl>
          {s.notes && <><div className="divider" /><p style={{ whiteSpace: 'pre-wrap' }}>{s.notes}</p></>}
        </Card>
      </div>
      <SupplierForm open={edit} supplier={s} onClose={() => setEdit(false)} onSaved={reload} />
    </>
  );
}
