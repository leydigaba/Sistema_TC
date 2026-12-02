import { useEffect, useState } from 'react';
import { get } from '../../lib/api';
import { submitOrQueue } from '../../pwa/outbox';
import { useAuth } from '../../auth';
import { useOnline } from '../../lib/hooks';
import {
  Alert, Button, Check, Field, Input, Modal, Segmented, Textarea, useToast,
} from '../../components/ui';

/** Entradas, salidas manuales y ajustes por conteo físico (con confirmación). */
export default function MovementForm({ open, product, allowed, onClose, onSaved }) {
  const { user } = useAuth();
  const online = useOnline();
  const [type, setType] = useState(allowed[0]);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [serials, setSerials] = useState('');
  const [available, setAvailable] = useState([]);
  const [picked, setPicked] = useState([]);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    setType(allowed[0]); setQuantity(''); setReason(''); setSerials(''); setPicked([]); setConfirm(false); setError(null);
    if (product.track_serial && online) get(`/inventory/products/${product.id}/serials`).then(setAvailable).catch(() => {});
  }, [open, product, allowed]);

  const serialList = serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  const qty = product.track_serial ? (type === 'manual_in' ? serialList.length : picked.length) : Number(quantity || 0);
  const diff = type === 'adjustment' ? qty - product.stock : type === 'manual_in' ? qty : -qty;
  const labels = { manual_in: 'Entrada', manual_out: 'Salida', adjustment: 'Ajuste por conteo' };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await submitOrQueue('/inventory/movements', {
        product_id: product.id, type, quantity: qty, reason,
        serials: type === 'manual_in' ? serialList : [], serial_ids: type === 'manual_out' ? picked : [],
      }, {
        kind: 'movement', userId: user.id, ref: { link: `/inventario/${product.id}` },
        label: `${labels[type]} de ${product.sku}: ${diff > 0 ? '+' : ''}${diff}`,
      });
      if (res.queued) toast('Sin conexión: el movimiento quedó pendiente; la existencia cambiará cuando el servidor lo confirme.');
      else toast(`Existencia actualizada: ${res.data.before} → ${res.data.after}`);
      onSaved();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const valid = reason.trim().length >= 3 && (type === 'adjustment' ? quantity !== '' && diff !== 0 : qty > 0) && (type !== 'manual_out' || qty <= product.stock);

  return (
    <Modal
      open={open}
      title="Movimiento de inventario"
      subtitle={`${product.sku} · ${product.name} · existencia actual ${product.stock}`}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={busy} disabled={!valid || !confirm} onClick={submit}>Registrar {labels[type].toLowerCase()}</Button>
        </>
      )}
    >
      <div className="stack">
        {allowed.length > 1 && (
          <Segmented
            label="Tipo de movimiento"
            value={type}
            onChange={(v) => { setType(v); setConfirm(false); }}
            options={allowed.filter((t) => !(t === 'adjustment' && product.track_serial)).map((t) => ({ value: t, label: labels[t] }))}
          />
        )}
        {product.track_serial && type === 'manual_in' && (
          <Field label={`Números de serie que entran (${serialList.length})`} help="Uno por línea">
            <Textarea value={serials} onChange={(e) => setSerials(e.target.value)} rows={4} />
          </Field>
        )}
        {product.track_serial && type === 'manual_out' && (
          <Field label={`Series que salen (${picked.length})`}>
            <div className="stack" style={{ gap: 6, maxHeight: 200, overflowY: 'auto' }}>
              {available.map((s) => (
                <Check key={s.id} label={s.serial} checked={picked.includes(s.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))}
                />
              ))}
              {!available.length && <span className="muted small">No hay series disponibles.</span>}
            </div>
          </Field>
        )}
        {!product.track_serial && (
          <Field label={type === 'adjustment' ? 'Existencia contada físicamente' : 'Cantidad'} required>
            <Input type="number" min={type === 'adjustment' ? 0 : 1} step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </Field>
        )}
        <Field label="Motivo" required help="Queda registrado en el historial y la bitácora.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} />
        </Field>
        {valid && (
          <Alert tone={diff < 0 ? 'warn' : 'info'}>
            La existencia pasará de <strong>{product.stock}</strong> a <strong>{product.stock + diff}</strong> ({diff > 0 ? '+' : ''}{diff}).
          </Alert>
        )}
        {valid && <Check label="Confirmo que la información es correcta" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />}
        {!online && <Alert tone="warn">Sin conexión: el movimiento quedará pendiente hasta que el servidor lo valide.</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}
