import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { post } from '../lib/api';
import { Alert, Button, Field, Input } from '../components/ui';
import { AuthFrame } from './Login';

export const PASSWORD_HELP = 'Mínimo 12 caracteres, con letras y números.';
export const passwordOk = (p) => p.length >= 12 && /\d/.test(p) && /[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(p);

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await post('/auth/forgot-password', { email: email.trim() });
      setDone(res.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthFrame>
      <div>
        <h1>Recuperar contraseña</h1>
        <p className="muted" style={{ marginTop: 6 }}>Te enviaremos un enlace válido por 30 minutos.</p>
      </div>
      {done ? <Alert>{done}</Alert> : (
        <form className="stack" onSubmit={submit}>
          <Field label="Correo electrónico" required>
            <Input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" variant="primary" block loading={busy} disabled={!email}>Enviar enlace</Button>
        </form>
      )}
      <Link to="/login" className="small" style={{ textAlign: 'center' }}>Volver a iniciar sesión</Link>
    </AuthFrame>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (password !== confirm) { setError('Las contraseñas no coinciden.'); return; }
    setBusy(true);
    setError(null);
    try {
      await post('/auth/reset-password', { token, password });
      setDone(true);
      setTimeout(() => navigate('/login'), 2500);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthFrame>
      <h1>Nueva contraseña</h1>
      {!token && <Alert tone="error">El enlace no es válido.</Alert>}
      {done ? <Alert>Contraseña actualizada. Redirigiendo al inicio de sesión…</Alert> : token && (
        <form className="stack" onSubmit={submit}>
          <Field label="Nueva contraseña" required help={PASSWORD_HELP}>
            <Input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} maxLength={128} />
          </Field>
          <Field label="Confirmar contraseña" required>
            <Input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} maxLength={128} />
          </Field>
          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" variant="primary" block loading={busy} disabled={!passwordOk(password)}>Guardar contraseña</Button>
        </form>
      )}
      <Link to="/login" className="small" style={{ textAlign: 'center' }}>Volver a iniciar sesión</Link>
    </AuthFrame>
  );
}
