import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeftRight, CloudOff, ImagePlus, Pencil, ShieldQuestion, Star, Trash2, Wrench,
} from 'lucide-react';
import { useAuth } from '../../auth';
import { api, del, get, post, fileUrl, qs } from '../../lib/api';
import { useApi, useOnline } from '../../lib/hooks';
import { money, int, dateTime } from '../../lib/format';
import { PRODUCT_TYPE, MOVEMENT_TYPE } from '../../lib/labels';
import {
  Alert, Badge, Button, Card, Empty, ErrorState, Field, Input, Modal, PageHeader, Pager, Select, Spinner, Table, Textarea, useToast,
} from '../../components/ui';
import ProductForm, { CONDITION, REFURBISH } from './ProductForm';
import MovementForm from './MovementForm';
import { StockBadge } from './Products';

export function referenceLink(m) {
  if (!m.reference_folio) return m.reason || '—';
  const to = m.reference_type === 'sale' ? `/ventas/${m.reference_id}` : m.reference_type === 'purchase' ? `/compras/${m.reference_id}` : `/reparaciones/${m.reference_id}`;
  return <Link to={to}>{m.reference_folio}</Link>;
}

/** Vista sin conexión: datos del catálogo guardado y movimientos que quedan pendientes. */
function OfflineProductDetail({ id, allowedMoves }) {
  const [p, setP] = useState(undefined);
  const [move, setMove] = useState(false);
  useEffect(() => {
    get('/inventory/catalog/offline').then((c) => setP(c.products.find((x) => String(x.id) === String(id)) || null)).catch(() => setP(null));
  }, [id]);
  if (p === undefined) return <Spinner />;
  if (!p) return <Alert tone="warn">Sin conexión y el producto no está en el catálogo guardado de este dispositivo.</Alert>;
  const moves = allowedMoves.filter((m) => !(p.track_serial && m === 'manual_out'));
  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Inventario', to: '/inventario' }, { label: p.sku }]}
        title={p.name}
        subtitle={[PRODUCT_TYPE[p.product_type], p.brand, p.model].filter(Boolean).join(' · ')}
        actions={moves.length > 0 && <Button icon={ArrowLeftRight} onClick={() => setMove(true)}>Entrada / salida</Button>}
      />
      <Alert tone="warn"><CloudOff size={16} aria-hidden /> Consulta sin conexión: datos del catálogo guardado. Los movimientos que registres quedarán pendientes de confirmar.</Alert>
      <div className="grid cols-3" style={{ marginTop: 16 }}>
        <div className="card stat"><div><div className="label">Existencia (guardada)</div><div className="value">{int(p.stock)}</div><div className="hint"><StockBadge stock={p.stock} min={p.min_stock} /></div></div></div>
        <div className="card stat"><div><div className="label">Precio de venta</div><div className="value">{money(p.sale_price)}</div></div></div>
        <div className="card stat"><div><div className="label">Reacondicionamiento</div><div className="value" style={{ fontSize: '1.1rem' }}>{REFURBISH[p.refurbish_status]}</div></div></div>
      </div>
      {moves.length > 0 && <MovementForm open={move} product={p} allowed={moves} onClose={() => setMove(false)} onSaved={() => {}} />}
    </>
  );
}

function RefurbishCard({ p, canEdit, onSaved }) {
  const [status, setStatus] = useState(p.refurbish_status);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { setStatus(p.refurbish_status); setNotes(''); }, [p]);
  const tone = { pending: 'warn', in_progress: 'accent', done: '', not_required: 'outline' }[p.refurbish_status];
  const save = async () => {
    setBusy(true);
    try {
      await post(`/inventory/products/${p.id}/refurbish`, { status, notes: notes || null });
      toast('Reacondicionamiento actualizado.');
      onSaved();
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Card title="Condición y reacondicionamiento" actions={<Badge tone={tone} icon={Wrench}>{REFURBISH[p.refurbish_status]}</Badge>}>
      <dl className="kv">
        <dt>Condición</dt><dd>{CONDITION[p.condition]}</dd>
        {p.refurbish_updated_at && <><dt>Actualizado</dt><dd>{dateTime(p.refurbish_updated_at)}</dd></>}
        {p.refurbish_notes && <><dt>Notas</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{p.refurbish_notes}</dd></>}
      </dl>
      {['pending', 'in_progress'].includes(p.refurbish_status) && <div style={{ marginTop: 10 }}><Alert tone="warn">No se puede vender hasta terminar el reacondicionamiento.</Alert></div>}
      {canEdit && (
        <div className="stack" style={{ marginTop: 12 }}>
          <Field label="Cambiar estado">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {Object.entries(REFURBISH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="Notas del trabajo"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
          <Button variant="primary" loading={busy} disabled={status === p.refurbish_status && !notes.trim()} onClick={save}>Guardar</Button>
        </div>
      )}
    </Card>
  );
}

function RequestAdjustment({ open, product, onClose }) {
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (open) { setCounted(''); setReason(''); setError(null); } }, [open]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await post('/approvals', { kind: 'inventory_adjustment', product_id: product.id, counted_quantity: Number(counted), reason });
      toast('Solicitud de ajuste enviada para autorización.');
      onClose();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} title="Solicitar ajuste de inventario" subtitle={`${product.sku} · existencia registrada ${product.stock}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={counted === '' || Number(counted) === product.stock || reason.trim().length < 5} onClick={submit}>Enviar solicitud</Button></>}
    >
      <div className="stack">
        <Field label="Existencia contada físicamente" required><Input type="number" min="0" step="1" value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
        <Field label="Motivo" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
        <Alert>Un administrador revisará la solicitud. Recibirás una notificación con la respuesta.</Alert>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

export default function ProductDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data: p, error, loading, reload } = useApi(`/inventory/products/${id}`);
  const [page, setPage] = useState(1);
  const moves = useApi(can('inventory.view') ? `/inventory/movements${qs({ productId: id, page, pageSize: 15 })}` : null);
  const [edit, setEdit] = useState(false);
  const [move, setMove] = useState(false);
  const [askAdjust, setAskAdjust] = useState(false);
  const online = useOnline();
  const fileRef = useRef(null);
  const [uploading, setUploading] = useState(false);

  const allowedMoves = [
    ...(can('inventory.move') ? ['manual_in', 'manual_out'] : []),
    ...(can('inventory.adjust') ? ['adjustment'] : []),
  ];
  if ((error?.code === 'OFFLINE' || (!online && !p))) return <OfflineProductDetail id={id} allowedMoves={allowedMoves} />;
  if (loading && !p) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!p) return null;
  const refresh = () => { reload(); moves.reload(); };

  const upload = async (files) => {
    if (!files?.length) return;
    const form = new FormData();
    [...files].forEach((f) => form.append('images', f));
    setUploading(true);
    try {
      await api(`/inventory/products/${p.id}/images`, { method: 'POST', form });
      toast('Imagen agregada.');
      reload();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Inventario', to: '/inventario' }, { label: p.sku }]}
        title={p.name}
        subtitle={[PRODUCT_TYPE[p.product_type], p.brand, p.model].filter(Boolean).join(' · ')}
        actions={(
          <>
            {allowedMoves.length > 0 && <Button icon={ArrowLeftRight} onClick={() => setMove(true)}>Entrada / salida</Button>}
            {!can('inventory.adjust') && can('approvals.request') && !p.track_serial && <Button icon={ShieldQuestion} onClick={() => setAskAdjust(true)}>Solicitar ajuste</Button>}
            {can('inventory.manage') && <Button variant="primary" icon={Pencil} onClick={() => setEdit(true)}>Editar</Button>}
          </>
        )}
      />
      <div className="grid sidebar-right">
        <div className="stack">
          <div className="grid cols-3">
            <div className="card stat"><div><div className="label">Existencia</div><div className="value">{int(p.stock)}</div><div className="hint"><StockBadge stock={p.stock} min={p.min_stock} /> mínimo {p.min_stock}</div></div></div>
            <div className="card stat"><div><div className="label">Precio de venta</div><div className="value">{money(p.sale_price)}</div>{p.cost_price != null && <div className="hint">Compra: {money(p.cost_price)}</div>}</div></div>
            <div className="card stat"><div><div className="label">Vendidos / usados</div><div className="value">{int(p.stats.units_sold)}</div><div className="hint">{int(p.stats.units_used_in_repairs)} en reparaciones</div></div></div>
          </div>
          <Card title="Historial de movimientos" flush>
            {moves.loading && !moves.data ? <Spinner /> : (
              <>
                <Table
                  rows={moves.data?.rows || []}
                  empty={<Empty title="Sin movimientos" />}
                  columns={[
                    { key: 'date', label: 'Fecha', render: (m) => <span className="nowrap">{dateTime(m.created_at)}</span> },
                    { key: 'type', label: 'Tipo', render: (m) => MOVEMENT_TYPE[m.movement_type] },
                    { key: 'qty', label: 'Cantidad', num: true, render: (m) => <span className="strong">{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</span> },
                    { key: 'after', label: 'Existencia', num: true, render: (m) => `${m.stock_before} → ${m.stock_after}` },
                    { key: 'ref', label: 'Referencia', render: referenceLink },
                    { key: 'user', label: 'Usuario', render: (m) => m.user_name },
                  ]}
                />
                <Pager page={page} pageSize={15} total={moves.data?.total || 0} onPage={setPage} />
              </>
            )}
          </Card>
        </div>
        <div className="stack">
          <Card
            title="Imágenes"
            actions={can('inventory.manage') && (
              <>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => upload(e.target.files)} />
                <Button size="sm" icon={ImagePlus} loading={uploading} onClick={() => fileRef.current?.click()}>Agregar</Button>
              </>
            )}
          >
            {p.images.length === 0 ? <Empty title="Sin imágenes">JPG, PNG o WEBP, máximo 5 MB.</Empty> : (
              <div className="photos">
                {p.images.map((img) => (
                  <figure key={img.file_id}>
                    <img src={fileUrl(img.file_id)} alt={p.name} loading="lazy" />
                    {img.is_primary && <span className="tag badge accent">Principal</span>}
                    {can('inventory.manage') && (
                      <div style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 4 }}>
                        {!img.is_primary && <Button size="sm" icon={Star} aria-label="Hacer principal" onClick={async () => { await post(`/inventory/products/${p.id}/images/${img.file_id}/primary`); reload(); }} />}
                        <Button size="sm" variant="danger" icon={Trash2} aria-label="Eliminar imagen" onClick={async () => { await del(`/inventory/products/${p.id}/images/${img.file_id}`); reload(); }} />
                      </div>
                    )}
                  </figure>
                ))}
              </div>
            )}
          </Card>
          <Card title="Información">
            <dl className="kv">
              <dt>SKU</dt><dd className="mono">{p.sku}</dd>
              <dt>Categoría</dt><dd>{p.category || '—'}</dd>
              <dt>Marca</dt><dd>{p.brand || '—'}</dd>
              <dt>Modelo</dt><dd>{p.model || '—'}</dd>
              <dt>Proveedor</dt><dd>{p.supplier_id ? <Link to={`/proveedores/${p.supplier_id}`}>{p.supplier}</Link> : '—'}</dd>
              <dt>Ubicación</dt><dd>{p.location || '—'}</dd>
              <dt>Serie</dt><dd>{p.track_serial ? 'Controlado por número de serie' : 'No aplica'}</dd>
              <dt>Estado</dt><dd>{p.active ? <Badge tone="accent">Activo</Badge> : <Badge tone="danger">Inactivo</Badge>}</dd>
              <dt>Alta</dt><dd>{dateTime(p.created_at)}{p.created_by_name && ` · ${p.created_by_name}`}</dd>
            </dl>
            {p.description && <><div className="divider" /><p style={{ whiteSpace: 'pre-wrap' }}>{p.description}</p></>}
          </Card>
          <RefurbishCard p={p} canEdit={can('inventory.refurbish') || can('inventory.manage')} onSaved={reload} />
          {p.track_serial && (
            <Card title="Números de serie" subtitle={`${p.serials.filter((s) => s.status === 'in_stock').length} disponibles`}>
              <div className="row" style={{ gap: 6 }}>
                {p.serials.map((s) => (
                  <Badge key={s.id} tone={s.status === 'in_stock' ? 'accent' : 'outline'}>
                    <span className="mono">{s.serial}</span>{s.status !== 'in_stock' && ` · ${{ sold: 'vendida', used: 'usada', removed: 'baja' }[s.status]}`}
                  </Badge>
                ))}
                {!p.serials.length && <span className="muted small">Sin series registradas.</span>}
              </div>
            </Card>
          )}
        </div>
      </div>
      <ProductForm open={edit} product={p} onClose={() => setEdit(false)} onSaved={refresh} />
      {allowedMoves.length > 0 && <MovementForm open={move} product={p} allowed={allowedMoves} onClose={() => setMove(false)} onSaved={refresh} />}
      <RequestAdjustment open={askAdjust} product={p} onClose={() => setAskAdjust(false)} />
    </>
  );
}
