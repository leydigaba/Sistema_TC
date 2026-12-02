import { useState } from 'react';
import { Link } from 'react-router-dom';
import { LogIn, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth';
import { Alert, Button, Field, Input } from '../components/ui';

export function AuthFrame({ children }) {
  return (
    <div className="auth-page">
      <div className="auth-side">
        <img src="/logo-320.png" alt="Taller de Laptops y CPUs" />
        <p>Inventario, ventas y reparaciones en un solo lugar.</p>
      </div>
      <div className="auth-form">
        <div className="auth-card">{children}</div>
      </div>
    </div>
  );
}

export default function Login() {
  const auth = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const mfa = auth.status === 'mfa';

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mfa) await auth.verifyMfa(code.trim());
      else await auth.login(email.trim(), password);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame>
      <div>
        <h1>{mfa ? 'Verificación en dos pasos' : 'Iniciar sesión'}</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          {mfa ? 'Escribe el código de 6 dígitos de tu aplicación autenticadora.' : 'Ingresa con tu cuenta de empleado o administrador.'}
        </p>
      </div>
      {auth.expired && !mfa && <Alert tone="warn">Tu sesión expiró. Vuelve a iniciar sesión.</Alert>}
      {auth.status === 'offline' && <Alert tone="warn">Sin conexión con el servidor. Necesitas conexión para iniciar sesión.</Alert>}
      <form className="stack" onSubmit={submit} noValidate>
        {mfa ? (
          <Field label="Código de verificación" required>
            <Input
              inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
        ) : (
          <>
            <Field label="Correo electrónico" required>
              <Input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} maxLength={160} />
            </Field>
            <Field label="Contraseña" required>
              <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} maxLength={128} />
            </Field>
          </>
        )}
        {error && <Alert tone="error">{error}</Alert>}
        <Button type="submit" variant="primary" size="lg" block loading={busy} icon={mfa ? ShieldCheck : LogIn}
          disabled={mfa ? code.length !== 6 : !email || !password}
        >
          {mfa ? 'Verificar' : 'Entrar'}
        </Button>
        {mfa
          ? <Button variant="ghost" onClick={() => auth.logout()}>Cancelar</Button>
          : <Link to="/recuperar" className="small" style={{ textAlign: 'center' }}>¿Olvidaste tu contraseña?</Link>}
      </form>
    </AuthFrame>
  );
}
