import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, Cloud, CloudOff, CloudUpload, RefreshCw, RotateCcw, Trash2,
} from 'lucide-react';
import { useAuth } from '../auth';
import { useOnline } from '../lib/hooks';
import { relative } from '../lib/format';
import {
  KIND_LABEL, backgroundSyncSupported, clearDone, flushFromPage, getMeta, listOutbox, onOutboxChange,
  refreshFromPage, registerPeriodicRefresh, removeOp, retryOp,
} from '../pwa/outbox';
import { Badge, Button, Empty, useToast } from './ui';

const STATUS = {
  pending: { label: 'Pendiente', tone: 'warn' },
  syncing: { label: 'Sincronizando…', tone: 'accent' },
  done: { label: 'Completada', tone: '' },
  error: { label: 'Error', tone: 'danger' },
};

function resultLink(op) {
  if (op.ref?.link) return op.ref.link;
  const id = op.result?.id;
  switch (op.kind) {
    case 'sale': return id && `/ventas/${id}`;
    case 'purchase': return id && `/compras/${id}`;
    case 'repair': return id && `/reparaciones/${id}`;
    case 'customer': return id && `/clientes/${id}`;
    case 'repair_payment': return `/reparaciones/${op.path.split('/')[2]}`;
    default: return null;
  }
}

/** Hook con el estado de la cola y la sincronización del usuario actual. */
export function useSyncState() {
  const { user } = useAuth();
  const [ops, setOps] = useState([]);
  const [meta, setMeta] = useState({});
  const load = useCallback(async () => {
    if (!user) return;
    const [list, lastSyncAt, lastRefreshAt, lastSyncResult] = await Promise.all([
      listOutbox(user.id), getMeta('lastSyncAt'), getMeta('lastRefreshAt'), getMeta('lastSyncResult'),
    ]).catch(() => [[], null, null, null]);
    setOps(list.reverse());
    setMeta({ lastSyncAt, lastRefreshAt, lastSyncResult });
  }, [user]);
  useEffect(() => {
    load();
    return onOutboxChange(load);
  }, [load]);
  return { ops, meta, reload: load };
}

/** Sincroniza desde la página: alternativa cuando no hay Background Sync o la app está abierta. */
export function useForegroundSync() {
  const { user, status } = useAuth();
  const online = useOnline();
  const toast = useToast();
  const userId = status === 'authenticated' && !user?.offline ? user?.id : null;
  useEffect(() => {
    if (!userId) return undefined;
    const sync = async () => {
      const r = await flushFromPage(userId).catch(() => null);
      if (r?.sent) toast(`${r.sent} operación(es) pendiente(s) confirmada(s) por el servidor.`);
      if (r?.failed) toast(`${r.failed} operación(es) fueron rechazadas por el servidor. Revisa la sincronización.`, 'error');
      await refreshFromPage().catch(() => {});
    };
    sync();
    registerPeriodicRefresh();
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    window.addEventListener('auth:refreshed', sync);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(sync, 5 * 60 * 1000);
    return () => {
      window.removeEventListener('auth:refreshed', sync);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [userId, online, toast]);
}

export default function SyncCenter() {
  const { user } = useAuth();
  const online = useOnline();
  const { ops, meta } = useSyncState();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const toast = useToast();

  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const pending = ops.filter((o) => o.status === 'pending').length;
  const syncing = ops.some((o) => o.status === 'syncing');
  const errors = ops.filter((o) => o.status === 'error').length;

  let Icon = Cloud;
  let label = 'Todo sincronizado';
  if (!online) { Icon = CloudOff; label = 'Sin conexión'; }
  if (pending) { Icon = CloudUpload; label = `${pending} operación(es) pendiente(s)`; }
  if (syncing) { Icon = RefreshCw; label = 'Sincronizando…'; }
  if (errors) { Icon = AlertTriangle; label = `${errors} operación(es) con error`; }

  const syncNow = async () => {
    setBusy(true);
    try {
      const r = await flushFromPage(user.id);
      await refreshFromPage();
      if (r.network || !online) toast('Sin conexión: se sincronizará automáticamente al recuperarla.', 'error');
      else toast('Sincronización completada.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button type="button" className="icon-btn" aria-label={`Sincronización: ${label}`} title={label} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon aria-hidden className={syncing ? 'spin' : ''} style={errors ? { color: 'var(--danger)' } : !online ? { color: 'var(--warning)' } : undefined} />
        {(pending + errors) > 0 && <span className="dot-count">{pending + errors}</span>}
      </button>
      {open && (
        <div className="dropdown" style={{ width: 'min(400px, calc(100vw - 24px))' }}>
          <header>
            <div>
              <strong className="strong">Sincronización</strong>
              <div className="small muted">{label}</div>
            </div>
            <Button size="sm" icon={RefreshCw} loading={busy} disabled={!online} onClick={syncNow}>Sincronizar</Button>
          </header>
          <div className="sync-meta">
            <div><span className="muted">Última sincronización:</span> {meta.lastSyncAt ? relative(meta.lastSyncAt) : 'aún no'}</div>
            <div><span className="muted">Datos de consulta actualizados:</span> {meta.lastRefreshAt ? relative(meta.lastRefreshAt) : 'aún no'}</div>
            <div className="small muted">
              {backgroundSyncSupported()
                ? 'Este navegador sincroniza en segundo plano aunque cierres la app.'
                : 'Este navegador sincroniza al abrir la app o al recuperar la conexión.'}
            </div>
            {meta.lastSyncResult?.auth && pending > 0 && <div className="small" style={{ color: 'var(--warning)' }}>Inicia sesión para enviar las operaciones pendientes.</div>}
          </div>
          <div className="list">
            {ops.length === 0 && <Empty icon={Cloud} title="Sin operaciones">Las operaciones registradas sin conexión aparecerán aquí.</Empty>}
            {ops.map((o) => {
              const link = o.status === 'done' ? resultLink(o) : null;
              return (
                <div key={o.id} className="item" style={{ display: 'grid', gap: 4 }}>
                  <div className="row between" style={{ flexWrap: 'nowrap' }}>
                    <span className="strong small">{KIND_LABEL[o.kind] || 'Operación'}</span>
                    <Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge>
                  </div>
                  <div className="small">{o.label}</div>
                  <div className="small muted">
                    Capturada {relative(o.createdAt)}
                    {o.status === 'done' && o.syncedAt && ` · confirmada ${relative(o.syncedAt)}`}
                    {o.status === 'done' && o.result?.folio && <> · folio {link ? <Link to={link} onClick={() => setOpen(false)}>{o.result.folio}</Link> : o.result.folio}</>}
                    {o.status === 'done' && !o.result?.folio && link && <> · <Link to={link} onClick={() => setOpen(false)}>ver</Link></>}
                  </div>
                  {o.status === 'pending' && <div className="small muted">No está confirmada hasta que el servidor la valide.</div>}
                  {o.status === 'error' && <div className="small" style={{ color: 'var(--danger)' }}>{o.error}</div>}
                  {(o.status === 'error' || o.status === 'pending') && (
                    <div className="row" style={{ gap: 6 }}>
                      {o.status === 'error' && <Button size="sm" icon={RotateCcw} onClick={() => retryOp(o.id)}>Reintentar</Button>}
                      <Button size="sm" variant="ghost" icon={Trash2} onClick={() => removeOp(o.id)}>Descartar</Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {ops.some((o) => o.status === 'done') && (
            <div style={{ padding: '8px 16px', borderTop: '1px solid var(--line)' }}>
              <Button size="sm" variant="ghost" onClick={() => clearDone(user.id)}>Limpiar completadas</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
