import { useEffect, useState } from 'react';
import { post, patch, get } from '../../lib/api';
import { PRODUCT_TYPE } from '../../lib/labels';
import {
  Alert, Button, Check, Field, Input, Modal, Select, Textarea, fieldErrors, useToast,
} from '../../components/ui';

const EMPTY = {
  sku: '', name: '', description: '', category_id: '', brand_id: '', model: '', supplier_id: '',
  product_type: 'accessory', track_serial: false, cost_price: '', sale_price: '', min_stock: 1,
  location: '', initial_stock: 0, serials: '', active: true, condition: 'new', refurbish_status: 'not_required',
};
export const CONDITION = { new: 'Nuevo', used: 'Usado', refurbished: 'Reacondicionado' };
export const REFURBISH = { not_required: 'No requiere', pending: 'Pendiente', in_progress: 'En proceso', done: 'Terminado' };

/** Alta y edición de productos. */
export default function ProductForm({ open, product, onClose, onSaved }) {
  const editing = Boolean(product);
  const [f, setF] = useState(EMPTY);
  const [cats, setCats] = useState([]);
  const [brands, setBrands] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setError(null);
    setF(product ? {
      ...EMPTY, ...product,
      category_id: product.category_id ?? '', brand_id: product.brand_id ?? '', supplier_id: product.supplier_id ?? '',
      description: product.description ?? '', model: product.model ?? '', location: product.location ?? '',
      cost_price: product.cost_price ?? '',
    } : EMPTY);
    Promise.all([get('/inventory/categories'), get('/inventory/brands'), get('/suppliers?pageSize=100').catch(() => ({ rows: [] }))])
      .then(([c, b, s]) => { setCats(c); setBrands(b); setSuppliers(s.rows); })
      .catch(() => {});
  }, [open, product]);

  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const serialList = f.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    const body = {
      sku: f.sku, name: f.name, description: f.description, model: f.model, location: f.location,
      category_id: f.category_id || null, brand_id: f.brand_id || null, supplier_id: f.supplier_id || null,
      product_type: f.product_type, track_serial: f.track_serial, condition: f.condition, refurbish_status: f.refurbish_status,
      cost_price: f.cost_price === '' ? 0 : f.cost_price, sale_price: f.sale_price, min_stock: Number(f.min_stock || 0),
    };
    try {
      if (editing) {
        await patch(`/inventory/products/${product.id}`, { ...body, active: f.active });
        toast('Producto actualizado.');
        onSaved?.(product.id);
      } else {
        const res = await post('/inventory/products', { ...body, initial_stock: Number(f.initial_stock || 0), serials: serialList });
        toast(`Producto ${res.sku} registrado.`);
        onSaved?.(res.id);
      }
      onClose();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      wide
      title={editing ? `Editar ${product.sku}` : 'Nuevo producto'}
      subtitle={editing ? 'Las existencias se modifican mediante entradas, salidas o ajustes.' : null}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" type="submit" form="product-form" loading={busy}>Guardar</Button>
        </>
      )}
    >
      <form id="product-form" className="form-grid" onSubmit={submit} noValidate>
        <Field label="SKU" required error={errors.sku} help="Letras, números y guiones">
          <Input value={f.sku} onChange={set('sku')} maxLength={40} required invalid={errors.sku} style={{ textTransform: 'uppercase' }} />
        </Field>
        <Field label="Tipo" required>
          <Select value={f.product_type} onChange={set('product_type')}>
            {Object.entries(PRODUCT_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Nombre" required error={errors.name} className="full">
          <Input value={f.name} onChange={set('name')} maxLength={160} required invalid={errors.name} />
        </Field>
        <Field label="Categoría">
          <Select value={f.category_id} onChange={set('category_id')}>
            <option value="">Sin categoría</option>
            {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Marca">
          <Select value={f.brand_id} onChange={set('brand_id')}>
            <option value="">Sin marca</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Modelo"><Input value={f.model} onChange={set('model')} maxLength={120} /></Field>
        <Field label="Proveedor principal">
          <Select value={f.supplier_id} onChange={set('supplier_id')}>
            <option value="">Sin proveedor</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.business_name}</option>)}
          </Select>
        </Field>
        <Field label="Precio de compra" error={errors.cost_price}>
          <Input type="number" min="0" step="0.01" inputMode="decimal" value={f.cost_price} onChange={set('cost_price')} />
        </Field>
        <Field label="Precio de venta" required error={errors.sale_price} help="Precio al público (IVA según configuración)">
          <Input type="number" min="0" step="0.01" inputMode="decimal" value={f.sale_price} onChange={set('sale_price')} required invalid={errors.sale_price} />
        </Field>
        <Field label="Stock mínimo" error={errors.min_stock}>
          <Input type="number" min="0" step="1" value={f.min_stock} onChange={set('min_stock')} />
        </Field>
        <Field label="Ubicación" help="Anaquel, vitrina…"><Input value={f.location} onChange={set('location')} maxLength={80} /></Field>
        <Field label="Condición">
          <Select value={f.condition} onChange={set('condition')}>
            {Object.entries(CONDITION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Reacondicionamiento" help="Pendiente o en proceso: no se puede vender.">
          <Select value={f.refurbish_status} onChange={set('refurbish_status')}>
            {Object.entries(REFURBISH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <div className="full"><Check label="Controlar por número de serie (laptops, equipos, componentes con garantía)" checked={f.track_serial} onChange={set('track_serial')} disabled={editing && product.stock > 0} /></div>
        {!editing && (
          <>
            <Field label="Existencia inicial" error={errors.initial_stock}>
              <Input type="number" min="0" step="1" value={f.initial_stock} onChange={set('initial_stock')} />
            </Field>
            {f.track_serial && Number(f.initial_stock) > 0 && (
              <Field label={`Números de serie (${serialList.length}/${f.initial_stock})`} className="full" help="Uno por línea o separados por coma">
                <Textarea value={f.serials} onChange={set('serials')} rows={3} />
              </Field>
            )}
          </>
        )}
        <Field label="Descripción" className="full"><Textarea value={f.description} onChange={set('description')} maxLength={2000} rows={3} /></Field>
        {editing && <div className="full"><Check label="Producto activo (visible en ventas)" checked={f.active} onChange={set('active')} /></div>}
        {error && <div className="full"><Alert tone="error">{error}</Alert></div>}
      </form>
    </Modal>
  );
}
