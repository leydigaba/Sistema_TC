import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useAuth } from '../../auth';
import { qs } from '../../lib/api';
import { useApi, useDebounced } from '../../lib/hooks';
import { money, date, dateTime } from '../../lib/format';
import { REPAIR_STATUS, REPAIR_TONE, EQUIPMENT_TYPE } from '../../lib/labels';
import {
  Badge, Card, Empty, ErrorState, Input, LinkButton, PageHeader, Pager, Select, Spinner, Table, Tabs,
} from '../../components/ui';

const GROUPS = [
  { value: 'activas', label: 'En proceso', query: { active: '1' } },
  { value: 'finished,ready', label: 'Terminadas', query: { status: 'finished,ready' } },
  { value: 'saldo', label: 'Con saldo', query: { withBalance: '1' } },
  { value: 'delivered', label: 'Entregadas', query: { status: 'delivered' } },
  { value: 'todas', label: 'Todas', query: {} },
];

export function RepairStatus({ status }) {
  return <Badge tone={REPAIR_TONE[status]}>{REPAIR_STATUS[status]}</Badge>;
}

export default function Repairs() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const group = params.get('saldo') === '1' ? 'saldo' : (params.get('estado') || 'activas');
  const g = GROUPS.find((x) => x.value === group) || GROUPS[0];
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [tech, setTech] = useState('');
  const [page, setPage] = useState(1);
  const debounced = useDebounced(search);
  const techs = useApi('/users/technicians');
  useEffect(() => { setPage(1); }, [group, debounced, status, tech]);
  const query = { ...g.query, ...(status ? { status } : {}), search: debounced, technicianId: tech, page, pageSize: 25 };
  const { data, error, loading, reload } = useApi(`/repairs${qs(query)}`);

  return (
    <>
      <PageHeader
        title="Reparaciones"
        subtitle="Seguimiento de equipos recibidos."
        actions={can('repairs.create') && <LinkButton to="/reparaciones/nueva" variant="primary" icon={Plus}>Recibir equipo</LinkButton>}
      />
      <Tabs tabs={GROUPS} value={group} onChange={(v) => { setStatus(''); setParams(v === 'saldo' ? { saldo: '1' } : { estado: v }); }} />
      <div className="filters">
        <Input className="grow" placeholder="Folio, cliente, marca, modelo o serie…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar reparaciones" />
        {group === 'activas' && (
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado">
            <option value="">Todos los estados</option>
            {['received', 'pending_diagnosis', 'diagnosing', 'awaiting_approval', 'repairing', 'awaiting_parts'].map((s) => <option key={s} value={s}>{REPAIR_STATUS[s]}</option>)}
          </Select>
        )}
        <Select value={tech} onChange={(e) => setTech(e.target.value)} aria-label="Técnico">
          <option value="">Todos los técnicos</option>
          {(techs.data || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      </div>
      <Card flush>
        {loading && !data && <Spinner />}
        <ErrorState error={error} onRetry={reload} />
        {data && (
          <>
            <Table
              rows={data.rows}
              onRowClick={(r) => navigate(`/reparaciones/${r.id}`)}
              empty={<Empty title="No hay reparaciones en esta vista" />}
              columns={[
                { key: 'folio', label: 'Folio', render: (r) => <span className="mono strong">{r.folio}</span> },
                { key: 'customer', label: 'Cliente', render: (r) => <><div>{r.customer}</div><div className="small muted">{r.customer_phone}</div></> },
                { key: 'equipment', label: 'Equipo', render: (r) => <><div>{[EQUIPMENT_TYPE[r.equipment_type], r.brand, r.model].filter(Boolean).join(' ')}</div>{r.serial_number && <div className="small muted mono">{r.serial_number}</div>}</> },
                { key: 'status', label: 'Estado', render: (r) => <RepairStatus status={r.status} /> },
                { key: 'tech', label: 'Técnico', render: (r) => r.technician || <span className="muted">Sin asignar</span> },
                { key: 'date', label: 'Recepción', render: (r) => <><div className="nowrap">{dateTime(r.created_at)}</div>{r.estimated_delivery && <div className="small muted">Entrega: {date(r.estimated_delivery)}</div>}</> },
                { key: 'balance', label: 'Saldo', num: true, render: (r) => (Number(r.balance) > 0 ? <span className="strong">{money(r.balance)}</span> : <span className="muted">{money(Math.max(Number(r.balance), 0))}</span>) },
              ]}
            />
            <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
