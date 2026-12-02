import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { get, post, setCsrfToken, ApiError } from './lib/api';
import { clearOutbox } from './pwa/outbox';
import { disablePush } from './pwa/push';

const AuthContext = createContext(null);

// Perfil mínimo (sin tokens ni contraseñas) para poder abrir la app sin conexión.
// Solo habilita la interfaz: toda operación se valida en el servidor al reconectar.
const PROFILE_KEY = 'tpc_offline_profile';
const saveProfile = (p) => { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* */ } };
const loadProfile = () => { try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); } catch { return null; } };
const clearProfile = () => { try { localStorage.removeItem(PROFILE_KEY); } catch { /* */ } };

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null, mfaPending: false, mfaSetupRequired: false });

  const refresh = useCallback(async () => {
    try {
      const me = await get('/auth/me');
      setCsrfToken(me.csrfToken);
      setState({
        status: me.mfaPending ? 'mfa' : 'authenticated',
        user: me.user,
        mfaPending: me.mfaPending,
        mfaSetupRequired: me.mfaSetupRequired,
      });
      if (!me.mfaPending) {
        saveProfile({ user: me.user, mfaSetupRequired: me.mfaSetupRequired });
        window.dispatchEvent(new Event('auth:refreshed'));
      }
      return me;
    } catch (err) {
      setCsrfToken(null);
      const offline = err instanceof ApiError && err.code === 'OFFLINE';
      const profile = offline ? loadProfile() : null;
      if (profile) {
        setState({ status: 'authenticated', user: profile.user, offline: true, mfaSetupRequired: false });
      } else {
        if (!offline) clearProfile();
        setState({ status: offline ? 'offline' : 'anonymous', user: null });
      }
      return null;
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  // Al recuperar la conexión se revalida la sesión antes de sincronizar pendientes.
  useEffect(() => {
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [refresh]);

  useEffect(() => {
    const expired = () => setState((s) => (s.status === 'authenticated' ? { status: 'anonymous', user: null, expired: true } : s));
    const required = () => refresh();
    window.addEventListener('auth:expired', expired);
    window.addEventListener('auth:required', required);
    return () => {
      window.removeEventListener('auth:expired', expired);
      window.removeEventListener('auth:required', required);
    };
  }, [refresh]);

  const login = useCallback(async (email, password) => {
    const res = await post('/auth/login', { email, password });
    if (res.csrfToken) setCsrfToken(res.csrfToken);
    await refresh();
    return res;
  }, [refresh]);

  const verifyMfa = useCallback(async (code) => {
    const res = await post('/auth/mfa/verify', { code });
    setCsrfToken(res.csrfToken);
    await refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    // Este dispositivo deja de recibir avisos push de la cuenta.
    await disablePush().catch(() => {});
    try { await post('/auth/logout'); } catch { /* sin conexión: se limpia igual */ }
    setCsrfToken(null);
    clearProfile();
    // Limpia datos locales: cola offline, metadatos y datos de consulta en caché.
    await clearOutbox().catch(() => {});
    if ('caches' in window) await caches.delete('datos-consulta').catch(() => {});
    setState({ status: 'anonymous', user: null });
  }, []);

  const value = useMemo(() => {
    const perms = new Set(state.user?.permissions || []);
    return {
      ...state,
      refresh,
      login,
      verifyMfa,
      logout,
      can: (...codes) => codes.every((c) => perms.has(c)),
      canAny: (...codes) => codes.some((c) => perms.has(c)),
    };
  }, [state, refresh, login, verifyMfa, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
