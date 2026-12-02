-- =====================================================================
-- Notificaciones (in-app + push), autorizaciones y reacondicionamiento
-- =====================================================================

-- Notificaciones persistentes por usuario
CREATE TABLE notifications (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN (
                'job_assigned','responsible_changed','repair_pending','repair_overdue','job_finished',
                'low_stock','purchase_registered','refurbish_pending','approval_required','approval_resolved','test')),
  message     TEXT NOT NULL CHECK (length(message) <= 300),
  ref_label   TEXT CHECK (length(ref_label) <= 120),   -- p. ej. "Reparación R-000008"
  link        TEXT CHECK (link ~ '^/[A-Za-z0-9/_?=&.-]*$'),
  dedupe_key  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ,
  pushed_at   TIMESTAMPTZ
);
CREATE INDEX notifications_user_idx ON notifications(user_id, created_at DESC);
CREATE INDEX notifications_unpushed_idx ON notifications(id) WHERE pushed_at IS NULL;
CREATE UNIQUE INDEX notifications_dedupe_uq ON notifications(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Suscripciones Web Push (una por navegador/dispositivo)
CREATE TABLE push_subscriptions (
  id              BIGSERIAL PRIMARY KEY,
  user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint        TEXT NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh          TEXT NOT NULL CHECK (length(p256dh) <= 200),
  auth            TEXT NOT NULL CHECK (length(auth) <= 100),
  user_agent      TEXT,
  failures        INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at TIMESTAMPTZ
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions(user_id);

-- Tipos de aviso que el usuario NO quiere recibir como push (siguen visibles en la app)
CREATE TABLE push_muted_types (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type    TEXT NOT NULL,
  PRIMARY KEY (user_id, type)
);

-- Solicitudes de autorización (operaciones que un empleado no puede ejecutar solo)
CREATE TABLE approval_requests (
  id               BIGSERIAL PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('sale_cancel','inventory_adjustment')),
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  sale_id          BIGINT REFERENCES sales(id),
  product_id       BIGINT REFERENCES products(id),
  counted_quantity INTEGER CHECK (counted_quantity >= 0),
  stock_at_request INTEGER CHECK (stock_at_request >= 0),
  reason           TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  requested_by     BIGINT NOT NULL REFERENCES users(id),
  requested_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_by      BIGINT REFERENCES users(id),
  resolved_at      TIMESTAMPTZ,
  resolution_note  TEXT CHECK (length(resolution_note) <= 300),
  CHECK (kind <> 'sale_cancel' OR sale_id IS NOT NULL),
  CHECK (kind <> 'inventory_adjustment' OR (product_id IS NOT NULL AND counted_quantity IS NOT NULL AND stock_at_request IS NOT NULL)),
  CHECK (status = 'pending' OR resolved_at IS NOT NULL)
);
CREATE UNIQUE INDEX approval_one_pending_sale ON approval_requests(sale_id) WHERE status = 'pending' AND kind = 'sale_cancel';
CREATE UNIQUE INDEX approval_one_pending_product ON approval_requests(product_id) WHERE status = 'pending' AND kind = 'inventory_adjustment';
CREATE INDEX approval_status_idx ON approval_requests(status, requested_at DESC);

-- Reacondicionamiento de productos (equipos usados que deben prepararse antes de venderse)
ALTER TABLE products
  ADD COLUMN condition TEXT NOT NULL DEFAULT 'new' CHECK (condition IN ('new','used','refurbished')),
  ADD COLUMN refurbish_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (refurbish_status IN ('not_required','pending','in_progress','done')),
  ADD COLUMN refurbish_notes TEXT CHECK (length(refurbish_notes) <= 1000),
  ADD COLUMN refurbish_updated_at TIMESTAMPTZ;
CREATE INDEX products_refurbish_idx ON products(id) WHERE refurbish_status IN ('pending','in_progress');

-- Permisos nuevos
INSERT INTO permissions(code, module, description, admin_only) VALUES
  ('approvals.request',   'sales',     'Solicitar autorizaciones (cancelaciones y ajustes)', FALSE),
  ('inventory.refurbish', 'inventory', 'Actualizar el reacondicionamiento de productos', FALSE);

INSERT INTO role_permissions(role_id, permission_code)
  SELECT r.id, p.code FROM roles r CROSS JOIN permissions p
   WHERE p.code IN ('approvals.request','inventory.refurbish') AND r.code IN ('admin','employee');
