'use strict';
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const { query } = require('./db');
const {
  loadSession, requireAuth, csrfProtection, originCheck, requireAnyPermission,
} = require('./middleware/auth');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

const auth = require('./modules/auth');
const admin = require('./modules/admin');
const inventory = require('./modules/inventory');
const customers = require('./modules/customers');
const { suppliers, purchases } = require('./modules/suppliers');
const sales = require('./modules/sales');
const repairs = require('./modules/repairs');
const dashboard = require('./modules/dashboard');
const reports = require('./modules/reports');
const notifications = require('./modules/notifications');
const approvals = require('./modules/approvals');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  // HTTPS obligatorio en producción (detrás de un proxy con TRUST_PROXY).
  if (config.isProduction) {
    app.use((req, res, next) => {
      if (req.secure) return next();
      if (req.method === 'GET') return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
      return res.status(403).json({ error: 'Se requiere HTTPS.' });
    });
  }

  // Encabezados de seguridad y Content Security Policy estricta.
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"], // estilos en línea de las gráficas SVG
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.isProduction ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false,
    strictTransportSecurity: config.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'same-origin' },
  }));
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
    next();
  });

  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || config.allowedOrigins.includes(origin)),
    credentials: true,
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  }));
  app.use(express.json({ limit: '300kb' }));
  app.use(cookieParser());

  // ------------------------------------------------------------------ API
  const api = express.Router();
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store'); // por defecto nada de la API se guarda en caché
    next();
  });
  api.use(rateLimit({
    windowMs: 60 * 1000,
    limit: config.security.apiRateLimitPerMinute,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.isTest && !process.env.TEST_RATE_LIMIT,
    message: { error: 'Demasiadas solicitudes. Espera un momento.' },
  }));
  api.use(originCheck);
  api.use(loadSession);
  api.use(csrfProtection);

  api.get('/health', async (_req, res) => {
    try {
      await query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  api.use('/auth', auth.router);
  api.use(requireAuth); // todo lo siguiente requiere sesión completa
  api.use('/', admin.router);
  api.use('/', dashboard.router);
  api.use('/', notifications.router);
  api.use('/approvals', approvals.router);
  api.use('/inventory', inventory.router);
  api.use('/customers', customers.router);
  api.use('/suppliers', suppliers);
  api.use('/purchases', purchases);
  api.use('/sales', sales.router);
  api.use('/repairs', repairs.router);
  api.use('/repair-payments', repairs.payments);
  api.use('/reports', requireAnyPermission('reports.inventory', 'reports.financial'), reports.router);
  api.use(notFoundHandler);

  app.use('/api', api);

  // ------------------------------------------------- frontend compilado (producción)
  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    app.use(express.static(config.webDist, {
      index: false,
      setHeaders(res, filePath) {
        const base = path.basename(filePath);
        if (base === 'sw.js' || base === 'manifest.webmanifest' || base.startsWith('workbox-')) {
          res.set('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.set('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.get('*', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.webDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
