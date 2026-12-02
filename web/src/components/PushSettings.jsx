import { useEffect, useState } from 'react';
import { BellOff, BellRing, Send } from 'lucide-react';
import { post, put } from '../lib/api';
import { backgroundSyncSupported } from '../pwa/outbox';
import {
  disablePush, enablePush, getPushStatus, pushSupported,
} from '../pwa/push';
import {
  Alert, Badge, Button, Card, Check, Spinner, useToast,
} from './ui';

/** Configuración de notificaciones push del dispositivo actual. */
export default function PushSettings() {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [muted, setMuted] = useState(new Set());
  const toast = useToast();
  const load = () => getPushStatus().then((s) => { setSt(s); setMuted(new Set(s.types.filter((t) => t.muted).map((t) => t.type))); }).catch(() => setSt({ error: true }));
  useEffect(() => { load(); }, []);

  const run = async (fn, msg) => {
    setBusy(true);
    try { await fn(); if (msg) toast(msg); await load(); } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };

  if (!st) return <Card title="Notificaciones push"><Spinner /></Card>;
  const supported = pushSupported();
  return (
    <Card title="Notificaciones push" subtitle="Avisos en este dispositivo aunque la app esté cerrada."
      actions={st.subscribed ? <Badge tone="accent" icon={BellRing}>Activas aquí</Badge> : <Badge icon={BellOff}>Inactivas</Badge>}
    >
      <div className="stack">
        {!supported && <Alert tone="warn">Este navegador no admite notificaciones push. En iPhone/iPad, instala la app en la pantalla de inicio (iOS 16.4 o posterior).</Alert>}
        {supported && !st.serverEnabled && <Alert tone="warn">El servidor no tiene configuradas las claves de notificaciones push.</Alert>}
        {st.permission === 'denied' && <Alert tone="warn">Bloqueaste las notificaciones para este sitio. Permítelas desde la configuración del navegador.</Alert>}
        {supported && st.serverEnabled && st.permission !== 'denied' && (
          <div className="row">
            {st.subscribed ? (
              <>
                <Button icon={Send} loading={busy} onClick={() => run(() => post('/push/test'), 'Notificación de prueba enviada.')}>Enviar prueba</Button>
                <Button variant="danger" icon={BellOff} loading={busy} onClick={() => run(disablePush, 'Notificaciones desactivadas en este dispositivo.')}>Desactivar</Button>
              </>
            ) : (
              <Button variant="primary" icon={BellRing} loading={busy} onClick={() => run(enablePush, 'Notificaciones activadas.')}>Activar en este dispositivo</Button>
            )}
          </div>
        )}
        {st.types && (
          <div>
            <div className="small strong" style={{ marginBottom: 6 }}>Recibir como push</div>
            <div className="stack" style={{ gap: 6 }}>
              {st.types.map((t) => (
                <Check key={t.type} label={t.label} checked={!muted.has(t.type)}
                  onChange={(e) => {
                    const m = new Set(muted);
                    if (e.target.checked) m.delete(t.type); else m.add(t.type);
                    setMuted(m);
                    put('/push/preferences', { muted: [...m] }).catch((err) => toast(err.message, 'error'));
                  }}
                />
              ))}
            </div>
            <p className="small muted" style={{ marginTop: 6 }}>Todos los avisos siguen apareciendo en la campana de la aplicación.</p>
          </div>
        )}
        <p className="small muted">
          Sincronización en segundo plano: {backgroundSyncSupported() ? 'disponible en este navegador.' : 'no disponible; las operaciones pendientes se envían al abrir la app.'}
        </p>
      </div>
    </Card>
  );
}
