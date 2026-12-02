import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Ban, Camera, Plus, Printer, Receipt, Save, Trash2,
} from 'lucide-react';
import { useAuth } from '../../auth';
import {
  api, del, get, patch, post, qs, fileUrl, openPdf,
} from '../../lib/api';
import { useApi, useDebounced } from '../../lib/hooks';
import { money, dateTime, date, fullName } from '../../lib/format';
import {
  REPAIR_STATUS, REPAIR_FLOW, EQUIPMENT_TYPE, PAYMENT_METHOD,
} from '../../lib/labels';
import {
  Alert, Badge, Button, Card, ConfirmDialog, Empty, ErrorState, Field, Input, LinkButton, Modal, PageHeader,
  Segmented, Select, Spinner, Table, Tabs, Textarea, useToast,
} from '../../components/ui';
import { RepairStatus } from './Repairs';

const CLOSED = ['delivered', 'cancelled'];

function StatusModal({ open, repair, onClose, onDone }) {
  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setStatus(''); setNote(''); setError(null); } }, [open]);
  const options = [...REPAIR_FLOW, 'cancelled'].filter((s) => s !== repair.status);
  const save = async () => {
    setBusy(true);
    setError(null);
    try { await post(`/repairs/${repair.id}/status`, { status, note: note || null }); onDone(); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} title="Cambiar estado" subtitle={`Estado actual: ${REPAIR_STATUS[repair.status]}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant={status === 'cancelled' ? 'danger' : 'primary'} loading={busy} disabled={!status} onClick={save}>Guardar</Button></>}
    >
      <div className="stack">
        <Field label="Nuevo estado" required>
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Selecciona…</option>
            {options.map((s) => <option key={s} value={s}>{REPAIR_STATUS[s]}</option>)}
          </Select>
        </Field>
        {status === 'delivered' && Number(repair.balance) > 0 && <Alert tone="warn">Hay un saldo pendiente de {money(repair.balance)}. Cóbralo antes de entregar.</Alert>}
        {status === 'cancelled' && <Alert tone="warn">Las refacciones usadas regresarán al inventario. Si hay pagos, un administrador debe anularlos primero.</Alert>}
        <Field label="Nota (opcional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} /></Field>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

function ItemModal({ open, repair, onClose, onDone }) {
  const [type, setType] = useState('labor');
  const services = useApi(open ? '/services' : null);
  const [serviceId, setServiceId] = useState('');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search, 250);
  const [products, setProducts] = useState([]);
  const [product, setProduct] = useState(null);
  const [serials, setSerials] = useState([]);
  const [serialId, setSerialId] = useState('');
  const [f, setF] = useState({ description: '', quantity: 1, unit_price: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (open) { setType('labor'); setServiceId(''); setProduct(null); setSearch(''); setF({ description: '', quantity: 1, unit_price: '' }); setError(null); } }, [open]);
  useEffect(() => {
    if (type !== 'part' || !open) return;
    get(`/inventory/products${qs({ search: debounced, stock: 'available', pageSize: 10 })}`).then((r) => setProducts(r.rows)).catch(() => setProducts([]));
  }, [debounced, type, open]);
  useEffect(() => {
    setSerialId('');
    if (product?.track_serial) get(`/inventory/products/${product.id}/serials`).then(setSerials).catch(() => setSerials([]));
  }, [product]);

  const pickService = (id) => {
    setServiceId(id);
    const s = services.data?.find((x) => String(x.id) === id);
    if (s) setF({ ...f, description: s.name, unit_price: s.default_price });
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { item_type: type, quantity: Number(f.quantity || 1) };
    if (f.description) body.description = f.description;
    if (f.unit_price !== '') body.unit_price = Number(f.unit_price);
    if (type === 'labor' && serviceId) body.service_id = Number(serviceId);
    if (type === 'part') { body.product_id = product?.id; if (serialId) { body.serial_id = Number(serialId); body.quantity = 1; } }
    try { await post(`/repairs/${repair.id}/items`, body); onDone(); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const valid = type === 'part' ? product && (!product.track_serial || serialId) : f.description.trim() && f.unit_price !== '';

  return (
    <Modal open={open} wide title="Agregar concepto de cobro" subtitle={repair.folio} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!valid} onClick={save}>Agregar</Button></>}
    >
      <div className="stack">
        <Segmented label="Tipo de concepto" value={type} onChange={setType}
          options={[{ value: 'labor', label: 'Mano de obra / servicio' }, { value: 'part', label: 'Refacción de inventario' }, { value: 'other', label: 'Otro cargo' }]}
        />
        {type === 'labor' && (
          <Field label="Servicio del catálogo">
            <Select value={serviceId} onChange={(e) => pickService(e.target.value)}>
              <option value="">Concepto libre</option>
              {(services.data || []).map((s) => <option key={s.id} value={s.id}>{s.name} · {money(s.default_price)}</option>)}
            </Select>
          </Field>
        )}
        {type === 'part' && (
          <>
            {!product ? (
              <Field label="Buscar refacción" help="Al agregarla se descuenta del inventario.">
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre o SKU" />
                <div className="stack" style={{ gap: 4, marginTop: 6, maxHeight: 220, overflowY: 'auto' }}>
                  {products.map((p) => (
                    <button key={p.id} type="button" className="pos-item" onClick={() => { setProduct(p); setF({ ...f, unit_price: p.sale_price }); }}>
                      <span className="row between"><span className="name">{p.name}</span><span className="price">{money(p.sale_price)}</span></span>
                      <span className="small muted"><span className="mono">{p.sku}</span> · {p.stock} disponibles</span>
                    </button>
                  ))}
                </div>
              </Field>
            ) : (
              <div className="row between card" style={{ padding: 12, boxShadow: 'none' }}>
                <div><div className="strong">{product.name}</div><div className="small muted mono">{product.sku} · {product.stock} disponibles</div></div>
                <Button size="sm" variant="ghost" onClick={() => setProduct(null)}>Cambiar</Button>
              </div>
            )}
            {product?.track_serial && (
              <Field label="Número de serie" required>
                <Select value={serialId} onChange={(e) => setSerialId(e.target.value)}>
                  <option value="">Selecciona…</option>
                  {serials.map((s) => <option key={s.id} value={s.id}>{s.serial}</option>)}
                </Select>
              </Field>
            )}
          </>
        )}
        <div className="form-grid">
          <Field label="Descripción" className="full" required={type !== 'part'}>
            <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={200} placeholder={type === 'part' ? 'Por defecto, el nombre del producto' : ''} />
          </Field>
          <Field label="Cantidad"><Input type="number" min="1" step="1" value={f.quantity} disabled={Boolean(product?.track_serial)} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></Field>
          <Field label="Precio unitario" required={type !== 'part'}><Input type="number" min="0" step="0.01" value={f.unit_price} onChange={(e) => setF({ ...f, unit_price: e.target.value })} /></Field>
        </div>
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

function InfoEditor({ repair, techs, canEdit, onSaved }) {
  const [f, setF] = useState({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    setF({
      diagnosis: repair.diagnosis || '', observations: repair.observations || '', accessories: repair.accessories || '',
      technician_id: repair.technician_id || '', estimated_cost: repair.estimated_cost ?? '', estimated_delivery: repair.estimated_delivery || '',
    });
  }, [repair]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      await patch(`/repairs/${repair.id}`, {
        diagnosis: f.diagnosis, observations: f.observations, accessories: f.accessories,
        technician_id: f.technician_id ? Number(f.technician_id) : null,
        estimated_cost: f.estimated_cost === '' ? null : Number(f.estimated_cost),
        estimated_delivery: f.estimated_delivery || null,
      });
      toast('Cambios guardados.');
      onSaved();
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  const disabled = !canEdit;
  return (
    <div className="stack">
      <Field label="Diagnóstico técnico"><Textarea value={f.diagnosis || ''} onChange={set('diagnosis')} rows={4} maxLength={4000} disabled={disabled} /></Field>
      <Field label="Observaciones"><Textarea value={f.observations || ''} onChange={set('observations')} rows={3} maxLength={4000} disabled={disabled} /></Field>
      <div className="form-grid">
        <Field label="Técnico asignado">
          <Select value={f.technician_id || ''} onChange={set('technician_id')} disabled={disabled}>
            <option value="">Sin asignar</option>
            {(techs || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="Accesorios recibidos"><Input value={f.accessories || ''} onChange={set('accessories')} maxLength={500} disabled={disabled} /></Field>
        <Field label="Costo estimado"><Input type="number" min="0" step="0.01" value={f.estimated_cost ?? ''} onChange={set('estimated_cost')} disabled={disabled} /></Field>
        <Field label="Entrega estimada"><Input type="date" value={f.estimated_delivery || ''} onChange={set('estimated_delivery')} disabled={disabled} /></Field>
      </div>
      {canEdit && <div><Button variant="primary" icon={Save} loading={busy} onClick={save}>Guardar cambios</Button></div>}
    </div>
  );
}

export default function RepairDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data: r, error, loading, reload } = useApi(`/repairs/${id}`);
  const techs = useApi('/users/technicians');
  const [tab, setTab] = useState('detalle');
  const [statusOpen, setStatusOpen] = useState(false);
  const [itemOpen, setItemOpen] = useState(false);
  const [removeItem, setRemoveItem] = useState(null);
  const [voidPay, setVoidPay] = useState(null);
  const fileRef = useRef(null);
  const [uploading, setUploading] = useState(false);

  if (loading && !r) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!r) return null;

  const closed = CLOSED.includes(r.status);
  const canEdit = can('repairs.update') && !closed;
  const balance = Number(r.balance);

  const uploadPhotos = async (files) => {
    if (!files?.length) return;
    const form = new FormData();
    [...files].forEach((f) => form.append('photos', f));
    setUploading(true);
    try { await api(`/repairs/${r.id}/photos`, { method: 'POST', form }); toast('Fotografías agregadas.'); reload(); } catch (err) { toast(err.message, 'error'); } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Reparaciones', to: '/reparaciones' }, { label: r.folio }]}
        title={<span className="row" style={{ gap: 12 }}>Reparación {r.folio} <RepairStatus status={r.status} /></span>}
        subtitle={`Recibida ${dateTime(r.created_at)} por ${r.created_by_name}`}
        actions={(
          <>
            <Button icon={Printer} onClick={() => openPdf(`/repairs/${r.id}/order.pdf`).catch((e) => toast(e.message, 'error'))}>Orden de servicio</Button>
            {can('repairs.charge') && !closed && <LinkButton to={`/ventas/cobro-reparacion?folio=${r.folio}`} icon={Receipt}>Cobrar</LinkButton>}
            {canEdit && <Button variant="primary" onClick={() => setStatusOpen(true)}>Cambiar estado</Button>}
          </>
        )}
      />
      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="card stat"><div><div className="label">Total</div><div className="value">{money(r.total)}</div><div className="hint">Mano de obra {money(r.breakdown.labor)} · Refacciones {money(r.breakdown.parts)}</div></div></div>
        <div className="card stat"><div><div className="label">Anticipos</div><div className="value">{money(r.breakdown.advances)}</div></div></div>
        <div className="card stat"><div><div className="label">Pagado</div><div className="value">{money(r.paid)}</div></div></div>
        <div className={`card stat ${balance > 0 ? 'warn' : ''}`}><div><div className="label">{balance < 0 ? 'Saldo a favor' : 'Saldo pendiente'}</div><div className="value">{money(Math.abs(balance))}</div></div></div>
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'detalle', label: 'Detalle' },
        { value: 'conceptos', label: 'Conceptos', count: r.items.length },
        { value: 'pagos', label: 'Pagos', count: r.payments.length },
        { value: 'fotos', label: 'Fotografías', count: r.photos.length },
        { value: 'historial', label: 'Historial' },
      ]}
      />

      {tab === 'detalle' && (
        <div className="grid sidebar-right">
          <Card title="Diagnóstico y seguimiento"><InfoEditor repair={r} techs={techs.data} canEdit={canEdit} onSaved={reload} /></Card>
          <div className="stack">
            <Card title="Cliente">
              <dl className="kv">
                <dt>Nombre</dt><dd><Link to={`/clientes/${r.customer_id}`}>{fullName(r.customer_first_name, r.customer_last_name)}</Link></dd>
                <dt>Teléfono</dt><dd>{r.customer_phone || '—'}</dd>
                <dt>Correo</dt><dd>{r.customer_email || '—'}</dd>
              </dl>
            </Card>
            <Card title="Equipo">
              <dl className="kv">
                <dt>Tipo</dt><dd>{EQUIPMENT_TYPE[r.equipment_type]}</dd>
                <dt>Marca / modelo</dt><dd>{[r.brand, r.model].filter(Boolean).join(' ') || '—'}</dd>
                <dt>No. serie</dt><dd className="mono">{r.serial_number || '—'}</dd>
                <dt>Estado físico</dt><dd>{r.equipment_description || '—'}</dd>
                <dt>Accesorios</dt><dd>{r.accessories || 'Ninguno'}</dd>
              </dl>
              <div className="divider" />
              <div className="small muted">Problema reportado</div>
              <p style={{ whiteSpace: 'pre-wrap' }}>{r.reported_problem}</p>
              {r.estimated_delivery && <p className="small muted" style={{ marginTop: 8 }}>Entrega estimada: {date(r.estimated_delivery)}</p>}
            </Card>
          </div>
        </div>
      )}

      {tab === 'conceptos' && (
        <Card title="Conceptos de cobro" subtitle="Mano de obra, refacciones de inventario y otros cargos." flush
          actions={canEdit && <Button size="sm" variant="primary" icon={Plus} onClick={() => setItemOpen(true)}>Agregar concepto</Button>}
        >
          <Table
            rows={r.items}
            empty={<Empty title="Sin conceptos">Agrega mano de obra o refacciones para calcular el total.</Empty>}
            columns={[
              { key: 't', label: 'Tipo', render: (i) => <Badge tone={i.item_type === 'part' ? 'accent' : 'outline'}>{{ labor: 'Mano de obra', part: 'Refacción', other: 'Otro' }[i.item_type]}</Badge> },
              { key: 'd', label: 'Descripción', render: (i) => <><div className="strong">{i.description}</div>{i.product_id && <div className="small muted"><Link to={`/inventario/${i.product_id}`}>{i.sku}</Link>{i.serial && ` · S/N ${i.serial}`}</div>}</> },
              { key: 'q', label: 'Cant.', num: true, render: (i) => i.quantity },
              { key: 'p', label: 'Precio', num: true, render: (i) => money(i.unit_price) },
              { key: 'l', label: 'Importe', num: true, render: (i) => <span className="strong">{money(i.line_total)}</span> },
              { key: 'u', label: 'Registró', render: (i) => <span className="small muted">{i.created_by_name}</span> },
              ...(canEdit ? [{ key: 'x', label: '', render: (i) => <Button size="sm" variant="ghost" icon={Trash2} aria-label="Quitar concepto" onClick={() => setRemoveItem(i)} /> }] : []),
            ]}
          />
          <div className="pager"><span /><span>Total: <strong className="strong">{money(r.total)}</strong> {r.breakdown.pricesIncludeTax && <span className="muted">(IVA incluido {money(r.breakdown.tax)})</span>}</span></div>
        </Card>
      )}

      {tab === 'pagos' && (
        <Card title="Anticipos y pagos" flush actions={can('repairs.charge') && !closed && <LinkButton to={`/ventas/cobro-reparacion?folio=${r.folio}`} size="sm" variant="primary" icon={Receipt}>Registrar pago</LinkButton>}>
          <Table
            rows={r.payments}
            empty={<Empty title="Sin pagos registrados" />}
            columns={[
              { key: 'f', label: 'Folio', render: (p) => <span className="mono strong">{p.folio}</span> },
              { key: 'd', label: 'Fecha', render: (p) => dateTime(p.created_at) },
              { key: 'k', label: 'Tipo', render: (p) => (p.kind === 'advance' ? 'Anticipo' : 'Pago') },
              { key: 'm', label: 'Método', render: (p) => <>{PAYMENT_METHOD[p.method]}{p.card_last4 && ` ****${p.card_last4}`}{p.reference && <div className="small muted">{p.reference}</div>}</> },
              { key: 'u', label: 'Cobró', render: (p) => p.user_name },
              { key: 'a', label: 'Monto', num: true, render: (p) => (p.status === 'void' ? <><s className="muted">{money(p.amount)}</s><div className="small" style={{ color: 'var(--danger)' }}>Anulado: {p.void_reason}</div></> : <span className="strong">{money(p.amount)}</span>) },
              {
                key: 'x', label: '', render: (p) => (
                  <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                    <Button size="sm" variant="ghost" icon={Printer} aria-label="Comprobante" onClick={() => openPdf(`/repairs/${r.id}/payments/${p.id}/receipt.pdf`)} />
                    {can('repairs.void_payment') && p.status === 'valid' && r.status !== 'delivered' && <Button size="sm" variant="ghost" icon={Ban} aria-label="Anular pago" onClick={() => setVoidPay(p)} />}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'fotos' && (
        <Card title="Fotografías" subtitle="Estado del equipo al recibirlo y evidencia del trabajo."
          actions={canEdit && (
            <>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple hidden onChange={(e) => uploadPhotos(e.target.files)} />
              <Button size="sm" variant="primary" icon={Camera} loading={uploading} onClick={() => fileRef.current?.click()}>Agregar fotos</Button>
            </>
          )}
        >
          {r.photos.length === 0 ? <Empty icon={Camera} title="Sin fotografías">JPG, PNG o WEBP, máximo 5 MB cada una.</Empty> : (
            <div className="photos">
              {r.photos.map((p) => (
                <figure key={p.file_id}>
                  <a href={fileUrl(p.file_id)} target="_blank" rel="noreferrer"><img src={fileUrl(p.file_id)} alt="Fotografía del equipo" loading="lazy" /></a>
                  {canEdit && <Button size="sm" variant="danger" icon={Trash2} aria-label="Eliminar foto" onClick={async () => { await del(`/repairs/${r.id}/photos/${p.file_id}`); reload(); }} />}
                </figure>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'historial' && (
        <Card title="Historial de estados">
          <ul className="timeline">
            {r.history.map((h) => (
              <li key={h.id}>
                <div className="strong">{h.from_status ? `${REPAIR_STATUS[h.from_status]} → ${REPAIR_STATUS[h.to_status]}` : REPAIR_STATUS[h.to_status]}</div>
                <div className="small muted">{dateTime(h.created_at)} · {h.user_name}</div>
                {h.note && <div className="small">{h.note}</div>}
              </li>
            ))}
          </ul>
          {r.delivered_at && <p className="small muted">Entregada el {dateTime(r.delivered_at)} por {r.delivered_by_name}.</p>}
        </Card>
      )}

      <StatusModal open={statusOpen} repair={r} onClose={() => setStatusOpen(false)} onDone={() => { toast('Estado actualizado.'); reload(); }} />
      <ItemModal open={itemOpen} repair={r} onClose={() => setItemOpen(false)} onDone={() => { toast('Concepto agregado.'); reload(); }} />
      <ConfirmDialog
        open={Boolean(removeItem)}
        title="Quitar concepto"
        message={removeItem?.item_type === 'part' ? `"${removeItem?.description}" regresará al inventario.` : `Se quitará "${removeItem?.description}" del cobro.`}
        confirmLabel="Quitar"
        danger
        onClose={() => setRemoveItem(null)}
        onConfirm={async () => { await del(`/repairs/${r.id}/items/${removeItem.id}`); reload(); }}
      />
      <ConfirmDialog
        open={Boolean(voidPay)}
        danger
        requireReason
        title={`Anular pago ${voidPay?.folio}`}
        message={`Se anulará el pago de ${money(voidPay?.amount)} y el saldo de la reparación aumentará. Queda registrado en la bitácora.`}
        confirmLabel="Anular pago"
        onClose={() => setVoidPay(null)}
        onConfirm={async (reason) => { await post(`/repairs/${r.id}/payments/${voidPay.id}/void`, { reason, confirm: true }); toast('Pago anulado.'); reload(); }}
      />
    </>
  );
}
