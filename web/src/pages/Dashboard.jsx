import { Link } from 'react-router-dom';
import {
  AlertTriangle, Boxes, CircleDollarSign, ClipboardCheck, Hourglass, PackageX, Plus, Receipt, ShoppingCart, Wallet, Wrench, UserPlus,
} from 'lucide-react';
import { useAuth } from '../auth';
import { useApi } from '../lib/hooks';
import { money, int, relative } from '../lib/format';
import {
  Badge, Card, Empty, ErrorState, LinkButton, PageHeader, Spinner, Stat,
} from '../components/ui';
import { ColumnChart } from '../components/charts';

const dayLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric' });
const longDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });

export default function Dashboard() {
  const { user, can } = useAuth();
  const { data, error, loading, reload } = useApi('/dashboard');
  const own = data?.scope === 'own';

  return (
    <>
      <PageHeader
        title={`Hola, ${user.firstName}`}
        subtitle={own ? 'Resumen de tus operaciones de hoy.' : 'Resumen del negocio de hoy.'}
        actions={(
          <>
            {can('sales.create') && <LinkButton to="/ventas/nueva" variant="primary" icon={ShoppingCart}>Nueva venta</LinkButton>}
            {can('repairs.create') && <LinkButton to="/reparaciones/nueva" icon={Plus}>Nueva reparación</LinkButton>}
          </>
        )}
      />
      {loading && !data && <Spinner />}
      <ErrorState error={error} onRetry={reload} />
      {data && (
        <div className="stack">
          <div className="grid cols-4">
            <Stat icon={ShoppingCart} label={own ? 'Mis ventas de hoy' : 'Ventas del día'} value={int(data.today.salesCount)} hint={money(data.today.salesTotal)} to="/ventas" />
            <Stat icon={CircleDollarSign} label={own ? 'Lo que cobré hoy' : 'Ingresos del día'} value={money(data.today.income)} hint={`Ventas + ${int(data.today.repairPaymentsCount)} cobro(s) de reparación`} />
            <Stat icon={Boxes} label="Productos registrados" value={int(data.inventory.products)} to="/inventario" />
            <Stat icon={Wallet} label="Pagos pendientes" value={int(data.pendingPayments.count)} hint={data.pendingPayments.amount != null ? `Saldo: ${money(data.pendingPayments.amount)}` : 'Reparaciones con saldo'} tone={data.pendingPayments.count > 0 ? 'warn' : ''} to="/reparaciones?saldo=1" />
            <Stat icon={AlertTriangle} label="Stock bajo" value={int(data.inventory.low_stock)} tone={data.inventory.low_stock > 0 ? 'warn' : ''} to="/inventario?stock=low" />
            <Stat icon={PackageX} label="Agotados" value={int(data.inventory.out_of_stock)} tone={data.inventory.out_of_stock > 0 ? 'alert' : ''} to="/inventario?stock=out" />
            <Stat icon={Hourglass} label="Reparaciones pendientes" value={int(data.repairs.pending)} to="/reparaciones?estado=activas" />
            <Stat icon={ClipboardCheck} label="Reparaciones terminadas" value={int(data.repairs.finished)} hint={`${int(data.repairs.ready)} listas para entregar`} to="/reparaciones?estado=finished,ready" />
          </div>

          <div className="grid sidebar-right">
            <Card title={own ? 'Mis ingresos · últimos 14 días' : 'Ingresos · últimos 14 días'} subtitle="Ventas de productos y cobros de reparaciones">
              <ColumnChart
                data={data.chart}
                x={{ key: 'day', label: 'Día' }}
                series={[{ key: 'sales', label: 'Ventas de productos' }, { key: 'repairs', label: 'Cobros de reparación' }]}
                tickFormat={dayLabel}
                labelFormat={longDay}
              />
            </Card>
            <Card title="Accesos rápidos">
              <div className="stack" style={{ gap: 8 }}>
                {can('sales.create') && <LinkButton to="/ventas/nueva" icon={ShoppingCart}>Vender productos</LinkButton>}
                {can('repairs.charge') && <LinkButton to="/ventas/cobro-reparacion" icon={Receipt}>Cobrar reparación</LinkButton>}
                {can('repairs.create') && <LinkButton to="/reparaciones/nueva" icon={Wrench}>Recibir equipo</LinkButton>}
                {can('customers.manage') && <LinkButton to="/clientes?nuevo=1" icon={UserPlus}>Registrar cliente</LinkButton>}
                {can('inventory.manage') && <LinkButton to="/inventario?nuevo=1" icon={Boxes}>Alta de producto</LinkButton>}
              </div>
            </Card>
          </div>

          <div className="grid cols-3">
            <Card title="Más vendidos" subtitle="Últimos 30 días" flush>
              {data.topProducts.length === 0 ? <Empty title="Aún no hay ventas" /> : (
                <table className="table">
                  <tbody>
                    {data.topProducts.map((p, i) => (
                      <tr key={p.product_id}>
                        <td className="muted" style={{ width: 28 }}>{i + 1}</td>
                        <td><Link to={`/inventario/${p.product_id}`}>{p.name}</Link></td>
                        <td className="num">{int(p.units)} u.</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title="Stock bajo" subtitle="Productos en o por debajo del mínimo" flush>
              {data.lowStock.length === 0 ? <Empty title="Existencias en orden" /> : (
                <table className="table">
                  <tbody>
                    {data.lowStock.map((p) => (
                      <tr key={p.id}>
                        <td><Link to={`/inventario/${p.id}`}>{p.name}</Link><div className="muted small mono">{p.sku}</div></td>
                        <td className="num">
                          <Badge tone={p.stock === 0 ? 'danger' : 'warn'}>{p.stock === 0 ? 'Agotado' : `${p.stock} / ${p.min_stock}`}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title="Actividad reciente" flush>
              {data.activity.length === 0 ? <Empty title="Sin actividad" /> : (
                <ul className="timeline" style={{ padding: '6px 18px 4px' }}>
                  {data.activity.map((a) => (
                    <li key={a.id}>
                      <div className="small strong">{a.summary}</div>
                      <div className="small muted">{a.user_name} · {relative(a.created_at)}</div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
