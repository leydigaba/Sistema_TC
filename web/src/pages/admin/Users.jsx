import { useEffect, useState } from 'react';
import {
  KeyRound, LockOpen, LogOut, Pencil, ShieldOff, UserPlus,
} from 'lucide-react';
import { useAuth } from '../../auth';
import { patch, post, put } from '../../lib/api';
import { useApi } from '../../lib/hooks';
import { dateTime, fullName } from '../../lib/format';
import { PERMISSION_MODULE } from '../../lib/labels';
import {
  Alert, Badge, Button, Card, Check, ConfirmDialog, Field, Input, Modal, PageHeader, Select, Spinner, Table, Tabs,
  fieldErrors, useToast,
} from '../../components/ui';
import { PASSWORD_HELP, passwordOk } from '../PasswordRecovery';

function UserModal({ open, user, onClose, onSaved }) {
  const [f, setF] = useState({});
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setErrors({}); setError(null);
      setF(user ? { firstName: user.first_name, lastName: user.last_name, email: user.email, phone: user.phone || '', role: user.role, active: user.active } : { firstName: '', lastName: '', email: '', phone: '', role: 'employee', password: '' });
    }
  }, [open, user]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { ...f, phone: f.phone || null };
    try {
      if (user) await patch(`/users/${user.id}`, body); else await post('/users', body);
      onSaved();
      onClose();
    } catch (err) { setErrors(fieldErrors(err)); setError(err.message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} title={user ? 'Editar usuario' : 'Nuevo empleado'} subtitle={user ? null : 'Deberá cambiar la contraseña temporal en su primer acceso.'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!f.firstName?.trim() || !f.email?.trim() || (!user && !passwordOk(f.password || ''))} onClick={save}>Guardar</Button></>}
    >
      <div className="form-grid">
        <Field label="Nombre(s)" required error={errors.firstName}><Input value={f.firstName || ''} onChange={set('firstName')} maxLength={80} /></Field>
        <Field label="Apellidos"><Input value={f.lastName || ''} onChange={set('lastName')} maxLength={80} /></Field>
        <Field label="Correo" required error={errors.email} className="full"><Input type="email" value={f.email || ''} onChange={set('email')} maxLength={160} autoComplete="off" /></Field>
        <Field label="Teléfono" error={errors.phone}><Input type="tel" value={f.phone || ''} onChange={set('phone')} maxLength={20} /></Field>
        <Field label="Rol" required>
          <Select value={f.role || 'employee'} onChange={set('role')}><option value="employee">Empleado</option><option value="admin">Administrador</option></Select>
        </Field>
        {!user && <Field label="Contraseña temporal" required help={PASSWORD_HELP} className="full" error={errors.password}><Input type="text" value={f.password || ''} onChange={set('password')} autoComplete="new-password" maxLength={128} /></Field>}
        {user && <div className="full"><Check label="Cuenta activa" checked={f.active} onChange={set('active')} /></div>}
      </div>
      {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
    </Modal>
  );
}

function ResetPasswordModal({ user, onClose, onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPassword(''); setError(null); }, [user]);
  return (
    <Modal open={Boolean(user)} title="Asignar contraseña temporal" subtitle={user && `${fullName(user.first_name, user.last_name)} deberá cambiarla al ingresar. Se cerrarán sus sesiones.`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!passwordOk(password)} onClick={async () => {
        setBusy(true); setError(null);
        try { await post(`/users/${user.id}/reset-password`, { password }); onDone(); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
      }}
      >Asignar</Button></>}
    >
      <Field label="Contraseña temporal" help={PASSWORD_HELP}><Input value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
      {error && <div style={{ marginTop: 12 }}><Alert tone="error">{error}</Alert></div>}
    </Modal>
  );
}

function PermissionsTab() {
  const { data, loading, reload } = useApi('/roles');
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const role = data?.roles.find((r) => r.code === 'employee');
  useEffect(() => { if (role) setSelected(new Set(role.permissions)); }, [role]);
  if (loading || !data || !selected) return <Spinner />;
  const modules = [...new Set(data.permissions.map((p) => p.module))];
  const save = async () => {
    setBusy(true);
    try { await put(`/roles/${role.id}/permissions`, { permissions: [...selected] }); toast('Permisos del rol Empleado actualizados.'); reload(); } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Card title="Permisos del rol Empleado" subtitle="El administrador siempre tiene acceso completo. Los permisos marcados como exclusivos no se pueden delegar."
      actions={<Button variant="primary" loading={busy} onClick={save}>Guardar permisos</Button>}
    >
      <div className="grid cols-2">
        {modules.map((m) => (
          <div key={m}>
            <h3 style={{ marginBottom: 8 }}>{PERMISSION_MODULE[m] || m}</h3>
            <div className="stack" style={{ gap: 8 }}>
              {data.permissions.filter((p) => p.module === m).map((p) => (
                <Check key={p.code}
                  label={<>{p.description} {p.admin_only && <Badge tone="outline">Solo administrador</Badge>}</>}
                  checked={!p.admin_only && selected.has(p.code)}
                  disabled={p.admin_only}
                  onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(p.code); else s.delete(p.code); setSelected(s); }}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

export default function Users() {
  const { user: me } = useAuth();
  const toast = useToast();
  const { data, loading, reload } = useApi('/users');
  const [tab, setTab] = useState('usuarios');
  const [modal, setModal] = useState(null);
  const [resetFor, setResetFor] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const action = (u, kind) => {
    const map = {
      sessions: { title: 'Cerrar sesiones', message: `Se cerrarán todas las sesiones de ${u.first_name}.`, run: () => post(`/users/${u.id}/revoke-sessions`) },
      unlock: { title: 'Desbloquear cuenta', message: `${u.first_name} podrá volver a intentar iniciar sesión.`, run: () => post(`/users/${u.id}/unlock`) },
      mfa: { title: 'Restablecer verificación en dos pasos', message: `${u.first_name} deberá configurarla de nuevo.`, run: () => post(`/users/${u.id}/reset-2fa`) },
    };
    setConfirm(map[kind]);
  };

  return (
    <>
      <PageHeader title="Empleados y permisos" subtitle="Cuentas de acceso, roles y seguridad."
        actions={tab === 'usuarios' && <Button variant="primary" icon={UserPlus} onClick={() => setModal({})}>Nuevo empleado</Button>}
      />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'usuarios', label: 'Usuarios' }, { value: 'permisos', label: 'Permisos por rol' }]} />
      {tab === 'permisos' ? <PermissionsTab /> : (
        <Card flush>
          {loading && !data ? <Spinner /> : (
            <Table rows={data || []}
              columns={[
                { key: 'n', label: 'Usuario', render: (u) => <><div className="strong">{fullName(u.first_name, u.last_name)}{u.id === me.id && <span className="muted"> (tú)</span>}</div><div className="small muted">{u.email}</div></> },
                { key: 'r', label: 'Rol', render: (u) => <Badge tone={u.role === 'admin' ? 'accent' : 'outline'}>{u.role_name}</Badge> },
                { key: 's', label: 'Estado', render: (u) => (!u.active ? <Badge tone="danger">Inactivo</Badge> : u.locked_until && new Date(u.locked_until) > new Date() ? <Badge tone="warn">Bloqueado</Badge> : <Badge>Activo</Badge>) },
                { key: '2', label: '2FA', render: (u) => (u.totp_enabled ? <Badge tone="accent">Activa</Badge> : <span className="muted small">No</span>) },
                { key: 'l', label: 'Último acceso', render: (u) => dateTime(u.last_login_at) },
                {
                  key: 'a', label: '', render: (u) => (
                    <div className="row" style={{ gap: 2, flexWrap: 'nowrap' }}>
                      <Button size="sm" variant="ghost" icon={Pencil} aria-label="Editar" title="Editar" onClick={() => setModal({ user: u })} />
                      <Button size="sm" variant="ghost" icon={KeyRound} aria-label="Contraseña temporal" title="Contraseña temporal" onClick={() => setResetFor(u)} />
                      <Button size="sm" variant="ghost" icon={LogOut} aria-label="Cerrar sesiones" title="Cerrar sesiones" onClick={() => action(u, 'sessions')} />
                      {u.locked_until && new Date(u.locked_until) > new Date() && <Button size="sm" variant="ghost" icon={LockOpen} aria-label="Desbloquear" title="Desbloquear" onClick={() => action(u, 'unlock')} />}
                      {u.totp_enabled && <Button size="sm" variant="ghost" icon={ShieldOff} aria-label="Restablecer 2FA" title="Restablecer 2FA" onClick={() => action(u, 'mfa')} />}
                    </div>
                  ),
                },
              ]}
            />
          )}
        </Card>
      )}
      <UserModal open={Boolean(modal)} user={modal?.user} onClose={() => setModal(null)} onSaved={() => { toast('Usuario guardado.'); reload(); }} />
      <ResetPasswordModal user={resetFor} onClose={() => setResetFor(null)} onDone={() => toast('Contraseña temporal asignada.')} />
      <ConfirmDialog open={Boolean(confirm)} title={confirm?.title} message={confirm?.message} onClose={() => setConfirm(null)}
        onConfirm={async () => { await confirm.run(); toast('Listo.'); reload(); }}
      />
    </>
  );
}
