import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PackagePlus } from 'lucide-react';
import { qs } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { money, dateTime } from '../../lib/format';
import { PURCHASE_STATUS } from '../../lib/labels';
import {
  Badge, Card, Empty, ErrorState, LinkButton, PageHeader, Pager, Select, Spinner, Table,
} from '../../components/ui';
import { purchaseTone } from './SupplierDetail';

export default function Purchases() {
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi(`/purchases${qs({ status, page, pageSize: 25 })}`);
  return (
    <>
      <PageHeader title="Compras y entradas" subtitle="Al confirmar la recepción, las existencias aumentan automáticamente."
        actions={<LinkButton to="/compras/nueva" variant="primary" icon={PackagePlus}>Registrar compra</LinkButton>}
      />
      <div className="filters">
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Estado">
          <option value="">Todos los estados</option>
          {Object.entries(PURCHASE_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      <Card flush>
        {loading && !data && <Spinner />}
        <ErrorState error={error} onRetry={reload} />
        {data && (
          <>
            <Table rows={data.rows} onRowClick={(p) => navigate(`/compras/${p.id}`)} empty={<Empty title="Sin compras" />}
              columns={[
                { key: 'f', label: 'Folio', render: (p) => <span className="mono strong">{p.folio}</span> },
                { key: 's', label: 'Proveedor', render: (p) => p.supplier },
                { key: 'd', label: 'Fecha', render: (p) => dateTime(p.created_at) },
                { key: 'i', label: 'Factura', render: (p) => p.invoice_ref || '—' },
                { key: 'u', label: 'Registró', render: (p) => p.created_by_name },
                { key: 'st', label: 'Estado', render: (p) => <Badge tone={purchaseTone[p.status]}>{PURCHASE_STATUS[p.status]}</Badge> },
                { key: 't', label: 'Total', num: true, render: (p) => <span className="strong">{money(p.total)}</span> },
              ]}
            />
            <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
