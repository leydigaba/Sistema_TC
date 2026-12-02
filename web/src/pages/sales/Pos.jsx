import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2, CloudUpload, Minus, PackageSearch, Plus, Printer, ShoppingCart, Trash2,
} from 'lucide-react';
import { useAuth } from '../../auth';
import { get, qs, newKey, openPdf } from '../../lib/api';
import { submitOrQueue } from '../../pwa/outbox';
import { useApi, useDebounced, useOnline } from '../../lib/hooks';
import { money, cents, fromCents } from '../../lib/format';
import {
  Alert, Button, Card, Check, Empty, Field, Input, Modal, PageHeader, Segmented, Spinner, useToast,
} from '../../components/ui';
import CustomerPicker from '../../components/CustomerPicker';
import PaymentFields, { EMPTY_PAYMENT, paymentCovers, toApiPayment } from '../../components/PaymentFields';

function SerialPicker({ product, onClose, onPick }) {
  const [list, setList] = useState(null);
  const [picked, setPicked] = useState([]);
  useEffect(() => {
    if (product) { setPicked([]); get(`/inventory/products/${product.id}/serials`).then(setList).catch(() => setList([])); }
  }, [product]);
  return (
    <Modal open={Boolean(product)} title="Selecciona número(s) de serie" subtitle={product?.name} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={!picked.length} onClick={() => onPick(picked)}>Agregar {picked.length || ''}</Button></>}
    >
      {!list ? <Spinner /> : list.length === 0 ? <Empty title="Sin series disponibles" /> : (
        <div className="stack" style={{ gap: 8 }}>
          {list.map((s) => (
            <Check key={s.id} label={<span className="mono">{s.serial}</span>} checked={picked.some((p) => p.id === s.id)}
              onChange={(e) => setPicked(e.target.checked ? [...picked, s] : picked.filter((p) => p.id !== s.id))}
            />
          ))}
        </div>
      )}
    </Modal>
  );
}

export default function Pos() {
  const { can, user } = useAuth();
  const online = useOnline();
  const toast = useToast();
  const settings = useApi('/settings');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search, 250);
  const [results, setResults] = useState(null);
  const [cart, setCart] = useState([]);
  const [customer, setCustomer] = useState(null);
  const [discount, setDiscount] = useState({ type: 'percent', value: '' });
  const [payment, setPayment] = useState(EMPTY_PAYMENT);
  const [serialFor, setSerialFor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const keyRef = useRef(newKey()); // misma clave mientras no cambie el carrito: evita ventas duplicadas
  const searchRef = useRef(null);

  useEffect(() => {
    if (online) {
      get(`/inventory/products${qs({ search: debounced, stock: 'available', pageSize: 24 })}`)
        .then((r) => setResults(r.rows)).catch(() => setResults([]));
      return;
    }
    // Sin conexión: búsqueda sobre el catálogo guardado en el dispositivo.
    get('/inventory/catalog/offline').then((c) => {
      const q = debounced.trim().toLowerCase();
      setResults(c.products.filter((p) => p.stock > 0 && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q))).slice(0, 24));
    }).catch(() => setResults([]));
  }, [debounced, online]);

  const unavailable = (p) => {
    if (['pending', 'in_progress'].includes(p.refurbish_status)) return 'En reacondicionamiento';
    if (!online && p.track_serial) return 'Requiere conexión (serie)';
    return null;
  };

  const renewKey = () => { keyRef.current = newKey(); };

  const add = (p, serials = []) => {
    renewKey();
    setError(null);
    setCart((c) => {
      const ex = c.find((l) => l.product.id === p.id);
      if (p.track_serial) {
        const merged = [...(ex?.serials || []), ...serials.filter((s) => !ex?.serials.some((x) => x.id === s.id))];
        return ex ? c.map((l) => (l === ex ? { ...l, serials: merged, quantity: merged.length } : l)) : [...c, { product: p, quantity: merged.length, serials: merged }];
      }
      if (ex) return c.map((l) => (l === ex ? { ...l, quantity: Math.min(l.quantity + 1, p.stock) } : l));
      return [...c, { product: p, quantity: 1, serials: [] }];
    });
  };
  const setQty = (id, q) => { renewKey(); setCart((c) => c.map((l) => (l.product.id === id ? { ...l, quantity: Math.max(1, Math.min(q, l.product.stock)) } : l))); };
  const remove = (id) => { renewKey(); setCart((c) => c.filter((l) => l.product.id !== id)); };

  // Vista previa (el servidor recalcula todo con sus propios precios)
  const totals = useMemo(() => {
    const s = settings.data;
    const subtotal = cart.reduce((a, l) => a + cents(l.product.sale_price) * l.quantity, 0);
    let disc = 0;
    if (Number(discount.value) > 0) disc = discount.type === 'percent' ? Math.round((subtotal * Number(discount.value)) / 100) : cents(discount.value);
    disc = Math.min(disc, subtotal);
    const net = subtotal - disc;
    const rate = Number(s?.tax_rate || 0);
    const include = s?.prices_include_tax ?? true;
    const tax = include ? net - Math.round(net / (1 + rate)) : Math.round(net * rate);
    const total = include ? net : net + tax;
    return { subtotal, disc, tax, total, pct: subtotal ? (disc / subtotal) * 100 : 0 };
  }, [cart, discount, settings.data]);

  const maxDisc = Number(settings.data?.max_employee_discount ?? 0);
  const discountTooHigh = !user.isAdmin && totals.pct > maxDisc + 1e-9;
  const totalStr = fromCents(totals.total).toFixed(2);

  const checkout = async () => {
    setBusy(true);
    setError(null);
    try {
      const units = cart.reduce((a, l) => a + l.quantity, 0);
      const res = await submitOrQueue('/sales', {
        customer_id: customer?.id ?? null,
        items: cart.map((l) => ({ product_id: l.product.id, quantity: l.quantity, serial_ids: l.serials.map((s) => s.id) })),
        discount: Number(discount.value) > 0 ? { type: discount.type, value: Number(discount.value) } : undefined,
        payments: [toApiPayment(payment, totalStr)],
      }, {
        kind: 'sale', userId: user.id, idempotencyKey: keyRef.current,
        label: `${units} artículo(s) por ${money(fromCents(totals.total))}${customer ? ` · ${customer.first_name}` : ''}`,
      });
      const expectedChange = payment.method === 'cash' && payment.received !== '' ? Math.max(cents(payment.received) - totals.total, 0) : 0;
      setDone(res.queued ? { queued: true, total: fromCents(totals.total), change_given: fromCents(expectedChange) } : res.data);
      setCart([]); setCustomer(null); setDiscount({ type: 'percent', value: '' }); setPayment(EMPTY_PAYMENT);
      renewKey();
    } catch (err) {
      setError(err.message);
      if (err.status === 409) get(`/inventory/products${qs({ search: debounced, stock: 'available', pageSize: 24 })}`).then((r) => setResults(r.rows)).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const canPay = cart.length > 0 && !discountTooHigh && paymentCovers(payment, totalStr) && totals.total >= 0;

  return (
    <>
      <PageHeader title="Venta de productos" subtitle="Busca productos por nombre o SKU y agrégalos al carrito." actions={<Link className="btn" to="/ventas/cobro-reparacion">¿Cobrar una reparación?</Link>} />
      {!online && (
        <div style={{ marginBottom: 12 }}>
          <Alert tone="warn">
            Sin conexión: la venta se guardará como <strong>pendiente</strong>. No se considera confirmada ni se genera ticket hasta que el
            servidor valide existencias y precios. Si algo cambió, verás el error en el panel de sincronización.
          </Alert>
        </div>
      )}
      <div className="pos">
        <Card>
          <Input ref={searchRef} placeholder="Buscar producto o escanear SKU…" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus aria-label="Buscar productos"
            onKeyDown={(e) => {
              // Lector de código de barras: Enter con coincidencia exacta de SKU agrega directo
              if (e.key === 'Enter' && results?.length) {
                const exact = results.find((r) => r.sku === search.trim().toUpperCase());
                const target = exact || (results.length === 1 ? results[0] : null);
                if (target && !target.track_serial && !unavailable(target)) { add(target); setSearch(''); }
              }
            }}
          />
          <div style={{ height: 14 }} />
          {!results ? <Spinner /> : results.length === 0 ? <Empty icon={PackageSearch} title="Sin productos disponibles" /> : (
            <div className="pos-results">
              {results.map((p) => {
                const inCart = cart.find((l) => l.product.id === p.id)?.quantity || 0;
                return (
                  <button key={p.id} type="button" className="pos-item" disabled={inCart >= p.stock || Boolean(unavailable(p))}
                    onClick={() => (p.track_serial ? setSerialFor(p) : add(p))}
                  >
                    <span className="small muted mono">{p.sku}</span>
                    {unavailable(p) && <span className="badge warn" style={{ justifySelf: 'start' }}>{unavailable(p)}</span>}
                    <span className="name">{p.name}</span>
                    <span className="row between"><span className="price">{money(p.sale_price)}</span><span className="small muted">{p.stock - inCart} disp.</span></span>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        <div className="cart-sticky">
          <Card title="Carrito" actions={cart.length > 0 && <Button size="sm" variant="ghost" onClick={() => { setCart([]); renewKey(); }}>Vaciar</Button>}>
            <div className="stack">
              {online
                ? <CustomerPicker value={customer} onChange={(c) => { setCustomer(c); renewKey(); }} allowGeneral />
                : <p className="small muted">Cliente: público general (la búsqueda de clientes requiere conexión).</p>}
              {cart.length === 0 ? <Empty icon={ShoppingCart} title="Carrito vacío">Selecciona productos de la lista.</Empty> : (
                <div>
                  {cart.map((l) => (
                    <div key={l.product.id} className="cart-line">
                      <div>
                        <div className="strong">{l.product.name}</div>
                        <div className="small muted">{money(l.product.sale_price)} c/u{l.serials.length > 0 && ` · S/N ${l.serials.map((s) => s.serial).join(', ')}`}</div>
                      </div>
                      <div className="strong right">{money(fromCents(cents(l.product.sale_price) * l.quantity))}</div>
                      <div className="row">
                        {l.product.track_serial ? <Button size="sm" onClick={() => setSerialFor(l.product)}>Series ({l.quantity})</Button> : (
                          <div className="qty">
                            <button type="button" aria-label="Menos" onClick={() => setQty(l.product.id, l.quantity - 1)}><Minus size={14} /></button>
                            <input aria-label="Cantidad" type="number" value={l.quantity} min={1} max={l.product.stock} onChange={(e) => setQty(l.product.id, Number(e.target.value) || 1)} />
                            <button type="button" aria-label="Más" onClick={() => setQty(l.product.id, l.quantity + 1)}><Plus size={14} /></button>
                          </div>
                        )}
                      </div>
                      <div className="right"><Button size="sm" variant="ghost" icon={Trash2} aria-label="Quitar" onClick={() => remove(l.product.id)} /></div>
                    </div>
                  ))}
                </div>
              )}
              {can('sales.discount') && cart.length > 0 && (
                <Field label="Descuento" help={user.isAdmin ? null : `Máximo ${maxDisc}% sin autorización.`} error={discountTooHigh ? `Excede el ${maxDisc}% permitido.` : null}>
                  <div className="row" style={{ flexWrap: 'nowrap' }}>
                    <Segmented label="Tipo de descuento" value={discount.type} onChange={(t) => { setDiscount({ ...discount, type: t }); renewKey(); }} options={[{ value: 'percent', label: '%' }, { value: 'amount', label: '$' }]} />
                    <Input type="number" min="0" step="0.01" value={discount.value} onChange={(e) => { setDiscount({ ...discount, value: e.target.value }); renewKey(); }} />
                  </div>
                </Field>
              )}
              <div className="totals">
                <div className="line"><span>Subtotal</span><span>{money(fromCents(totals.subtotal))}</span></div>
                {totals.disc > 0 && <div className="line"><span>Descuento</span><span>−{money(fromCents(totals.disc))}</span></div>}
                <div className="line muted"><span>IVA {settings.data?.prices_include_tax ? 'incluido' : ''} ({Number(settings.data?.tax_rate || 0) * 100}%)</span><span>{money(fromCents(totals.tax))}</span></div>
                <div className="line grand"><span>Total</span><span>{money(fromCents(totals.total))}</span></div>
              </div>
              {cart.length > 0 && <PaymentFields value={payment} onChange={(p) => { setPayment(p); renewKey(); }} amount={totalStr} />}
              {error && <Alert tone="error">{error}</Alert>}
              <Button variant="primary" size="lg" block loading={busy} disabled={!canPay} onClick={checkout}>
                Cobrar {cart.length > 0 && money(fromCents(totals.total))}
              </Button>
            </div>
          </Card>
        </div>
      </div>

      <SerialPicker product={serialFor} onClose={() => setSerialFor(null)} onPick={(s) => { add(serialFor, s); setSerialFor(null); }} />
      <Modal open={Boolean(done)} title={done?.queued ? 'Venta pendiente de confirmación' : 'Venta registrada'} onClose={() => { setDone(null); searchRef.current?.focus(); }}
        footer={done?.queued ? <Button variant="primary" onClick={() => setDone(null)}>Nueva venta</Button> : (
          <>
            <Link to={`/ventas/${done?.id}`} className="btn">Ver detalle</Link>
            <Button icon={Printer} onClick={() => openPdf(`/sales/${done.id}/ticket.pdf`).catch((e) => toast(e.message, 'error'))}>Imprimir ticket</Button>
            <Button variant="primary" onClick={() => setDone(null)}>Nueva venta</Button>
          </>
        )}
      >
        {done?.queued && (
          <div className="stack" style={{ textAlign: 'center', justifyItems: 'center' }}>
            <CloudUpload size={44} color="var(--warning)" aria-hidden />
            <div>Total estimado: <strong>{money(done.total)}</strong></div>
            {Number(done.change_given) > 0 && <div>Cambio estimado: <strong>{money(done.change_given)}</strong></div>}
            <Alert tone="warn">
              Se guardó en este dispositivo y se enviará al recuperar la conexión. <strong>No está confirmada</strong>: el folio y el ticket
              se generan cuando el servidor valida la venta. Revisa su estado en el ícono de sincronización.
            </Alert>
          </div>
        )}
        {done && !done.queued && (
          <div className="stack" style={{ textAlign: 'center', justifyItems: 'center' }}>
            <CheckCircle2 size={48} color="var(--salmon-600)" aria-hidden />
            <div className="muted">Folio</div>
            <div className="strong" style={{ fontSize: '1.4rem' }}>{done.folio}</div>
            <div>Total: <strong>{money(done.total)}</strong></div>
            {Number(done.change_given) > 0 && <div style={{ fontSize: '1.2rem' }}>Cambio: <strong>{money(done.change_given)}</strong></div>}
          </div>
        )}
      </Modal>
    </>
  );
}
