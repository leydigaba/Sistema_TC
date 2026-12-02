import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell, BellRing, ClipboardCheck, Package, ShieldQuestion, ShoppingBag, UserRoundCog, Wrench,
} from 'lucide-react';
import { get, post } from '../lib/api';
import { useOnline } from '../lib/hooks';
import { relative } from '../lib/format';
import { onOutboxChange } from '../pwa/outbox';
import { enablePush, getPushStatus, pushSupported } from '../pwa/push';
import { Button, Empty, useToast } from './ui';

const ICON = {
  job_assigned: Wrench, repair_pending: Wrench, repair_overdue: Wrench, responsible_changed: UserRoundCog,
  job_finished: ClipboardCheck, low_stock: Package, purchase_registered: ShoppingBag, refurbish_pending: Package,
  approval_required: ShieldQuestion, approval_resolved: ShieldQuestion, test: BellRing,
};

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], unread: 0 });
  const [push, setPush] = useState(null);
  const ref = useRef(null);
  const online = useOnline();
  const navigate = useNavigate();
  const toast = useToast();

  const load = useCallback(async () => {
    try { setData(await get('/notifications?limit=30')); } catch { /* sin conexión */ }
  }, []);

  useEffect(() => {
    if (!online) return undefined;
    load();
    const t = setInterval(load, 60 * 1000);
    const offMsg = onOutboxChange((m) => { if (m?.type === 'notification') load(); }); // llegó un push
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); offMsg(); window.removeEventListener('focus', onFocus); };
  }, [online, load]);

  useEffect(() => {
    if (open && pushSupported()) getPushStatus().then(setPush).catch(() => {});
  }, [open]);

  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const openItem = async (n) => {
    setOpen(false);
    if (!n.read_at) { post(`/notifications/${n.id}/read`).then(load).catch(() => {}); }
    if (n.link) navigate(n.link);
  };

  const activate = async () => {
    try {
      await enablePush();
      toast('Notificaciones push activadas en este dispositivo.');
      setPush(await getPushStatus());
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button type="button" className="icon-btn" aria-label={`Notificaciones (${data.unread} sin leer)`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Bell aria-hidden />
        {data.unread > 0 && <span className="dot-count">{data.unread > 9 ? '9+' : data.unread}</span>}
      </button>
      {open && (
        <div className="dropdown" style={{ width: 'min(400px, calc(100vw - 24px))' }}>
          <header>
            <strong className="strong">Notificaciones</strong>
            {data.unread > 0 && <Button size="sm" variant="ghost" onClick={() => post('/notifications/read-all').then(load)}>Marcar todo como leído</Button>}
          </header>
          {push && push.supported && push.serverEnabled && !push.subscribed && push.permission !== 'denied' && (
            <div className="push-prompt">
              <BellRing aria-hidden />
              <div className="small">Recibe avisos en este dispositivo aunque la app esté cerrada.</div>
              <Button size="sm" variant="primary" onClick={activate}>Activar</Button>
            </div>
          )}
          <div className="list">
            {data.items.length === 0 && <Empty icon={Bell} title="Sin notificaciones">Aquí verás trabajos asignados, stock bajo, compras y autorizaciones.</Empty>}
            {data.items.map((n) => {
              const Icon = ICON[n.type] || Bell;
              return (
                <button key={n.id} type="button" className={`notif ${n.read_at ? '' : 'unread'}`} onClick={() => openItem(n)}>
                  <span className="notif-ico"><Icon aria-hidden /></span>
                  <span className="notif-body">
                    <span className="notif-cat">{n.category}</span>
                    <span className="notif-msg">{n.message}</span>
                    <span className="notif-meta">{[n.ref_label, relative(n.created_at)].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
