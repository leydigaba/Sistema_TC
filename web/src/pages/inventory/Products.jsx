import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeftRight, CloudOff, ImageOff, Plus, Search, Tags,
} from 'lucide-react';
import { useAuth } from '../../auth';
import { get, qs, fileUrl } from '../../lib/api';
import { useApi, useDebounced, useOnline } from '../../lib/hooks';
import { money, int, dateTime } from '../../lib/format';
import { PRODUCT_TYPE } from '../../lib/labels';
import {
  Alert, Badge, Card, Empty, ErrorState, Input, LinkButton, PageHeader, Pager, Select, Spinner, Table, Button,
} from '../../components/ui';
import ProductForm from './ProductForm';

export function StockBadge({ stock, min }) {
  if (stock === 0) return <Badge tone="danger">Agotado</Badge>;
  if (stock <= min) return <Badge tone="warn">Bajo · {int(stock)}</Badge>;
  return <Badge>{int(stock)}</Badge>;
}

/** Consulta sin conexión: catálogo guardado por el service worker. */
function OfflineCatalog({ search }) {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    get('/inventory/catalog/offline').then(setData).catch(setError);
  }, []);
  if (error) return <Alert tone="warn">Sin conexión y sin catálogo guardado en este dispositivo.</Alert>;
  if (!data) return <Spinner />;
  const s = search.toLowerCase();
  const rows = data.products.filter((p) => !s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s));
  return (
    <>
      <Alert tone="warn">Consulta sin conexión: catálogo guardado el {dateTime(data.generatedAt)}. Existencias y precios pueden haber cambiado.</Alert>
      <div style={{ height: 12 }} />
      <Card flush>
        <Table
          rows={rows.slice(0, 200)}
          onRowClick={(r) => navigate(`/inventario/${r.id}`)}
          columns={[
            { key: 'sku', label: 'SKU', render: (r) => <span className="mono">{r.sku}</span> },
            { key: 'name', label: 'Producto', render: (r) => <><div className="strong">{r.name}</div><div className="small muted">{[r.brand, r.model, r.category].filter(Boolean).join(' · ')}</div></> },
            { key: 'sale_price', label: 'Precio', num: true, render: (r) => money(r.sale_price) },
            { key: 'stock', label: 'Existencia', num: true, render: (r) => <StockBadge stock={r.stock} min={r.min_stock} /> },
          ]}
        />
      </Card>
    </>
  );
}

export default function Products() {
  const { can } = useAuth();
  const online = useOnline();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') || '');
  const debounced = useDebounced(search);
  const [page, setPage] = useState(1);
  const [showForm, setShowForm] = useState(params.get('nuevo') === '1' && can('inventory.manage'));
  const stock = params.get('stock') || '';
  const categoryId = params.get('categoria') || '';
  const type = params.get('tipo') || '';
  const refurbish = params.get('reacondicionamiento') === '1' ? 'pending' : '';
  const categories = useApi('/inventory/categories');
  const path = `/inventory/products${qs({ search: debounced, stock, categoryId, type, refurbish, page, pageSize: 25 })}`;
  const { data, error, loading, reload } = useApi(online ? path : null);
  const showCost = can('inventory.view_cost');

  useEffect(() => { setPage(1); }, [debounced, stock, categoryId, type, refurbish]);
  const setFilter = (k, v) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    p.delete('nuevo');
    setParams(p, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Inventario"
        subtitle="Productos, existencias y precios."
        actions={(
          <>
            <LinkButton to="/inventario/movimientos" icon={ArrowLeftRight}>Movimientos</LinkButton>
            {can('inventory.manage') && <LinkButton to="/inventario/catalogos" icon={Tags}>Categorías y marcas</LinkButton>}
            {can('inventory.manage') && <Button variant="primary" icon={Plus} onClick={() => setShowForm(true)} disabled={!online}>Nuevo producto</Button>}
          </>
        )}
      />
      <div className="filters">
        <div className="grow" style={{ position: 'relative' }}>
          <Input placeholder="Buscar por nombre, SKU o modelo…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar productos" />
        </div>
        {online && (
          <>
            <Select value={stock} onChange={(e) => setFilter('stock', e.target.value)} aria-label="Existencias">
              <option value="">Todas las existencias</option>
              <option value="low">Stock bajo</option>
              <option value="out">Agotados</option>
              <option value="ok">Stock correcto</option>
            </Select>
            <Select value={categoryId} onChange={(e) => setFilter('categoria', e.target.value)} aria-label="Categoría">
              <option value="">Todas las categorías</option>
              {(categories.data || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Select value={type} onChange={(e) => setFilter('tipo', e.target.value)} aria-label="Tipo">
              <option value="">Todos los tipos</option>
              {Object.entries(PRODUCT_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
            <Select value={refurbish ? '1' : ''} onChange={(e) => setFilter('reacondicionamiento', e.target.value)} aria-label="Reacondicionamiento">
              <option value="">Todo el inventario</option>
              <option value="1">Pendientes de reacondicionamiento</option>
            </Select>
          </>
        )}
      </div>

      {!online ? <OfflineCatalog search={search} /> : (
        <Card flush>
          {loading && !data && <Spinner />}
          <ErrorState error={error} onRetry={reload} />
          {data && (
            <>
              <Table
                rows={data.rows}
                onRowClick={(r) => navigate(`/inventario/${r.id}`)}
                empty={<Empty icon={Search} title="No se encontraron productos">Ajusta la búsqueda o los filtros.</Empty>}
                columns={[
                  {
                    key: 'img', label: '', width: 56,
                    render: (r) => (r.image_id
                      ? <img className="thumb" src={fileUrl(r.image_id)} alt="" loading="lazy" />
                      : <span className="thumb"><ImageOff aria-hidden /></span>),
                  },
                  { key: 'name', label: 'Producto', render: (r) => <><div className="strong">{r.name}</div><div className="small muted"><span className="mono">{r.sku}</span>{r.brand && ` · ${r.brand}`}{r.model && ` ${r.model}`}</div>{['pending', 'in_progress'].includes(r.refurbish_status) && <Badge tone="warn">Reacondicionamiento {r.refurbish_status === 'pending' ? 'pendiente' : 'en proceso'}</Badge>}</> },
                  { key: 'category', label: 'Categoría', render: (r) => r.category || <span className="muted">—</span> },
                  { key: 'type', label: 'Tipo', render: (r) => PRODUCT_TYPE[r.product_type] },
                  ...(showCost ? [{ key: 'cost', label: 'Compra', num: true, render: (r) => money(r.cost_price) }] : []),
                  { key: 'price', label: 'Venta', num: true, render: (r) => <span className="strong">{money(r.sale_price)}</span> },
                  { key: 'stock', label: 'Existencia', num: true, render: (r) => <StockBadge stock={r.stock} min={r.min_stock} /> },
                ]}
              />
              <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
            </>
          )}
        </Card>
      )}
      {!online && <p className="small muted" style={{ marginTop: 10 }}><CloudOff size={14} aria-hidden /> Para registrar o editar productos se requiere conexión.</p>}
      <ProductForm open={showForm} onClose={() => setShowForm(false)} onSaved={(id) => navigate(`/inventario/${id}`)} />
    </>
  );
}
