import { useState } from 'react';
import { Link } from 'react-router-dom';
import { qs } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { dateTime, isoDay } from '../../lib/format';
import { MOVEMENT_TYPE } from '../../lib/labels';
import {
  Card, Empty, ErrorState, Field, Input, PageHeader, Pager, Select, Spinner, Table,
} from '../../components/ui';
import { referenceLink } from './ProductDetail';

export default function Movements() {
  const [f, setF] = useState({ from: isoDay(-30), to: isoDay(0), type: '' });
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi(`/inventory/movements${qs({ ...f, page, pageSize: 30 })}`);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  return (
    <>
      <PageHeader crumbs={[{ label: 'Inventario', to: '/inventario' }, { label: 'Movimientos' }]} title="Movimientos de inventario" subtitle="Entradas, salidas, ventas, compras, refacciones y ajustes." />
      <div className="filters">
        <Field label="Desde"><Input type="date" value={f.from} onChange={set('from')} /></Field>
        <Field label="Hasta"><Input type="date" value={f.to} onChange={set('to')} /></Field>
        <Field label="Tipo">
          <Select value={f.type} onChange={set('type')}>
            <option value="">Todos</option>
            {Object.entries(MOVEMENT_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
      </div>
      <Card flush>
        {loading && !data && <Spinner />}
        <ErrorState error={error} onRetry={reload} />
        {data && (
          <>
            <Table
              rows={data.rows}
              empty={<Empty title="Sin movimientos en el periodo" />}
              columns={[
                { key: 'date', label: 'Fecha', render: (m) => <span className="nowrap">{dateTime(m.created_at)}</span> },
                { key: 'product', label: 'Producto', render: (m) => <><Link to={`/inventario/${m.product_id}`}>{m.product_name}</Link><div className="small muted mono">{m.sku}</div></> },
                { key: 'type', label: 'Tipo', render: (m) => MOVEMENT_TYPE[m.movement_type] },
                { key: 'qty', label: 'Cantidad', num: true, render: (m) => <span className="strong">{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</span> },
                { key: 'stock', label: 'Existencia', num: true, render: (m) => `${m.stock_before} → ${m.stock_after}` },
                { key: 'ref', label: 'Referencia / motivo', render: referenceLink },
                { key: 'user', label: 'Usuario', render: (m) => m.user_name },
              ]}
            />
            <Pager page={page} pageSize={30} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
