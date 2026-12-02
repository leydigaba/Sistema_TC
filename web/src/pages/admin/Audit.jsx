import { useState } from 'react';
import { qs } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { dateTime, isoDay } from '../../lib/format';
import {
  Badge, Card, Empty, ErrorState, Field, Input, Modal, PageHeader, Pager, Select, Spinner, Table,
} from '../../components/ui';

const ENTITIES = {
  '': 'Todas', user: 'Usuarios', sale: 'Ventas', repair: 'Reparaciones', product: 'Productos', purchase: 'Compras',
  customer: 'Clientes', supplier: 'Proveedores', settings: 'Configuración', role: 'Roles', report: 'Reportes', service: 'Servicios',
};

export default function Audit() {
  const [f, setF] = useState({ from: isoDay(-7), to: isoDay(0), entity: '', action: '', userId: '' });
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const users = useApi('/users/technicians');
  const { data, error, loading, reload } = useApi(`/audit${qs({ ...f, page, pageSize: 30 })}`);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  return (
    <>
      <PageHeader title="Bitácora de actividad" subtitle="Registro inmutable de quién hizo qué y cuándo." />
      <div className="filters">
        <Field label="Desde"><Input type="date" value={f.from} onChange={set('from')} /></Field>
        <Field label="Hasta"><Input type="date" value={f.to} onChange={set('to')} /></Field>
        <Field label="Módulo"><Select value={f.entity} onChange={set('entity')}>{Object.entries(ENTITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Usuario">
          <Select value={f.userId} onChange={set('userId')}>
            <option value="">Todos</option>
            {(users.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        </Field>
        <Field label="Acción" className="grow"><Input placeholder="ej. cancel, login_failed" value={f.action} onChange={set('action')} /></Field>
      </div>
      <Card flush>
        {loading && !data && <Spinner />}
        <ErrorState error={error} onRetry={reload} />
        {data && (
          <>
            <Table rows={data.rows} onRowClick={(r) => r.details && setDetail(r)} empty={<Empty title="Sin registros" />}
              columns={[
                { key: 'd', label: 'Fecha', render: (r) => <span className="nowrap">{dateTime(r.created_at)}</span> },
                { key: 'u', label: 'Usuario', render: (r) => r.user_name || <span className="muted">Sistema</span> },
                { key: 'a', label: 'Acción', render: (r) => <Badge tone={/fail|locked|cancel|void/.test(r.action) ? 'warn' : 'outline'}><span className="mono">{r.action}</span></Badge> },
                { key: 's', label: 'Descripción', render: (r) => r.summary },
                { key: 'i', label: 'IP', render: (r) => <span className="small muted mono">{r.ip}</span> },
              ]}
            />
            <Pager page={page} pageSize={30} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={Boolean(detail)} title="Detalle del registro" subtitle={detail?.summary} onClose={() => setDetail(null)}>
        <pre className="mono small" style={{ whiteSpace: 'pre-wrap', background: 'var(--surface-2)', padding: 12, borderRadius: 10 }}>{JSON.stringify(detail?.details, null, 2)}</pre>
      </Modal>
    </>
  );
}
