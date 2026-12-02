import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { useAuth } from '../../auth';
import { qs, openPdf } from '../../lib/api';
import { useApi, useDebounced } from '../../lib/hooks';
import { money, dateTime, isoDay } from '../../lib/format';
import { PAYMENT_METHOD } from '../../lib/labels';
import {
  Badge, Button, Card, Empty, ErrorState, Field, Input, PageHeader, Pager, Select, Spinner, Table, Tabs,
} from '../../components/ui';

function SalesTab({ filters }) {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi(`/sales${qs({ ...filters, page, pageSize: 25 })}`);
  return (
    <Card flush>
      {loading && !data && <Spinner />}
      <ErrorState error={error} onRetry={reload} />
      {data && (
        <>
          <div className="pager" style={{ borderBottom: '1px solid var(--line)' }}>
            <span>{data.total} venta(s)</span>
            <span>Total vendido (sin canceladas): <strong className="strong">{money(data.sumTotal)}</strong></span>
          </div>
          <Table
            rows={data.rows}
            onRowClick={(r) => navigate(`/ventas/${r.id}`)}
            empty={<Empty title="Sin ventas en el periodo" />}
            columns={[
              { key: 'folio', label: 'Folio', render: (r) => <span className="mono strong">{r.folio}</span> },
              { key: 'date', label: 'Fecha', render: (r) => dateTime(r.created_at) },
              { key: 'customer', label: 'Cliente', render: (r) => r.customer },
              { key: 'user', label: 'Vendió', render: (r) => r.user_name },
              { key: 'methods', label: 'Pago', render: (r) => (r.methods || '').split(',').filter(Boolean).map((m) => PAYMENT_METHOD[m]).join(', ') },
              { key: 'status', label: 'Estado', render: (r) => (r.status === 'cancelled' ? <Badge tone="danger">Cancelada</Badge> : <Badge tone="accent">Completada</Badge>) },
              { key: 'total', label: 'Total', num: true, render: (r) => <span className="strong">{money(r.total)}</span> },
              { key: 'pdf', label: '', render: (r) => <Button size="sm" variant="ghost" icon={Printer} aria-label="Ticket" onClick={(e) => { e.stopPropagation(); openPdf(`/sales/${r.id}/ticket.pdf`); }} /> },
            ]}
          />
          <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
        </>
      )}
    </Card>
  );
}

function RepairPaymentsTab({ filters }) {
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi(`/repair-payments${qs({ search: filters.search, from: filters.from, to: filters.to, page, pageSize: 25 })}`);
  return (
    <Card flush>
      {loading && !data && <Spinner />}
      <ErrorState error={error} onRetry={reload} />
      {data && (
        <>
          <div className="pager" style={{ borderBottom: '1px solid var(--line)' }}>
            <span>{data.total} cobro(s)</span>
            <span>Total cobrado (sin anulados): <strong className="strong">{money(data.sumTotal)}</strong></span>
          </div>
          <Table
            rows={data.rows}
            empty={<Empty title="Sin cobros en el periodo" />}
            columns={[
              { key: 'folio', label: 'Folio', render: (r) => <span className="mono strong">{r.folio}</span> },
              { key: 'date', label: 'Fecha', render: (r) => dateTime(r.created_at) },
              { key: 'repair', label: 'Reparación', render: (r) => <Link to={`/reparaciones/${r.repair_id}`}>{r.repair_folio}</Link> },
              { key: 'customer', label: 'Cliente', render: (r) => r.customer },
              { key: 'kind', label: 'Tipo', render: (r) => (r.kind === 'advance' ? 'Anticipo' : 'Pago') },
              { key: 'method', label: 'Método', render: (r) => PAYMENT_METHOD[r.method] },
              { key: 'user', label: 'Cobró', render: (r) => r.user_name },
              { key: 'amount', label: 'Monto', num: true, render: (r) => (r.status === 'void' ? <><s className="muted">{money(r.amount)}</s> <Badge tone="danger">Anulado</Badge></> : <span className="strong">{money(r.amount)}</span>) },
              { key: 'pdf', label: '', render: (r) => <Button size="sm" variant="ghost" icon={Printer} aria-label="Comprobante" onClick={() => openPdf(`/repairs/${r.repair_id}/payments/${r.id}/receipt.pdf`)} /> },
            ]}
          />
          <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
        </>
      )}
    </Card>
  );
}

export default function SalesHistory() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'ventas';
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState(isoDay(-30));
  const [to, setTo] = useState(isoDay(0));
  const [status, setStatus] = useState('');
  const debounced = useDebounced(search);
  const filters = { search: debounced, from, to, status };
  const tabs = [{ value: 'ventas', label: 'Ventas de productos' }, ...(can('repairs.charge') ? [{ value: 'reparaciones', label: 'Cobros de reparaciones' }] : [])];
  return (
    <>
      <PageHeader title="Historial de ventas" subtitle={can('sales.view_all') ? 'Operaciones de todo el equipo.' : 'Tus operaciones registradas.'} />
      <Tabs tabs={tabs} value={tab} onChange={(v) => setParams({ tab: v })} />
      <div className="filters">
        <Field label="Buscar" className="grow"><Input placeholder="Folio o cliente" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
        <Field label="Desde"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {tab === 'ventas' && (
          <Field label="Estado">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Todas</option><option value="completed">Completadas</option><option value="cancelled">Canceladas</option>
            </Select>
          </Field>
        )}
      </div>
      {tab === 'ventas' ? <SalesTab key={JSON.stringify(filters)} filters={filters} /> : <RepairPaymentsTab key={JSON.stringify(filters)} filters={filters} />}
    </>
  );
}
