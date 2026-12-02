import { useState } from 'react';
import { KeyRound, LogOut, MonitorSmartphone, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth';
import { del, post } from '../lib/api';
import { useApi } from '../lib/hooks';
import { dateTime } from '../lib/format';
import {
  Alert, Badge, Button, Card, Field, Input, PageHeader, Spinner, useToast,
} from '../components/ui';
import { PASSWORD_HELP, passwordOk } from './PasswordRecovery';
import PushSettings from '../components/PushSettings';

export function ChangePasswordForm({ onDone }) {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (e) => {
    e.preventDefault();
    if (f.next !== f.confirm) { setError('Las contraseñas no coinciden.'); return; }
    setBusy(true);
    setError(null);
    try {
      await post('/auth/change-password', { currentPassword: f.current, newPassword: f.next });
      toast('Contraseña actualizada. Se cerraron tus otras sesiones.');
      setF({ current: '', next: '', confirm: '' });
      onDone?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Contraseña actual" required>
        <Input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />
      </Field>
      <Field label="Nueva contraseña" required help={PASSWORD_HELP}>
        <Input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} maxLength={128} />
      </Field>
      <Field label="Confirmar nueva contraseña" required>
        <Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} maxLength={128} />
      </Field>
      {error && <Alert tone="error">{error}</Alert>}
      <Button type="submit" variant="primary" icon={KeyRound} loading={busy} disabled={!f.current || !passwordOk(f.next)}>Cambiar contraseña</Button>
    </form>
  );
}

export function TwoFactorSetup({ onDone }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const start = async () => {
    setBusy(true);
    setError(null);
    try { setSetup(await post('/auth/2fa/setup')); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      await post('/auth/2fa/enable', { code });
      toast('Verificación en dos pasos activada.');
      onDone?.();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  if (!setup) {
    return (
      <div className="stack">
        <p className="muted">Usa una aplicación como Google Authenticator, Microsoft Authenticator o Authy.</p>
        {error && <Alert tone="error">{error}</Alert>}
        <Button variant="primary" icon={ShieldCheck} loading={busy} onClick={start}>Configurar</Button>
      </div>
    );
  }
  return (
    <div className="stack">
      <p>1. Escanea el código QR con tu aplicación autenticadora.</p>
      <img src={setup.qr} alt="Código QR para la aplicación autenticadora" width={200} height={200} style={{ border: '1px solid var(--line)', borderRadius: 12 }} />
      <p className="small muted">¿No puedes escanear? Clave manual: <span className="mono">{setup.secret}</span></p>
      <p>2. Escribe el código de 6 dígitos que muestra la aplicación.</p>
      <Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} aria-label="Código de 6 dígitos" />
      {error && <Alert tone="error">{error}</Alert>}
      <Button variant="primary" loading={busy} disabled={code.length !== 6} onClick={enable}>Activar</Button>
    </div>
  );
}

function DisableTwoFactor({ onDone }) {
  const [f, setF] = useState({ password: '', code: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try { await post('/auth/2fa/disable', f); onDone(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <Field label="Contraseña"><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
      <Field label="Código actual"><Input inputMode="numeric" maxLength={6} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} /></Field>
      {error && <Alert tone="error">{error}</Alert>}
      <Button variant="danger" loading={busy} disabled={!f.password || f.code.length !== 6} onClick={submit}>Desactivar</Button>
    </div>
  );
}

export default function Profile() {
  const { user, refresh, logout } = useAuth();
  const sessions = useApi('/auth/sessions');
  const toast = useToast();
  const [showDisable, setShowDisable] = useState(false);

  return (
    <>
      <PageHeader title="Mi perfil y seguridad" subtitle={`${user.name} · ${user.email} · ${user.roleName}`} />
      <div className="grid cols-2">
        <Card title="Contraseña"><ChangePasswordForm /></Card>
        <div className="stack">
          <Card title="Verificación en dos pasos" actions={user.totpEnabled && <Badge tone="accent" icon={ShieldCheck}>Activa</Badge>}>
            {user.totpEnabled ? (
              showDisable ? <DisableTwoFactor onDone={() => { setShowDisable(false); refresh(); toast('2FA desactivada.'); }} />
                : (
                  <div className="row between">
                    <p className="muted">Tu cuenta pide un código adicional al iniciar sesión.</p>
                    <Button size="sm" variant="danger" onClick={() => setShowDisable(true)}>Desactivar</Button>
                  </div>
                )
            ) : <TwoFactorSetup onDone={refresh} />}
          </Card>
          <PushSettings />
        </div>
      </div>
      <div style={{ height: 16 }} />
      <Card
        title="Sesiones activas"
        subtitle="Dispositivos con tu cuenta abierta. Cierra las que no reconozcas."
        actions={(
          <Button size="sm" icon={LogOut} onClick={async () => { await post('/auth/sessions/revoke-others'); sessions.reload(); toast('Se cerraron las demás sesiones.'); }}>
            Cerrar las demás
          </Button>
        )}
      >
        {sessions.loading ? <Spinner /> : (
          <div className="stack">
            {(sessions.data || []).map((s) => (
              <div key={s.id} className="row between" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 10 }}>
                <div className="row">
                  <MonitorSmartphone size={20} className="muted" aria-hidden />
                  <div>
                    <div className="strong small">{(s.user_agent || 'Dispositivo').slice(0, 80)}</div>
                    <div className="muted small">IP {s.ip} · última actividad {dateTime(s.last_seen_at)}</div>
                  </div>
                </div>
                {s.current ? <Badge tone="accent">Esta sesión</Badge> : (
                  <Button size="sm" variant="ghost" onClick={async () => { await del(`/auth/sessions/${s.id}`); sessions.reload(); }}>Cerrar</Button>
                )}
              </div>
            ))}
          </div>
        )}
        <div style={{ marginTop: 12 }}><Button variant="danger" icon={LogOut} onClick={logout}>Cerrar sesión en este dispositivo</Button></div>
      </Card>
    </>
  );
}
