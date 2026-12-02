import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Boxes, ChartColumn, ClipboardList, CloudOff, Download, FileClock, Gauge, LogOut, Menu,
  Receipt, RefreshCw, Search, Settings, ShieldCheck, ShoppingCart, Truck, UserCog, Users, Wrench, CircleUser,
  ShieldQuestion,
} from 'lucide-react';
import { useAuth } from '../auth';
import { initials } from '../lib/format';
import { useOnline } from '../lib/hooks';
import { onUpdateAvailable, applyUpdate } from '../pwa/pwa';
import { Button } from './ui';
import SyncCenter, { useForegroundSync } from './SyncCenter';
import NotificationBell from './NotificationBell';

const NAV = [
  { section: 'General' },
  { to: '/', label: 'Panel', icon: Gauge, perm: ['dashboard.view'], end: true },
  { section: 'Operación' },
  { to: '/ventas/nueva', label: 'Venta de productos', icon: ShoppingCart, perm: ['sales.create'] },
  { to: '/ventas/cobro-reparacion', label: 'Cobro de reparación', icon: Receipt, perm: ['repairs.charge'] },
  { to: '/ventas', label: 'Historial de ventas', icon: FileClock, perm: ['sales.create'], end: true },
  { to: '/reparaciones', label: 'Reparaciones', icon: Wrench, perm: ['repairs.view'] },
  { to: '/autorizaciones', label: 'Autorizaciones', icon: ShieldQuestion, anyPerm: ['approvals.request', 'sales.cancel', 'inventory.adjust'] },
  { section: 'Catálogos' },
  { to: '/inventario', label: 'Inventario', icon: Boxes, perm: ['inventory.view'] },
  { to: '/clientes', label: 'Clientes', icon: Users, perm: ['customers.view'] },
  { to: '/proveedores', label: 'Proveedores', icon: Truck, perm: ['suppliers.view'] },
  { to: '/compras', label: 'Compras', icon: ClipboardList, perm: ['purchases.manage'] },
  { section: 'Análisis' },
  { to: '/reportes', label: 'Reportes', icon: ChartColumn, anyPerm: ['reports.inventory', 'reports.financial'] },
  { section: 'Administración', admin: true },
  { to: '/admin/usuarios', label: 'Empleados y permisos', icon: UserCog, perm: ['users.manage'] },
  { to: '/admin/configuracion', label: 'Configuración', icon: Settings, perm: ['settings.manage'] },
  { to: '/admin/bitacora', label: 'Bitácora', icon: ShieldCheck, perm: ['audit.view'] },
];

function Sidebar({ open, onNavigate }) {
  const { can, canAny, user } = useAuth();
  const items = NAV.filter((n) => n.section || (n.perm ? can(...n.perm) : canAny(...n.anyPerm)));
  // Quita encabezados de sección sin elementos visibles
  const visible = items.filter((n, i) => !n.section || (items[i + 1] && !items[i + 1].section));
  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Menú principal">
      <div className="brand">
        <img src="/icon-192.png" alt="" />
        <div>
          <strong>Taller PC</strong>
          <span>Laptops y CPUs</span>
        </div>
      </div>
      <nav className="nav">
        {visible.map((n) => (n.section
          ? <div key={n.section} className="nav-section">{n.section}</div>
          : (
            <NavLink key={n.to} to={n.to} end={n.end} onClick={onNavigate}>
              <n.icon aria-hidden /> {n.label}
            </NavLink>
          )))}
      </nav>
      <div className="sidebar-foot">
        <span>{user?.roleName}</span>
      </div>
    </aside>
  );
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  return (
    <form
      className="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) navigate(`/buscar?q=${encodeURIComponent(q.trim())}`);
      }}
    >
      <Search aria-hidden />
      <input className="input" placeholder="Buscar producto, SKU, cliente o folio…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Búsqueda general" />
    </form>
  );
}

function useClickOutside(ref, onOut) {
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) onOut(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [ref, onOut]);
}

function ProfileMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();
  useClickOutside(ref, () => setOpen(false));
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button type="button" className="profile-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden>{initials(user.name)}</span>
        <span className="who"><strong>{user.name}</strong><span>{user.roleName}</span></span>
      </button>
      {open && (
        <div className="dropdown" style={{ width: 240 }}>
          <header><div><div className="strong">{user.name}</div><div className="muted small">{user.email}</div></div></header>
          <button type="button" className="menu-item" onClick={() => { setOpen(false); navigate('/perfil'); }}><CircleUser aria-hidden /> Mi perfil y seguridad</button>
          <button type="button" className="menu-item" onClick={async () => { await logout(); navigate('/login'); }}><LogOut aria-hidden /> Cerrar sesión</button>
        </div>
      )}
    </div>
  );
}

function PwaBanners() {
  const online = useOnline();
  const [update, setUpdate] = useState(false);
  useEffect(() => onUpdateAvailable(setUpdate), []);
  return (
    <>
      {!online && (
        <div className="banner offline" role="status">
          <CloudOff aria-hidden />
          <span>Sin conexión. Puedes consultar el catálogo y registrar ventas, compras, movimientos, clientes y reparaciones: quedarán <strong>pendientes</strong> y no se consideran confirmadas hasta que el servidor las valide.</span>
        </div>
      )}
      {update && (
        <div className="banner update" role="status">
          <Download aria-hidden />
          <span>Hay una nueva versión de la aplicación.</span>
          <Button size="sm" variant="primary" icon={RefreshCw} onClick={applyUpdate}>Actualizar ahora</Button>
        </div>
      )}
    </>
  );
}

export default function Layout() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => { setOpen(false); }, [location.pathname]);
  useForegroundSync();
  return (
    <div className="shell">
      <Sidebar open={open} onNavigate={() => setOpen(false)} />
      <div className={`scrim ${open ? 'open' : ''}`} onClick={() => setOpen(false)} aria-hidden />
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" aria-label="Abrir menú" onClick={() => setOpen(true)}><Menu aria-hidden /></button>
          <GlobalSearch />
          <div className="topbar-actions">
            <SyncCenter />
            <NotificationBell />
            <ProfileMenu />
          </div>
        </header>
        <PwaBanners />
        <main className="content" id="contenido">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
