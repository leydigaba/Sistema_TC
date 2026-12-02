import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import { useAuth } from '../../auth';
import { qs, newKey } from '../../lib/api';
import { useApi, useDebounced, useOnline } from '../../lib/hooks';
import { money, fullName, date } from '../../lib/format';
import { submitOrQueue } from '../../pwa/outbox';
import {
  Alert, Button, Card, Empty, ErrorState, Input, Modal, PageHeader, Pager, Spinner, Table, fieldErrors, useToast,
} from '../../components/ui';
import { CustomerFields, EMPTY_CUSTOMER, customerPayload } from '../../components/CustomerPicker';

/** Alta de cliente; sin conexión se guarda en la cola de sincronización. */
function NewCustomer({ open, onClose, onSaved }) {
  const { user } = useAuth();
  const online = useOnline();
  const toast = useToast();
  const [c, setC] = useState(EMPTY_CUSTOMER);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newKey());
  useEffect(() => { if (open) { setC(EMPTY_CUSTOMER); setErrors({}); setError(null); setKey(newKey()); } }, [open]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await submitOrQueue('/customers', customerPayload(c), {
        kind: 'customer', userId: user.id, idempotencyKey: key, label: fullName(c.first_name, c.last_name),
      });
      if (res.queued) {
        toast('Sin conexión: el cliente se registrará al reconectar.');
        onClose();
        return;
      }
      toast('Cliente registrado.');
      onSaved(res.data.id);
      onClose();
    } catch (err) { setErrors(fieldErrors(err)); setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} wide title="Nuevo cliente" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!c.first_name.trim()} onClick={save}>{online ? 'Guardar' : 'Guardar para sincronizar'}</Button></>}
    >
      {!online && <div style={{ marginBottom: 12 }}><Alert tone="warn">Sin conexión: se enviará automáticamente al recuperar la red.</Alert></div>}
      <CustomerFields value={c} onChange={setC} errors={errors} />
      {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
    </Modal>
  );
}

export default function Customers() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const online = useOnline();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [page, setPage] = useState(1);
  const [create, setCreate] = useState(params.get('nuevo') === '1' && can('customers.manage'));
  useEffect(() => { setPage(1); }, [debounced]);
  const { data, error, loading, reload } = useApi(online ? `/customers${qs({ search: debounced, page, pageSize: 25 })}` : null);
  return (
    <>
      <PageHeader title="Clientes" subtitle="Historial de compras, reparaciones, equipos y saldos."
        actions={can('customers.manage') && <Button variant="primary" icon={UserPlus} onClick={() => setCreate(true)}>Nuevo cliente</Button>}
      />
      {!online ? <Alert tone="warn">Sin conexión: la consulta de clientes no está disponible sin red porque contiene datos personales. Puedes registrar clientes nuevos.</Alert> : (
        <>
          <div className="filters"><Input className="grow" placeholder="Buscar por nombre, teléfono o correo…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar clientes" /></div>
          <Card flush>
            {loading && !data && <Spinner />}
            <ErrorState error={error} onRetry={reload} />
            {data && (
              <>
                <Table
                  rows={data.rows}
                  onRowClick={(r) => navigate(`/clientes/${r.id}`)}
                  empty={<Empty title="Sin clientes" />}
                  columns={[
                    { key: 'name', label: 'Cliente', render: (r) => <span className="strong">{fullName(r.first_name, r.last_name)}</span> },
                    { key: 'phone', label: 'Teléfono', render: (r) => r.phone || '—' },
                    { key: 'email', label: 'Correo', render: (r) => r.email || '—' },
                    { key: 'p', label: 'Compras', num: true, render: (r) => r.purchases },
                    { key: 'r', label: 'Reparaciones', num: true, render: (r) => r.repairs },
                    { key: 'b', label: 'Saldo pendiente', num: true, render: (r) => (Number(r.pending_balance) > 0 ? <span className="strong">{money(r.pending_balance)}</span> : <span className="muted">—</span>) },
                    { key: 'c', label: 'Alta', render: (r) => date(r.created_at) },
                  ]}
                />
                <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
              </>
            )}
          </Card>
        </>
      )}
      <NewCustomer open={create} onClose={() => setCreate(false)} onSaved={(id) => navigate(`/clientes/${id}`)} />
    </>
  );
}
