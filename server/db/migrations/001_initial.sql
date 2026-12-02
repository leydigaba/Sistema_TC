-- =====================================================================
-- Taller PC · Esquema inicial
-- Todas las cantidades monetarias se guardan como NUMERIC(12,2).
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------
-- Seguridad: roles, permisos, usuarios, sesiones
-- ---------------------------------------------------------------------
CREATE TABLE roles (
  id          SMALLSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z_]+$'),
  name        TEXT NOT NULL,
  is_admin    BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE permissions (
  code        TEXT PRIMARY KEY CHECK (code ~ '^[a-z_]+\.[a-z_]+$'),
  module      TEXT NOT NULL,
  description TEXT NOT NULL,
  admin_only  BOOLEAN NOT NULL DEFAULT FALSE  -- nunca asignable a roles no administrativos
);

CREATE TABLE role_permissions (
  role_id         SMALLINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE users (
  id                  BIGSERIAL PRIMARY KEY,
  role_id             SMALLINT NOT NULL REFERENCES roles(id),
  first_name          TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 80),
  last_name           TEXT NOT NULL DEFAULT '' CHECK (length(last_name) <= 80),
  email               TEXT NOT NULL CHECK (email = lower(email) AND length(email) <= 160),
  phone               TEXT CHECK (length(phone) <= 30),
  password_hash       TEXT NOT NULL,
  password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins       INTEGER NOT NULL DEFAULT 0,
  locked_until        TIMESTAMPTZ,
  totp_secret         TEXT,               -- cifrado (AES-256-GCM) con APP_ENCRYPTION_KEY
  totp_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  totp_last_step      BIGINT,             -- evita reutilizar el mismo código TOTP
  last_login_at       TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users(email);

CREATE TABLE sessions (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,        -- SHA-256 del token; el token nunca se guarda
  csrf_token    TEXT NOT NULL,
  mfa_pending   BOOLEAN NOT NULL DEFAULT FALSE,
  ip            TEXT,
  user_agent    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX sessions_user_idx ON sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE password_resets (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Respuestas guardadas para peticiones con Idempotency-Key (evita duplicados)
CREATE TABLE idempotency_keys (
  key           TEXT NOT NULL,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method_path   TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status_code   INTEGER,
  response_body JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- ---------------------------------------------------------------------
-- Configuración del negocio
-- ---------------------------------------------------------------------
CREATE TABLE settings (
  id                     SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  business_name          TEXT NOT NULL DEFAULT 'Taller de Laptops y CPUs',
  legal_name             TEXT,
  rfc                    TEXT,
  address                TEXT,
  phone                  TEXT,
  email                  TEXT,
  tax_rate               NUMERIC(5,4) NOT NULL DEFAULT 0.16 CHECK (tax_rate >= 0 AND tax_rate < 1),
  prices_include_tax     BOOLEAN NOT NULL DEFAULT TRUE,
  max_employee_discount  NUMERIC(5,2) NOT NULL DEFAULT 10 CHECK (max_employee_discount BETWEEN 0 AND 100),
  ticket_footer          TEXT DEFAULT 'Gracias por su compra. Nos adaptamos a tu presupuesto.',
  repair_terms           TEXT DEFAULT 'Equipos no reclamados después de 30 días causarán almacenaje.',
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO settings(id) VALUES (1);

-- Contadores de folios (atómicos por tipo)
CREATE TABLE folio_counters (
  prefix TEXT PRIMARY KEY,
  last_value BIGINT NOT NULL DEFAULT 0
);
INSERT INTO folio_counters(prefix) VALUES ('V'), ('R'), ('C'), ('P');

-- ---------------------------------------------------------------------
-- Catálogos
-- ---------------------------------------------------------------------
CREATE TABLE categories (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX categories_name_uq ON categories(lower(name));

CREATE TABLE brands (
  id      BIGSERIAL PRIMARY KEY,
  name    TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  active  BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX brands_name_uq ON brands(lower(name));

CREATE TABLE suppliers (
  id            BIGSERIAL PRIMARY KEY,
  business_name TEXT NOT NULL CHECK (length(business_name) BETWEEN 1 AND 160),
  rfc           TEXT CHECK (rfc IS NULL OR rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
  contact_name  TEXT,
  phone         TEXT,
  email         TEXT,
  address       TEXT,
  notes         TEXT,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_by    BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX suppliers_name_trgm ON suppliers USING gin (business_name gin_trgm_ops);

-- Catálogo de servicios (mano de obra)
CREATE TABLE services (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description   TEXT,
  default_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (default_price >= 0),
  active        BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX services_name_uq ON services(lower(name));

-- ---------------------------------------------------------------------
-- Inventario
-- ---------------------------------------------------------------------
CREATE TABLE products (
  id           BIGSERIAL PRIMARY KEY,
  sku          TEXT NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'),
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  description  TEXT,
  category_id  BIGINT REFERENCES categories(id),
  brand_id     BIGINT REFERENCES brands(id),
  model        TEXT,
  supplier_id  BIGINT REFERENCES suppliers(id),
  product_type TEXT NOT NULL DEFAULT 'accessory'
               CHECK (product_type IN ('computer','laptop','component','accessory','spare_part','other')),
  track_serial BOOLEAN NOT NULL DEFAULT FALSE,
  cost_price   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  sale_price   NUMERIC(12,2) NOT NULL CHECK (sale_price >= 0),
  stock        INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  min_stock    INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  location     TEXT,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   BIGINT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX products_sku_uq ON products(sku);
CREATE INDEX products_name_trgm ON products USING gin (name gin_trgm_ops);
CREATE INDEX products_category_idx ON products(category_id);
CREATE INDEX products_low_stock_idx ON products(id) WHERE active AND stock <= min_stock;

-- Unidades individuales con número de serie
CREATE TABLE product_serials (
  id          BIGSERIAL PRIMARY KEY,
  product_id  BIGINT NOT NULL REFERENCES products(id),
  serial      TEXT NOT NULL CHECK (length(serial) BETWEEN 1 AND 80),
  status      TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','sold','used','removed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_serials_uq ON product_serials(product_id, upper(serial));

-- Archivos (imágenes de productos, fotos de reparaciones). Se guardan fuera de la carpeta pública.
CREATE TABLE files (
  id            UUID PRIMARY KEY,
  storage_name  TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type     TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes > 0),
  scope         TEXT NOT NULL CHECK (scope IN ('product','repair')),
  uploaded_by   BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE product_images (
  product_id  BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  file_id     UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  is_primary  BOOLEAN NOT NULL DEFAULT FALSE,
  position    SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, file_id)
);

-- ---------------------------------------------------------------------
-- Clientes y equipos
-- ---------------------------------------------------------------------
CREATE TABLE customers (
  id          BIGSERIAL PRIMARY KEY,
  first_name  TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 80),
  last_name   TEXT NOT NULL DEFAULT '' CHECK (length(last_name) <= 120),
  phone       TEXT,
  email       TEXT,
  address     TEXT,
  rfc         TEXT,
  notes       TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX customers_name_trgm ON customers USING gin ((first_name || ' ' || last_name) gin_trgm_ops);
CREATE INDEX customers_phone_idx ON customers(phone);

CREATE TABLE equipment (
  id            BIGSERIAL PRIMARY KEY,
  customer_id   BIGINT NOT NULL REFERENCES customers(id),
  equipment_type TEXT NOT NULL CHECK (equipment_type IN ('laptop','desktop','all_in_one','tablet','printer','monitor','other')),
  brand         TEXT,
  model         TEXT,
  serial_number TEXT,
  description   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX equipment_customer_idx ON equipment(customer_id);

-- ---------------------------------------------------------------------
-- Compras a proveedores
-- ---------------------------------------------------------------------
CREATE TABLE purchases (
  id            BIGSERIAL PRIMARY KEY,
  folio         TEXT NOT NULL UNIQUE,
  supplier_id   BIGINT NOT NULL REFERENCES suppliers(id),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','received','cancelled')),
  invoice_ref   TEXT,
  notes         TEXT,
  total         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  created_by    BIGINT NOT NULL REFERENCES users(id),
  received_by   BIGINT REFERENCES users(id),
  received_at   TIMESTAMPTZ,
  cancelled_by  BIGINT REFERENCES users(id),
  cancelled_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX purchases_supplier_idx ON purchases(supplier_id, created_at DESC);

CREATE TABLE purchase_items (
  id          BIGSERIAL PRIMARY KEY,
  purchase_id BIGINT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id  BIGINT NOT NULL REFERENCES products(id),
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost   NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
  line_total  NUMERIC(12,2) NOT NULL CHECK (line_total >= 0),
  serials     TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX purchase_items_purchase_idx ON purchase_items(purchase_id);

-- ---------------------------------------------------------------------
-- Ventas de productos
-- ---------------------------------------------------------------------
CREATE TABLE sales (
  id              BIGSERIAL PRIMARY KEY,
  folio           TEXT NOT NULL UNIQUE,
  customer_id     BIGINT REFERENCES customers(id),       -- NULL = público general
  user_id         BIGINT NOT NULL REFERENCES users(id),
  status          TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','cancelled')),
  subtotal        NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),
  discount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax             NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  total           NUMERIC(12,2) NOT NULL CHECK (total >= 0),
  amount_received NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (amount_received >= 0),
  change_given    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (change_given >= 0),
  notes           TEXT,
  cancelled_by    BIGINT REFERENCES users(id),
  cancelled_at    TIMESTAMPTZ,
  cancel_reason   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'cancelled' OR (cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE INDEX sales_created_idx ON sales(created_at DESC);
CREATE INDEX sales_user_idx ON sales(user_id, created_at DESC);
CREATE INDEX sales_customer_idx ON sales(customer_id);

CREATE TABLE sale_items (
  id           BIGSERIAL PRIMARY KEY,
  sale_id      BIGINT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id   BIGINT NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,          -- copia histórica
  sku          TEXT NOT NULL,
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  unit_price   NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  unit_cost    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  line_total   NUMERIC(12,2) NOT NULL CHECK (line_total >= 0)
);
CREATE INDEX sale_items_sale_idx ON sale_items(sale_id);
CREATE INDEX sale_items_product_idx ON sale_items(product_id);

CREATE TABLE sale_item_serials (
  sale_item_id BIGINT NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  serial_id    BIGINT NOT NULL REFERENCES product_serials(id),
  PRIMARY KEY (sale_item_id, serial_id)
);

-- Pagos de ventas (efectivo, tarjeta, transferencia). Nunca se guarda el número completo de tarjeta.
CREATE TABLE sale_payments (
  id          BIGSERIAL PRIMARY KEY,
  sale_id     BIGINT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method      TEXT NOT NULL CHECK (method IN ('cash','card','transfer')),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reference   TEXT CHECK (length(reference) <= 60),
  card_last4  TEXT CHECK (card_last4 ~ '^[0-9]{4}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sale_payments_sale_idx ON sale_payments(sale_id);

-- ---------------------------------------------------------------------
-- Reparaciones
-- ---------------------------------------------------------------------
CREATE TABLE repairs (
  id                 BIGSERIAL PRIMARY KEY,
  folio              TEXT NOT NULL UNIQUE,
  customer_id        BIGINT NOT NULL REFERENCES customers(id),
  equipment_id       BIGINT NOT NULL REFERENCES equipment(id),
  technician_id      BIGINT REFERENCES users(id),
  status             TEXT NOT NULL DEFAULT 'received' CHECK (status IN (
                       'received','pending_diagnosis','diagnosing','awaiting_approval',
                       'repairing','awaiting_parts','finished','ready','delivered','cancelled')),
  accessories        TEXT,
  reported_problem   TEXT NOT NULL CHECK (length(reported_problem) BETWEEN 1 AND 2000),
  diagnosis          TEXT,
  observations       TEXT,
  estimated_cost     NUMERIC(12,2) CHECK (estimated_cost >= 0),
  estimated_delivery DATE,
  total              NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  paid               NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (paid >= 0),
  created_by         BIGINT NOT NULL REFERENCES users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ,
  delivered_at       TIMESTAMPTZ,
  delivered_by       BIGINT REFERENCES users(id)
);
CREATE INDEX repairs_status_idx ON repairs(status, created_at DESC);
CREATE INDEX repairs_customer_idx ON repairs(customer_id);
CREATE INDEX repairs_technician_idx ON repairs(technician_id);

-- Conceptos de cobro: mano de obra, refacciones de inventario u otros cargos
CREATE TABLE repair_items (
  id           BIGSERIAL PRIMARY KEY,
  repair_id    BIGINT NOT NULL REFERENCES repairs(id) ON DELETE CASCADE,
  item_type    TEXT NOT NULL CHECK (item_type IN ('labor','part','other')),
  service_id   BIGINT REFERENCES services(id),
  product_id   BIGINT REFERENCES products(id),
  serial_id    BIGINT REFERENCES product_serials(id),
  description  TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  unit_price   NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  unit_cost    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  line_total   NUMERIC(12,2) NOT NULL CHECK (line_total >= 0),
  created_by   BIGINT NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (item_type <> 'part' OR product_id IS NOT NULL)
);
CREATE INDEX repair_items_repair_idx ON repair_items(repair_id);

-- Anticipos y pagos de reparaciones
CREATE TABLE repair_payments (
  id            BIGSERIAL PRIMARY KEY,
  folio         TEXT NOT NULL UNIQUE,
  repair_id     BIGINT NOT NULL REFERENCES repairs(id),
  kind          TEXT NOT NULL CHECK (kind IN ('advance','payment')),
  method        TEXT NOT NULL CHECK (method IN ('cash','card','transfer')),
  amount        NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  amount_received NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (amount_received >= 0),
  change_given  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (change_given >= 0),
  reference     TEXT CHECK (length(reference) <= 60),
  card_last4    TEXT CHECK (card_last4 ~ '^[0-9]{4}$'),
  status        TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid','void')),
  user_id       BIGINT NOT NULL REFERENCES users(id),
  voided_by     BIGINT REFERENCES users(id),
  voided_at     TIMESTAMPTZ,
  void_reason   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX repair_payments_repair_idx ON repair_payments(repair_id);
CREATE INDEX repair_payments_created_idx ON repair_payments(created_at DESC);

CREATE TABLE repair_status_history (
  id          BIGSERIAL PRIMARY KEY,
  repair_id   BIGINT NOT NULL REFERENCES repairs(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  note        TEXT,
  user_id     BIGINT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX repair_status_history_idx ON repair_status_history(repair_id, created_at);

CREATE TABLE repair_photos (
  repair_id  BIGINT NOT NULL REFERENCES repairs(id) ON DELETE CASCADE,
  file_id    UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  caption    TEXT,
  PRIMARY KEY (repair_id, file_id)
);

-- ---------------------------------------------------------------------
-- Movimientos de inventario (bitácora inmutable)
-- ---------------------------------------------------------------------
CREATE TABLE stock_movements (
  id             BIGSERIAL PRIMARY KEY,
  product_id     BIGINT NOT NULL REFERENCES products(id),
  movement_type  TEXT NOT NULL CHECK (movement_type IN (
                   'initial','purchase','sale','sale_cancel','repair_part','repair_part_return',
                   'manual_in','manual_out','adjustment')),
  quantity       INTEGER NOT NULL CHECK (quantity <> 0),   -- positivo entra, negativo sale
  stock_before   INTEGER NOT NULL CHECK (stock_before >= 0),
  stock_after    INTEGER NOT NULL CHECK (stock_after >= 0),
  unit_cost      NUMERIC(12,2),
  reference_type TEXT CHECK (reference_type IN ('sale','purchase','repair','manual')),
  reference_id   BIGINT,
  reason         TEXT,
  user_id        BIGINT NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (stock_after = stock_before + quantity)
);
CREATE INDEX stock_movements_product_idx ON stock_movements(product_id, created_at DESC);
CREATE INDEX stock_movements_created_idx ON stock_movements(created_at DESC);

-- ---------------------------------------------------------------------
-- Auditoría
-- ---------------------------------------------------------------------
CREATE TABLE audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT REFERENCES users(id),
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  summary     TEXT NOT NULL,
  details     JSONB,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs(created_at DESC);
CREATE INDEX audit_logs_user_idx ON audit_logs(user_id, created_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs(entity, entity_id);

-- La bitácora de auditoría y movimientos no se puede modificar ni borrar.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Registro inmutable: %', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER stock_movements_immutable BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------
-- Datos base de roles y permisos
-- ---------------------------------------------------------------------
INSERT INTO roles(code, name, is_admin) VALUES
  ('admin', 'Administrador', TRUE),
  ('employee', 'Empleado', FALSE);

INSERT INTO permissions(code, module, description, admin_only) VALUES
  ('dashboard.view',          'dashboard',  'Ver el panel principal', FALSE),
  ('dashboard.financial',     'dashboard',  'Ver ingresos generales en el panel', TRUE),
  ('inventory.view',          'inventory',  'Consultar inventario', FALSE),
  ('inventory.view_cost',     'inventory',  'Ver precios de compra', FALSE),
  ('inventory.manage',        'inventory',  'Registrar y editar productos, categorías y marcas', FALSE),
  ('inventory.move',          'inventory',  'Registrar entradas y salidas manuales', FALSE),
  ('inventory.adjust',        'inventory',  'Realizar ajustes de inventario', TRUE),
  ('sales.create',            'sales',      'Registrar ventas de productos', FALSE),
  ('sales.discount',          'sales',      'Aplicar descuentos (con el límite configurado)', FALSE),
  ('sales.view_all',          'sales',      'Consultar ventas de todos los usuarios', FALSE),
  ('sales.cancel',            'sales',      'Cancelar ventas', TRUE),
  ('repairs.view',            'repairs',    'Consultar reparaciones', FALSE),
  ('repairs.create',          'repairs',    'Registrar reparaciones', FALSE),
  ('repairs.update',          'repairs',    'Actualizar diagnóstico, estado y conceptos', FALSE),
  ('repairs.charge',          'repairs',    'Registrar anticipos y cobros de reparaciones', FALSE),
  ('repairs.void_payment',    'repairs',    'Anular pagos de reparaciones', TRUE),
  ('customers.view',          'customers',  'Consultar clientes', FALSE),
  ('customers.manage',        'customers',  'Registrar y editar clientes', FALSE),
  ('suppliers.view',          'suppliers',  'Consultar proveedores', FALSE),
  ('suppliers.manage',        'suppliers',  'Registrar y editar proveedores', FALSE),
  ('purchases.manage',        'suppliers',  'Registrar compras y confirmar recepciones', FALSE),
  ('reports.inventory',       'reports',    'Reportes de existencias', FALSE),
  ('reports.financial',       'reports',    'Reportes financieros y de ventas', TRUE),
  ('users.manage',            'admin',      'Gestionar empleados y permisos', TRUE),
  ('settings.manage',         'admin',      'Configuración del negocio y servicios', TRUE),
  ('audit.view',              'admin',      'Consultar bitácora de actividad', TRUE);

-- Administrador: todos los permisos
INSERT INTO role_permissions(role_id, permission_code)
  SELECT r.id, p.code FROM roles r CROSS JOIN permissions p WHERE r.code = 'admin';

-- Empleado: permisos operativos por defecto
INSERT INTO role_permissions(role_id, permission_code)
  SELECT r.id, p.code FROM roles r JOIN permissions p ON p.code IN (
    'dashboard.view','inventory.view','sales.create','sales.discount',
    'repairs.view','repairs.create','repairs.update','repairs.charge',
    'customers.view','customers.manage','suppliers.view','reports.inventory'
  ) WHERE r.code = 'employee';
