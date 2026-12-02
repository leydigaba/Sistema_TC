import {
  createContext, forwardRef, useCallback, useContext, useEffect, useId, useRef, useState,
} from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Inbox, Info, X, XCircle,
} from 'lucide-react';

// ============================================================ básicos
export function Button({ variant = '', size = '', block, loading, icon: Icon, children, className = '', ...props }) {
  const cls = ['btn', variant, size, block && 'block', !children && Icon && 'icon', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} disabled={loading || props.disabled} {...props}>
      {loading ? <span className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> : Icon && <Icon aria-hidden />}
      {children}
    </button>
  );
}

export function LinkButton({ to, variant = '', size = '', icon: Icon, children }) {
  return (
    <Link to={to} className={['btn', variant, size].filter(Boolean).join(' ')}>
      {Icon && <Icon aria-hidden />}
      {children}
    </Link>
  );
}

export function Card({ title, subtitle, actions, children, flush, className = '' }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      <div className={`card-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions, crumbs }) {
  return (
    <div className="page-head">
      <div>
        {crumbs && (
          <nav className="crumbs" aria-label="Ruta">
            {crumbs.map((c, i) => (
              <span key={c.label} className="row" style={{ gap: 6 }}>
                {i > 0 && <ChevronRight size={13} aria-hidden />}
                {c.to ? <Link to={c.to}>{c.label}</Link> : <span>{c.label}</span>}
              </span>
            ))}
          </nav>
        )}
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Stat({ icon: Icon, label, value, hint, tone = '', to }) {
  const inner = (
    <>
      <div className="ico">{Icon && <Icon aria-hidden />}</div>
      <div>
        <div className="label">{label}</div>
        <div className="value">{value}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
    </>
  );
  return to
    ? <Link to={to} className={`card stat ${tone}`}>{inner}</Link>
    : <div className={`card stat ${tone}`}>{inner}</div>;
}

export function Badge({ tone = '', icon: Icon, children }) {
  return <span className={`badge ${tone}`}>{Icon && <Icon aria-hidden />}{children}</span>;
}

export function Spinner() {
  return <div className="loading" role="status" aria-label="Cargando"><span className="spinner" /></div>;
}

export function Empty({ icon: Icon = Inbox, title = 'Sin registros', children }) {
  return (
    <div className="empty">
      <Icon aria-hidden />
      <strong className="strong">{title}</strong>
      {children && <div className="small">{children}</div>}
    </div>
  );
}

export function Alert({ tone = 'info', children }) {
  const Icon = tone === 'error' ? XCircle : tone === 'warn' ? AlertTriangle : Info;
  return <div className={`alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}><Icon aria-hidden /><div>{children}</div></div>;
}

export function ErrorState({ error, onRetry }) {
  if (!error) return null;
  return (
    <div style={{ padding: 16 }}>
      <Alert tone="error">
        {error.status === 403 ? 'No tienes permiso para ver esta información.' : error.message}
        {onRetry && error.status !== 403 && <> <button type="button" className="btn sm ghost" onClick={onRetry}>Reintentar</button></>}
      </Alert>
    </div>
  );
}

// ============================================================ formularios
export function Field({ label, required, help, error, children, className = '' }) {
  return (
    <label className={`field ${className}`}>
      {label && <span>{label}{required && <span className="req"> *</span>}</span>}
      {children}
      {error ? <small className="err">{error}</small> : help && <small className="help">{help}</small>}
    </label>
  );
}

export const Input = forwardRef(function Input({ invalid, className = '', ...props }, ref) {
  return <input ref={ref} className={`input ${className}`} aria-invalid={invalid ? 'true' : undefined} {...props} />;
});
export function Select({ children, className = '', ...props }) {
  return <select className={`select ${className}`} {...props}>{children}</select>;
}
export function Textarea(props) {
  return <textarea className="textarea" {...props} />;
}
export function Check({ label, ...props }) {
  return <label className="check"><input type="checkbox" {...props} /><span>{label}</span></label>;
}

export function Segmented({ options, value, onChange, label, block }) {
  return (
    <div className={`segmented ${block ? 'block' : ''}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}>
          {t.label}{t.count != null && <span className="muted"> ({t.count})</span>}
        </button>
      ))}
    </div>
  );
}

/** Errores de validación del servidor por campo. */
export function fieldErrors(err) {
  const out = {};
  (err?.details || []).forEach((d) => { if (d.field && !out[d.field]) out[d.field] = d.message; });
  return out;
}

// ============================================================ tabla
export function Table({ columns, rows, onRowClick, empty, rowKey = 'id' }) {
  if (!rows?.length) return empty || <Empty />;
  return (
    <div className="table-wrap">
      <table className="table responsive">
        <thead>
          <tr>{columns.map((c) => <th key={c.key} className={c.num ? 'num' : ''} style={c.width ? { width: c.width } : undefined}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r[rowKey]}
              className={onRowClick ? 'clickable' : ''}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} className={c.num ? 'num' : ''} data-label={c.label}>
                  {c.render ? c.render(r) : r[c.key] ?? '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return total ? <div className="pager">{total} registro(s)</div> : null;
  return (
    <div className="pager">
      <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} de {total}</span>
      <div className="row">
        <Button size="sm" icon={ChevronLeft} aria-label="Página anterior" disabled={page <= 1} onClick={() => onPage(page - 1)} />
        <span>Página {page} de {pages}</span>
        <Button size="sm" icon={ChevronRight} aria-label="Página siguiente" disabled={page >= pages} onClick={() => onPage(page + 1)} />
      </div>
    </div>
  );
}

// ============================================================ modal
export function Modal({ open, title, subtitle, onClose, children, footer, wide }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => ref.current?.querySelector('input:not([type=hidden]),select,textarea,button')?.focus(), 30);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <Button variant="ghost" size="sm" icon={X} aria-label="Cerrar" onClick={onClose} />
        </header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

/**
 * Diálogo de confirmación para operaciones delicadas (cancelaciones, ajustes).
 * Si `requireReason`, obliga a capturar un motivo.
 */
export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirmar', danger, requireReason, onConfirm, onClose }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { if (open) { setReason(''); setError(null); } }, [open]);
  const submit = async () => {
    if (requireReason && reason.trim().length < 5) { setError('Escribe el motivo (mínimo 5 caracteres).'); return; }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      title={title}
      onClose={busy ? undefined : onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>Volver</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={submit}>{confirmLabel}</Button>
        </>
      )}
    >
      <div className="stack">
        {message && <p>{message}</p>}
        {requireReason && (
          <Field label="Motivo" required>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={3} />
          </Field>
        )}
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

// ============================================================ toasts
const ToastContext = createContext(() => {});
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((message, tone = 'ok') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            {t.tone === 'error' ? <XCircle aria-hidden /> : <CheckCircle2 aria-hidden />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);
