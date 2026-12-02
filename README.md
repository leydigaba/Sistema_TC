# Taller PC — Sistema de inventario, ventas y reparaciones (PWA)

Aplicación web instalable (PWA) para administrar un negocio de venta de computadoras, componentes y accesorios, y de reparación de equipos.

## Arquitectura

```
┌──────────────────────────┐      HTTPS (misma origen)      ┌──────────────────────────┐      ┌──────────────┐
│ Frontend (web/)          │  ── cookie HttpOnly + CSRF ──▶ │ API REST (server/)       │ ───▶ │ PostgreSQL   │
│ React 18 + Vite + PWA    │                                │ Node.js + Express        │      │ (relacional) │
│ Service Worker (Workbox) │ ◀──────── JSON / PDF / XLSX ── │ Zod · Argon2id · RBAC    │      └──────────────┘
└──────────────────────────┘                                └──────────────────────────┘
```

| Capa | Tecnología | Responsabilidad |
|---|---|---|
| Interfaz | React 18, React Router 7, Recharts, lucide-react | Pantallas, validación en el cliente, gráficas |
| PWA | vite-plugin-pwa (Workbox, injectManifest) | Manifest, service worker propio, Background/Periodic Sync, Push, actualización controlada |
| API | Express 4, Zod 4 | Validación, reglas de negocio, permisos, transacciones |
| Seguridad | Argon2id, otplib (TOTP), Helmet, express-rate-limit | Contraseñas, 2FA, encabezados, límites |
| Notificaciones | web-push (VAPID) | Envío push a los dispositivos suscritos |
| Datos | PostgreSQL 14+ (`pg`, consultas parametrizadas) | Integridad, transacciones, auditoría |
| Documentos | pdfkit, exceljs | Tickets, comprobantes y reportes PDF/Excel |

### Estructura

```
server/
  db/migrations/        Migraciones SQL versionadas (esquema, restricciones, índices, roles y permisos)
  scripts/              migrate.js · seed.js · backup.js (respaldo/restauración cifrados)
  src/config.js         Configuración desde variables de entorno (falla si falta algo crítico)
  src/app.js            Middlewares de seguridad y montaje de módulos
  src/middleware/       auth (sesiones, RBAC, CSRF, origen) · idempotency · errorHandler
  src/lib/              stock (movimientos con bloqueo) · money (centavos) · pdf · files · audit · validate
  src/modules/          auth · admin · inventory · sales · repairs · customers · suppliers · dashboard · reports
  test/                 Pruebas de integración (node:test + supertest)
web/
  src/pages/            Panel, Inventario, Ventas, Reparaciones, Clientes, Proveedores, Reportes, Administración
  src/components/       Layout, UI, gráficas, selector de clientes, captura de pagos
  src/pwa/              Registro del service worker y cola offline (IndexedDB)
```

## Puesta en marcha (desarrollo)

Requisitos: Node.js 20+ y PostgreSQL 14+.

```sh
npm install
cp server/.env.example server/.env      # completa DATABASE_URL, APP_ENCRYPTION_KEY, ADMIN_EMAIL/ADMIN_PASSWORD
npm run db:migrate
npm run db:seed --workspace server -- --demo   # administrador + categorías, marcas y servicios base
npm run dev                              # API en :4000 y Vite en :5173 (proxy /api)
```

Genera claves con `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

> En este equipo se creó un clúster PostgreSQL 17 de desarrollo independiente en el puerto **5433**
> (datos en `C:\Users\LENOVO\.tallerpc-pgdata`). Para iniciarlo tras reiniciar Windows:
> `"C:\Program Files\PostgreSQL\17\bin\pg_ctl.exe" -D C:\Users\LENOVO\.tallerpc-pgdata -o "-p 5433" -l C:\Users\LENOVO\.tallerpc-pgdata\server.log start`

## Módulos

- **Panel:** ventas e ingresos del día, productos, stock bajo/agotados, reparaciones pendientes/terminadas, pagos pendientes, gráfica de 14 días, más vendidos, actividad reciente y accesos rápidos. El empleado ve solo sus propias cifras.
- **Inventario:** productos con SKU, categoría, marca, modelo, proveedor, imágenes, número de serie por unidad, precios de compra/venta, stock mínimo; entradas, salidas y ajustes con motivo y confirmación; historial inmutable de movimientos; alertas de stock.
- **Ventas** (dos operaciones independientes, sin venta mixta):
  - *Venta de productos:* búsqueda por nombre/SKU (compatible con lector de código de barras), carrito, descuentos según permiso y límite, IVA, pago en efectivo/tarjeta/transferencia, cambio, folio `V-000001`, ticket PDF, descuento automático de existencias.
  - *Cobro de reparación:* búsqueda por folio, conceptos, mano de obra y refacciones, anticipos, saldo, pago y comprobante PDF.
  - Historiales separados para ventas y cobros de reparación.
- **Reparaciones:** recepción con cliente y equipo, accesorios, falla, diagnóstico, técnico, observaciones, fotografías, conceptos de cobro, refacciones desde inventario, anticipos, saldo, 9 estados + cancelación, historial de estados, orden de servicio PDF.
- **Clientes:** datos de contacto, equipos registrados, historial de compras y reparaciones, saldo pendiente.
- **Proveedores y compras:** razón social, RFC, contacto, productos suministrados, historial de compras; la recepción confirmada suma existencias, registra series y actualiza el costo.
- **Reportes:** ventas e ingresos, más vendidos, existencias, agotados, movimientos, reparaciones, ingresos por reparaciones, servicios más solicitados, ventas por empleado, compras por proveedor y clientes frecuentes. Filtros por fecha, gráficas, tablas y exportación a **Excel** y **PDF**.
- **Administración:** empleados, permisos del rol Empleado, configuración del negocio (IVA, descuento máximo, textos de tickets), catálogo de servicios y bitácora de auditoría.

## Roles y permisos

Los permisos se guardan en la base de datos (`permissions`, `role_permissions`) y **se validan en cada endpoint del servidor**; la interfaz solo oculta lo que no corresponde.

- **Administrador:** acceso completo.
- **Empleado** (por defecto): panel propio, consultar inventario, registrar ventas y descuentos limitados, cobrar reparaciones, registrar clientes y reparaciones, actualizar seguimiento, reportes de existencias, y consultar solo sus propias ventas.
- El administrador puede ampliar o reducir los permisos del Empleado. Los permisos marcados como *solo administrador* (usuarios, configuración, bitácora, reportes financieros, cancelaciones, ajustes, anulación de pagos) **no se pueden delegar**.

## Seguridad implementada

**Autenticación:** contraseñas con **Argon2id**; política de 12+ caracteres con letras y números; sesiones de servidor con token aleatorio guardado como hash SHA-256; cookie `HttpOnly`, `SameSite=Strict` y `Secure` + prefijo `__Host-` en producción; expiración por inactividad (30 min) y absoluta (12 h); revocación de sesiones; bloqueo temporal tras 5 intentos fallidos; respuestas uniformes para no revelar si un correo existe; recuperación por enlace de un solo uso (30 min); contraseñas temporales que deben cambiarse; **2FA TOTP** con protección contra reutilización de códigos (obligatoria para administradores con `REQUIRE_ADMIN_2FA=true`).

**Protección de datos:** validación con Zod en el servidor y en formularios; consultas 100 % parametrizadas; React escapa toda salida (XSS); **CSRF** por token sincronizado + verificación de `Origin`; CORS restringido; Helmet con **CSP estricta**, HSTS, `frame-ancestors 'none'`; límite de peticiones global y estricto en login/recuperación; `Cache-Control: no-store` en toda la API; errores genéricos con referencia (sin detalles técnicos); secretos solo en variables de entorno; secretos TOTP cifrados con AES-256-GCM; protección contra inyección de fórmulas en Excel.

**Archivos:** solo JPG/PNG/WEBP verificados por su firma binaria (no por extensión); máximo 5 MB; nombres aleatorios (UUID); almacenamiento fuera de carpetas públicas; descarga solo vía API con verificación de permisos y `nosniff`.

**Operaciones:** transacciones en ventas, compras, refacciones, pagos y cancelaciones; bloqueo de filas (`SELECT … FOR UPDATE`, en orden de id) para evitar sobreventa concurrente; restricciones `CHECK (stock >= 0)`; claves **Idempotency-Key** contra ventas/pagos duplicados (doble clic, reintentos, sincronización offline); precios y totales siempre calculados en el servidor y en centavos; nunca se guarda el número completo de tarjeta (solo últimos 4 dígitos); cancelaciones, anulaciones y ajustes con motivo y confirmación; **bitácora de auditoría y de movimientos inmutable** (triggers que impiden `UPDATE/DELETE`).

## PWA, sincronización en segundo plano y modo sin conexión

- Instalable en computadora, tablet y celular (manifest, íconos normales y *maskable*, accesos directos, pantalla de inicio).
- **Service worker propio** (`web/src/sw.js`, Workbox): precarga de la app, caché de datos de consulta, Background Sync, Periodic Sync y Push.
- **Actualización controlada:** cuando hay versión nueva aparece “Actualizar ahora”; no se recarga sola.

### Operaciones pendientes

Sin conexión (o si la red falla al enviar) se pueden registrar **ventas, compras, movimientos de inventario, pagos de reparaciones, clientes y recepciones de reparación**. Quedan en una cola local (IndexedDB) y el ícono de nube de la barra superior muestra cada una con su estado:

| Estado | Significado |
|---|---|
| Pendiente | Guardada en el dispositivo; **no está confirmada** (sin folio ni ticket) |
| Sincronizando… | Enviándose al servidor |
| Completada | El servidor la validó y registró; muestra el folio real |
| Error | El servidor la rechazó (p. ej. existencias insuficientes o precio cambiado); se puede reintentar o descartar |

También muestra **la hora de la última sincronización** y de la última actualización de los datos de consulta.

- **Background Sync** (Chrome, Edge, Android): el service worker envía la cola al recuperar la conexión, aunque la app esté cerrada.
- **Mecanismo alternativo** (Firefox, Safari/iOS, o si el sync falla): la app sincroniza al abrirse, al recuperar la conexión, al volver a primer plano, cada 5 minutos y con el botón “Sincronizar”.
- **Sin duplicados:** cada operación lleva un `Idempotency-Key`; si se reenvía (reintento, sync del service worker y de la página a la vez), el servidor devuelve el resultado original.
- El servidor valida todo al recibirlo (precios, existencias, permisos). Las operaciones sin sesión válida esperan a que el usuario vuelva a iniciar sesión, y cada usuario solo envía sus propias operaciones.
- Al confirmarse, los datos capturados se borran del dispositivo; solo queda el resumen (folio) por 24 h.
- **Datos de consulta sin conexión:** catálogo (nombre, SKU, precio de venta, existencia), configuración (IVA) y lista de proveedores. Se actualizan después de cada sincronización, al abrir la app y, en Chrome con la app instalada, con **Periodic Background Sync**. Nunca se guardan costos, clientes ni datos financieros.
- Al cerrar sesión se borran la cola, los datos de consulta y el perfil guardado, y el dispositivo se da de baja de las notificaciones push.

### Notificaciones

Bandeja en la campana de la barra superior y **notificaciones push** (Push API + Notifications API) cuando el usuario las activa en *Mi perfil* o desde la campana:

| Aviso | Quién lo recibe |
|---|---|
| Trabajo asignado | Técnico asignado a una reparación |
| Cambio de responsable | Técnico anterior al reasignar |
| Trabajo pendiente / atrasado | Técnico (o administradores si no hay); revisión cada 15 min, una vez al día por reparación |
| Trabajo terminado / listo para entregar | Quien recibió el equipo y administradores |
| Inventario: stock bajo o agotado | Quien gestiona inventario o compras (al cruzar el mínimo) |
| Compras registradas o recibidas | Quien gestiona compras |
| Productos pendientes de reacondicionamiento | Técnicos con permiso de reacondicionamiento (al marcarse y resumen diario) |
| Operaciones que requieren autorización | Quien puede autorizar (cancelaciones, ajustes) y reparaciones que esperan autorización del cliente |
| Autorización resuelta | Quien hizo la solicitud |

- Los avisos se crean dentro de la misma transacción que la operación (una operación revertida no notifica) y el push se envía después de confirmarla.
- Cada usuario elige qué tipos recibe como push; todos siguen visibles en la bandeja.
- La carga útil del push es mínima (tipo, mensaje y referencia); no incluye montos ni datos personales sensibles.
- Requiere `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT` (correo de contacto real) en `server/.env`. En iPhone/iPad, push solo funciona con la app instalada en la pantalla de inicio (iOS 16.4+).

### Autorizaciones y reacondicionamiento

- **Autorizaciones:** un empleado puede *solicitar* la cancelación de una venta o un ajuste de inventario. Un administrador la autoriza (se ejecuta con la misma lógica transaccional) o la rechaza con motivo. Nadie puede autorizar su propia solicitud, y solo puede haber una solicitud pendiente por venta o producto.
- **Reacondicionamiento:** los productos tienen condición (nuevo, usado, reacondicionado) y estado de reacondicionamiento. Los productos *pendientes* o *en proceso* no se pueden vender; al terminarse pasan a "reacondicionado".

## Pruebas

```sh
npm test        # 46 pruebas de integración contra la BD <nombre>_test (se reinicia en cada archivo)
```

Cubren: inicio/cierre de sesión, bloqueo, expiración, CSRF, origen, recuperación de contraseña, 2FA, permisos de administrador y empleado, alta/edición de productos, entradas/salidas/ajustes, series, compras, validación e inyección SQL, carga de archivos, ventas (totales, cambio, stock, concurrencia, idempotencia, descuentos, cancelación), reparaciones (anticipos, conceptos, refacciones, saldo, entrega, anulación, cancelación), historial de clientes, reportes y exportaciones, y panel.

Además cubren notificaciones (asignación, reasignación, terminado, stock bajo, compras, reacondicionamiento, recordatorios sin duplicar), push (suscripción, preferencias, tolerancia a fallos), autorizaciones e idempotencia de movimientos.

Además se verificó la aplicación compilada en Chrome, incluyendo: push real (servidor → FCM → navegador → notificación mostrada por el service worker), Background Sync confirmando una venta con la app sin red, servidor caído → operación pendiente → sincronización al reabrir sin duplicados, movimiento sin conexión y flujo de autorización. También: login, alta de producto, venta con cambio, recepción y cobro de reparación, reportes, instalación (manifest + service worker activo), catálogo sin conexión, cola offline con sincronización, vista móvil y permisos del empleado.

## Despliegue en producción

1. Servidor con Node.js 20+ y PostgreSQL (usuario de BD propio, sin superusuario).
2. `npm ci && npm run build` (el API sirve `web/dist` desde el mismo dominio).
3. `server/.env` con `NODE_ENV=production`, `PUBLIC_APP_URL` y `CLIENT_ORIGIN` en **https://**, claves nuevas, `TRUST_PROXY=1`, SMTP real, claves VAPID nuevas con un `VAPID_SUBJECT` real y, de preferencia, `REQUIRE_ADMIN_2FA=true`. Push y Background Sync requieren HTTPS (o `localhost`).
4. `npm run db:migrate && npm run db:seed`, luego `npm start` (con un gestor de procesos: NSSM/servicio de Windows, systemd o pm2).
5. Proxy inverso con TLS. Ejemplo con Caddy (certificado automático):

   ```
   taller.tudominio.com {
     reverse_proxy 127.0.0.1:4000
   }
   ```

   En producción el API rechaza peticiones que no lleguen por HTTPS y envía HSTS.

### Respaldos

`npm run db:backup` genera un volcado `pg_dump` **cifrado con AES-256-GCM** (`BACKUP_KEY`) en `BACKUP_DIR` y conserva los últimos `BACKUP_KEEP`. Restaurar: `npm run db:restore --workspace server -- <archivo.enc>`.

Programación diaria en Windows (Programador de tareas):

```
schtasks /Create /SC DAILY /ST 23:30 /TN "TallerPC respaldo" /TR "cmd /c cd /d C:\ruta\al\proyecto && npm run db:backup"
```

Guarda una copia de `BACKUP_KEY` fuera del servidor y copia los respaldos a otro medio (sin la clave no se pueden leer). Respalda también `server/uploads/`.

## Notas

- `uuid` (vía exceljs) aparece en `npm audit` como moderada; solo aplica cuando se pasa un búfer a `uuid`, y exceljs no lo hace.
- Los folios son consecutivos por tipo: `V-` ventas, `R-` reparaciones, `P-` pagos de reparación, `C-` compras.
