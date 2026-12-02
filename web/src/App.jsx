import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from './auth';
import Layout from './components/Layout';
import { Empty, Spinner } from './components/ui';
import Login from './pages/Login';
import { ForgotPassword, ResetPassword } from './pages/PasswordRecovery';
import RequiredSetup from './pages/RequiredSetup';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const SearchPage = lazy(() => import('./pages/Search'));
const Profile = lazy(() => import('./pages/Profile'));
const Products = lazy(() => import('./pages/inventory/Products'));
const ProductDetail = lazy(() => import('./pages/inventory/ProductDetail'));
const Movements = lazy(() => import('./pages/inventory/Movements'));
const Catalogs = lazy(() => import('./pages/inventory/Catalogs'));
const Pos = lazy(() => import('./pages/sales/Pos'));
const RepairCharge = lazy(() => import('./pages/sales/RepairCharge'));
const SalesHistory = lazy(() => import('./pages/sales/SalesHistory'));
const SaleDetail = lazy(() => import('./pages/sales/SaleDetail'));
const Repairs = lazy(() => import('./pages/repairs/Repairs'));
const RepairNew = lazy(() => import('./pages/repairs/RepairNew'));
const RepairDetail = lazy(() => import('./pages/repairs/RepairDetail'));
const Customers = lazy(() => import('./pages/customers/Customers'));
const CustomerDetail = lazy(() => import('./pages/customers/CustomerDetail'));
const Suppliers = lazy(() => import('./pages/suppliers/Suppliers'));
const SupplierDetail = lazy(() => import('./pages/suppliers/SupplierDetail'));
const Purchases = lazy(() => import('./pages/suppliers/Purchases'));
const PurchaseNew = lazy(() => import('./pages/suppliers/PurchaseNew'));
const PurchaseDetail = lazy(() => import('./pages/suppliers/PurchaseDetail'));
const Reports = lazy(() => import('./pages/Reports'));
const Approvals = lazy(() => import('./pages/Approvals'));
const Users = lazy(() => import('./pages/admin/Users'));
const Settings = lazy(() => import('./pages/admin/Settings'));
const Audit = lazy(() => import('./pages/admin/Audit'));

/** Protege una ruta en la interfaz (el servidor también valida cada operación). */
function Guard({ perm, any, children }) {
  const { can, canAny } = useAuth();
  const ok = perm ? can(...[].concat(perm)) : any ? canAny(...any) : true;
  if (!ok) {
    return <Empty icon={ShieldAlert} title="Acceso restringido">No tienes permiso para ver esta sección.</Empty>;
  }
  return children;
}

function Home() {
  const { can } = useAuth();
  if (can('dashboard.view')) return <Dashboard />;
  if (can('sales.create')) return <Navigate to="/ventas/nueva" replace />;
  return <Navigate to="/perfil" replace />;
}

export default function App() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.status === 'loading') return <div className="boot"><img src="/icon-192.png" alt="" width="96" height="96" /><p>Cargando…</p></div>;

  const publicRoutes = (
    <>
      <Route path="/login" element={<Login />} />
      <Route path="/recuperar" element={<ForgotPassword />} />
      <Route path="/restablecer" element={<ResetPassword />} />
    </>
  );

  if (auth.status !== 'authenticated') {
    return (
      <Routes>
        {publicRoutes}
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname }} />} />
      </Routes>
    );
  }

  if (auth.user.mustChangePassword || auth.mfaSetupRequired) {
    return <RequiredSetup />;
  }

  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/login" element={<Navigate to={location.state?.from || '/'} replace />} />
        {publicRoutes}
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="buscar" element={<SearchPage />} />
          <Route path="perfil" element={<Profile />} />

          <Route path="inventario" element={<Guard perm="inventory.view"><Products /></Guard>} />
          <Route path="inventario/movimientos" element={<Guard perm="inventory.view"><Movements /></Guard>} />
          <Route path="inventario/catalogos" element={<Guard perm="inventory.view"><Catalogs /></Guard>} />
          <Route path="inventario/:id" element={<Guard any={['inventory.view', 'sales.create']}><ProductDetail /></Guard>} />

          <Route path="ventas" element={<Guard perm="sales.create"><SalesHistory /></Guard>} />
          <Route path="ventas/nueva" element={<Guard perm="sales.create"><Pos /></Guard>} />
          <Route path="ventas/cobro-reparacion" element={<Guard perm="repairs.charge"><RepairCharge /></Guard>} />
          <Route path="ventas/:id" element={<Guard perm="sales.create"><SaleDetail /></Guard>} />

          <Route path="reparaciones" element={<Guard perm="repairs.view"><Repairs /></Guard>} />
          <Route path="reparaciones/nueva" element={<Guard perm="repairs.create"><RepairNew /></Guard>} />
          <Route path="reparaciones/:id" element={<Guard perm="repairs.view"><RepairDetail /></Guard>} />

          <Route path="clientes" element={<Guard perm="customers.view"><Customers /></Guard>} />
          <Route path="clientes/:id" element={<Guard perm="customers.view"><CustomerDetail /></Guard>} />

          <Route path="proveedores" element={<Guard perm="suppliers.view"><Suppliers /></Guard>} />
          <Route path="proveedores/:id" element={<Guard perm="suppliers.view"><SupplierDetail /></Guard>} />
          <Route path="compras" element={<Guard perm="purchases.manage"><Purchases /></Guard>} />
          <Route path="compras/nueva" element={<Guard perm="purchases.manage"><PurchaseNew /></Guard>} />
          <Route path="compras/:id" element={<Guard perm="purchases.manage"><PurchaseDetail /></Guard>} />

          <Route path="autorizaciones" element={<Guard any={['approvals.request', 'sales.cancel', 'inventory.adjust']}><Approvals /></Guard>} />
          <Route path="reportes" element={<Guard any={['reports.inventory', 'reports.financial']}><Reports /></Guard>} />

          <Route path="admin/usuarios" element={<Guard perm="users.manage"><Users /></Guard>} />
          <Route path="admin/configuracion" element={<Guard perm="settings.manage"><Settings /></Guard>} />
          <Route path="admin/bitacora" element={<Guard perm="audit.view"><Audit /></Guard>} />
          <Route path="*" element={<Empty title="Página no encontrada">La dirección no existe.</Empty>} />
        </Route>
      </Routes>
    </Suspense>
  );
}
