import { useAuth } from '../auth';
import { Button } from '../components/ui';
import { AuthFrame } from './Login';
import { ChangePasswordForm, TwoFactorSetup } from './Profile';

/** Pantalla obligatoria: contraseña temporal o 2FA requerido para administradores. */
export default function RequiredSetup() {
  const { user, mfaSetupRequired, refresh, logout } = useAuth();
  return (
    <AuthFrame>
      {user.mustChangePassword ? (
        <>
          <div>
            <h1>Cambia tu contraseña</h1>
            <p className="muted" style={{ marginTop: 6 }}>Por seguridad, reemplaza la contraseña temporal asignada por el administrador.</p>
          </div>
          <ChangePasswordForm onDone={refresh} />
        </>
      ) : mfaSetupRequired && (
        <>
          <div>
            <h1>Activa la verificación en dos pasos</h1>
            <p className="muted" style={{ marginTop: 6 }}>Las cuentas de administrador deben protegerse con un segundo factor.</p>
          </div>
          <TwoFactorSetup onDone={refresh} />
        </>
      )}
      <Button variant="ghost" onClick={logout}>Cerrar sesión</Button>
    </AuthFrame>
  );
}
