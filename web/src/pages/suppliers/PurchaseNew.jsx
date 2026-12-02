import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { get, qs, newKey } from '../../lib/api';
import { submitOrQueue } from '../../pwa/outbox';
import { useAuth } from '../../auth';
import { useApi, useDebounced, useOnline } from '../../lib/hooks';
import { money, cents, fromCents } from '../../lib/format';
import {
  Alert, Button, Card, Check, Empty, Field, Input, PageHeader, Select, Textarea, useToast,
} from '../../components/ui';

export default function PurchaseNew() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const online = useOnline();
  const suppliers = useApi('/suppliers/options'); // disponible sin conexión (caché)
  const [supplierId, setSupplierId] = useState(params.get('proveedor') || '');
  const [invoice, setInvoice] = useState('');
  const [notes, setNotes] = useState('');
  const [receiveNow, setReceiveNow] = useState(true);
  const [items, setItems] = useState([]);
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search, 250);
  const [results, setResults] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef(newKey());

  useEffect(() => {
    if (!debounced.trim()) { setResults([]); return; }
    if (online) {
      get(`/inventory/products${qs({ search: debounced, pageSize: 8 })}`).then((r) => setResults(r.rows)).catch(() => setResults([]));
    } else {
      const q = debounced.toLowerCase();
      get('/inventory/catalog/offline')
        .then((c) => setResults(c.products.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)).slice(0, 8)))
        .catch(() => setResults([]));
    }
  }, [debounced, online]);

  const add = (p) => {
    if (items.some((i) => i.product.id === p.id)) return;
    setItems([...items, { product: p, quantity: 1, unit_cost: p.cost_price ?? '', serials: '' }]);
    setSearch('');
    keyRef.current = newKey();
  };
  const update = (id, patchObj) => { setItems(items.map((i) => (i.product.id === id ? { ...i, ...patchObj } : i))); keyRef.current = newKey(); };
  const total = items.reduce((a, i) => a + cents(i.unit_cost) * Number(i.quantity || 0), 0);
  const serialsOf = (i) => i.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  const serialsOk = items.every((i) => !i.product.track_serial || !receiveNow || serialsOf(i).length === Number(i.quantity));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const supplier = suppliers.data?.find((s) => String(s.id) === String(supplierId));
      const res = await submitOrQueue('/purchases', {
        supplier_id: Number(supplierId), invoice_ref: invoice || null, notes: notes || null, receive_now: receiveNow,
        items: items.map((i) => ({ product_id: i.product.id, quantity: Number(i.quantity), unit_cost: Number(i.unit_cost || 0), serials: i.product.track_serial ? serialsOf(i) : [] })),
      }, {
        kind: 'purchase', userId: user.id, idempotencyKey: keyRef.current,
        label: `${supplier?.business_name || 'Proveedor'} · ${items.length} producto(s) · ${money(fromCents(total))}`,
      });
      if (res.queued) {
        toast('Sin conexión: la compra quedó pendiente; las existencias cambiarán cuando el servidor la confirme.');
        navigate('/compras');
        return;
      }
      toast(receiveNow ? `Compra ${res.data.folio} recibida: existencias actualizadas.` : `Compra ${res.data.folio} registrada como pendiente.`);
      navigate(`/compras/${res.data.id}`);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader crumbs={[{ label: 'Compras', to: '/compras' }, { label: 'Nueva' }]} title="Registrar compra / entrada de productos" />
      <div className="grid sidebar-right">
        <Card title="Productos">
          <div className="stack">
            <Field label="Agregar producto" help="Si el producto no existe, regístralo primero en Inventario.">
              <div style={{ position: 'relative' }}>
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nombre o SKU" />
                {results.length > 0 && (
                  <div className="dropdown" style={{ left: 0, right: 'auto', width: '100%' }}>
                    <div className="list">
                      {results.map((p) => (
                        <button key={p.id} type="button" className="menu-item" onClick={() => add(p)}>
                          <div><div className="strong">{p.name}</div><div className="small muted"><span className="mono">{p.sku}</span> · existencia {p.stock}</div></div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Field>
            {items.length === 0 ? <Empty title="Sin productos en la compra" /> : items.map((i) => (
              <div key={i.product.id} className="card" style={{ padding: 12, boxShadow: 'none' }}>
                <div className="row between">
                  <div><div className="strong">{i.product.name}</div><div className="small muted mono">{i.product.sku}</div></div>
                  <Button size="sm" variant="ghost" icon={Trash2} aria-label="Quitar" onClick={() => setItems(items.filter((x) => x !== i))} />
                </div>
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <Field label="Cantidad"><Input type="number" min="1" step="1" value={i.quantity} onChange={(e) => update(i.product.id, { quantity: e.target.value })} /></Field>
                  <Field label="Costo unitario"><Input type="number" min="0" step="0.01" value={i.unit_cost} onChange={(e) => update(i.product.id, { unit_cost: e.target.value })} /></Field>
                  {i.product.track_serial && (
                    <Field label={`Números de serie (${serialsOf(i).length}/${i.quantity})`} className="full" help="Uno por línea. Obligatorios al recibir.">
                      <Textarea rows={3} value={i.serials} onChange={(e) => update(i.product.id, { serials: e.target.value })} />
                    </Field>
                  )}
                </div>
                <div className="right small">Importe: <strong>{money(fromCents(cents(i.unit_cost) * Number(i.quantity || 0)))}</strong></div>
              </div>
            ))}
          </div>
        </Card>
        <div className="stack cart-sticky">
          <Card title="Datos de la compra">
            <div className="stack">
              <Field label="Proveedor" required>
                <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Selecciona…</option>
                  {(suppliers.data || []).map((s) => <option key={s.id} value={s.id}>{s.business_name}</option>)}
                </Select>
              </Field>
              <Field label="Factura / remisión"><Input value={invoice} onChange={(e) => setInvoice(e.target.value)} maxLength={60} /></Field>
              <Field label="Notas"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={1000} /></Field>
              <Check label="Confirmar recepción ahora (suma existencias)" checked={receiveNow} onChange={(e) => setReceiveNow(e.target.checked)} />
              <div className="totals"><div className="line grand"><span>Total</span><span>{money(fromCents(total))}</span></div></div>
              {!serialsOk && <Alert tone="warn">Captura todos los números de serie o desmarca la recepción inmediata.</Alert>}
              {error && <Alert tone="error">{error}</Alert>}
              <Button variant="primary" size="lg" block loading={busy} disabled={!supplierId || !items.length || !serialsOk || items.some((i) => Number(i.quantity) < 1)} onClick={submit}>
                {receiveNow ? 'Registrar y recibir' : 'Registrar como pendiente'}
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
