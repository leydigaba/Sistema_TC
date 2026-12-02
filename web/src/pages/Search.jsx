import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { get, qs } from '../lib/api';
import { money, fullName } from '../lib/format';
import { EQUIPMENT_TYPE } from '../lib/labels';
import {
  Card, Empty, PageHeader, Spinner,
} from '../components/ui';
import { RepairStatus } from './repairs/Repairs';
import { StockBadge } from './inventory/Products';

/** Búsqueda general en productos, clientes, reparaciones y ventas (según permisos). */
export default function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get('q') || '';
  const { can, canAny } = useAuth();
  const [res, setRes] = useState(null);

  useEffect(() => {
    if (!q) return;
    setRes(null);
    const s = qs({ search: q, pageSize: 8 });
    Promise.all([
      canAny('inventory.view', 'sales.create') ? get(`/inventory/products${s}`).catch(() => null) : null,
      can('customers.view') ? get(`/customers${s}`).catch(() => null) : null,
      can('repairs.view') ? get(`/repairs${s}`).catch(() => null) : null,
      can('sales.create') ? get(`/sales${s}`).catch(() => null) : null,
    ]).then(([products, customers, repairs, sales]) => setRes({ products, customers, repairs, sales }));
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const nothing = res && !['products', 'customers', 'repairs', 'sales'].some((k) => res[k]?.rows?.length);
  return (
    <>
      <PageHeader title={`Resultados para “${q}”`} />
      {!res ? <Spinner /> : nothing ? <Empty title="Sin resultados">Prueba con otro nombre, SKU o folio.</Empty> : (
        <div className="grid cols-2">
          {res.products?.rows?.length > 0 && (
            <Card title="Productos" flush>
              <table className="table"><tbody>
                {res.products.rows.map((p) => (
                  <tr key={p.id}><td><Link to={`/inventario/${p.id}`}>{p.name}</Link><div className="small muted mono">{p.sku}</div></td><td className="num">{money(p.sale_price)}</td><td className="num"><StockBadge stock={p.stock} min={p.min_stock} /></td></tr>
                ))}
              </tbody></table>
            </Card>
          )}
          {res.repairs?.rows?.length > 0 && (
            <Card title="Reparaciones" flush>
              <table className="table"><tbody>
                {res.repairs.rows.map((r) => (
                  <tr key={r.id}><td><Link to={`/reparaciones/${r.id}`} className="mono">{r.folio}</Link><div className="small muted">{r.customer} · {[EQUIPMENT_TYPE[r.equipment_type], r.brand, r.model].filter(Boolean).join(' ')}</div></td><td className="num"><RepairStatus status={r.status} /></td></tr>
                ))}
              </tbody></table>
            </Card>
          )}
          {res.customers?.rows?.length > 0 && (
            <Card title="Clientes" flush>
              <table className="table"><tbody>
                {res.customers.rows.map((c) => (
                  <tr key={c.id}><td><Link to={`/clientes/${c.id}`}>{fullName(c.first_name, c.last_name)}</Link><div className="small muted">{[c.phone, c.email].filter(Boolean).join(' · ')}</div></td></tr>
                ))}
              </tbody></table>
            </Card>
          )}
          {res.sales?.rows?.length > 0 && (
            <Card title="Ventas" flush>
              <table className="table"><tbody>
                {res.sales.rows.map((s) => (
                  <tr key={s.id}><td><Link to={`/ventas/${s.id}`} className="mono">{s.folio}</Link><div className="small muted">{s.customer}</div></td><td className="num">{money(s.total)}</td></tr>
                ))}
              </tbody></table>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
