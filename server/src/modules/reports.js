'use strict';
const express = require('express');
const ExcelJS = require('exceljs');
const config = require('../config');
const { query } = require('../db');
const { ah, notFound, forbidden, badRequest } = require('../lib/errors');
const { validate, z, dateStr } = require('../lib/validate');
const { tableReport, sendPdf } = require('../lib/pdf');
const { audit } = require('../lib/audit');
const { can } = require('../middleware/auth');
const { STATUS_LABEL } = require('./repairs');

const router = express.Router();

const MOVEMENT_LABEL = {
  initial: 'Existencia inicial', purchase: 'Compra', sale: 'Venta', sale_cancel: 'Cancelación de venta',
  repair_part: 'Refacción en reparación', repair_part_return: 'Devolución de refacción',
  manual_in: 'Entrada manual', manual_out: 'Salida manual', adjustment: 'Ajuste',
};

/**
 * Definición de reportes. Cada uno indica el permiso requerido, columnas,
 * consulta SQL parametrizada ($1 = desde, $2 = hasta exclusivo) y un resumen.
 */
const REPORTS = {
  sales: {
    title: 'Ventas e ingresos', permission: 'reports.financial', dated: true,
    chart: { x: 'day', series: [{ key: 'sales_total', label: 'Ventas' }, { key: 'repair_income', label: 'Reparaciones' }] },
    columns: [
      { key: 'day', label: 'Día', type: 'text' },
      { key: 'sales_count', label: 'Ventas', type: 'int' },
      { key: 'sales_total', label: 'Ingresos por ventas', type: 'money' },
      { key: 'discounts', label: 'Descuentos', type: 'money' },
      { key: 'repair_income', label: 'Ingresos por reparaciones', type: 'money' },
      { key: 'income', label: 'Ingreso total', type: 'money' },
      { key: 'gross_profit', label: 'Utilidad bruta ventas', type: 'money' },
    ],
    sql: `WITH days AS (SELECT generate_series($1::date, $2::date - 1, interval '1 day')::date AS d)
          SELECT to_char(d, 'YYYY-MM-DD') AS day,
            (SELECT count(*) FROM sales WHERE status='completed' AND created_at::date = d) AS sales_count,
            (SELECT COALESCE(sum(total),0) FROM sales WHERE status='completed' AND created_at::date = d) AS sales_total,
            (SELECT COALESCE(sum(discount),0) FROM sales WHERE status='completed' AND created_at::date = d) AS discounts,
            (SELECT COALESCE(sum(amount),0) FROM repair_payments WHERE status='valid' AND created_at::date = d) AS repair_income,
            (SELECT COALESCE(sum(total),0) FROM sales WHERE status='completed' AND created_at::date = d)
              + (SELECT COALESCE(sum(amount),0) FROM repair_payments WHERE status='valid' AND created_at::date = d) AS income,
            (SELECT COALESCE(sum(si.line_total - si.unit_cost * si.quantity),0) FROM sale_items si JOIN sales s ON s.id = si.sale_id
              WHERE s.status='completed' AND s.created_at::date = d) AS gross_profit
          FROM days ORDER BY d`,
    summary: (rows) => [
      { label: 'Ventas', value: rows.reduce((a, r) => a + Number(r.sales_count), 0) },
      { label: 'Ingresos por ventas', value: sum(rows, 'sales_total'), type: 'money' },
      { label: 'Ingresos por reparaciones', value: sum(rows, 'repair_income'), type: 'money' },
      { label: 'Ingreso total', value: sum(rows, 'income'), type: 'money' },
    ],
  },
  top_products: {
    title: 'Productos más vendidos', permission: 'reports.financial', dated: true,
    chart: { x: 'name', series: [{ key: 'units', label: 'Unidades' }], horizontal: true, limit: 10 },
    columns: [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'name', label: 'Producto', type: 'text', width: 2.5 },
      { key: 'units', label: 'Unidades', type: 'int' },
      { key: 'total', label: 'Importe', type: 'money' },
      { key: 'profit', label: 'Utilidad', type: 'money' },
    ],
    sql: `SELECT si.sku, si.product_name AS name, sum(si.quantity) AS units, sum(si.line_total) AS total,
                 sum(si.line_total - si.unit_cost * si.quantity) AS profit
            FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.status = 'completed' AND s.created_at >= $1::date AND s.created_at < $2::date
           GROUP BY si.sku, si.product_name ORDER BY units DESC, total DESC LIMIT 100`,
  },
  stock: {
    title: 'Existencias', permission: 'reports.inventory', dated: false,
    columns: [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'name', label: 'Producto', type: 'text', width: 2.5 },
      { key: 'category', label: 'Categoría', type: 'text' },
      { key: 'stock', label: 'Existencia', type: 'int' },
      { key: 'min_stock', label: 'Mínimo', type: 'int' },
      { key: 'sale_price', label: 'Precio venta', type: 'money' },
      { key: 'stock_value', label: 'Valor (costo)', type: 'money', financial: true },
      { key: 'status', label: 'Estado', type: 'text' },
    ],
    sql: `SELECT p.sku, p.name, c.name AS category, p.stock, p.min_stock, p.sale_price, p.stock * p.cost_price AS stock_value,
                 CASE WHEN p.stock = 0 THEN 'Agotado' WHEN p.stock <= p.min_stock THEN 'Stock bajo' ELSE 'Correcto' END AS status
            FROM products p LEFT JOIN categories c ON c.id = p.category_id
           WHERE p.active ORDER BY p.name`,
    summary: (rows, req) => [
      { label: 'Productos', value: rows.length },
      { label: 'Unidades', value: rows.reduce((a, r) => a + Number(r.stock), 0) },
      ...(can(req, 'inventory.view_cost') ? [{ label: 'Valor del inventario', value: sum(rows, 'stock_value'), type: 'money' }] : []),
    ],
  },
  out_of_stock: {
    title: 'Productos agotados y con stock bajo', permission: 'reports.inventory', dated: false,
    columns: [
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'name', label: 'Producto', type: 'text', width: 2.5 },
      { key: 'supplier', label: 'Proveedor', type: 'text', width: 1.5 },
      { key: 'stock', label: 'Existencia', type: 'int' },
      { key: 'min_stock', label: 'Mínimo', type: 'int' },
      { key: 'status', label: 'Estado', type: 'text' },
    ],
    sql: `SELECT p.sku, p.name, s.business_name AS supplier, p.stock, p.min_stock,
                 CASE WHEN p.stock = 0 THEN 'Agotado' ELSE 'Stock bajo' END AS status
            FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id
           WHERE p.active AND p.stock <= p.min_stock ORDER BY p.stock, p.name`,
  },
  movements: {
    title: 'Movimientos de inventario', permission: 'reports.inventory', dated: true,
    columns: [
      { key: 'created_at', label: 'Fecha', type: 'date' },
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'name', label: 'Producto', type: 'text', width: 2 },
      { key: 'type', label: 'Tipo', type: 'text', width: 1.4 },
      { key: 'quantity', label: 'Cantidad', type: 'int' },
      { key: 'stock_after', label: 'Existencia final', type: 'int' },
      { key: 'reason', label: 'Referencia', type: 'text', width: 1.5 },
      { key: 'user_name', label: 'Usuario', type: 'text' },
    ],
    sql: `SELECT m.created_at, p.sku, p.name, m.movement_type AS type, m.quantity, m.stock_after, m.reason,
                 u.first_name || ' ' || u.last_name AS user_name
            FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN users u ON u.id = m.user_id
           WHERE m.created_at >= $1::date AND m.created_at < $2::date ORDER BY m.created_at DESC LIMIT 5000`,
    map: (r) => ({ ...r, type: MOVEMENT_LABEL[r.type] || r.type }),
  },
  repairs: {
    title: 'Reparaciones pendientes y terminadas', permission: 'reports.inventory', dated: true,
    chart: { x: 'status', series: [{ key: 'count', label: 'Reparaciones' }], aggregate: true },
    columns: [
      { key: 'folio', label: 'Folio', type: 'text' },
      { key: 'created_at', label: 'Recepción', type: 'date' },
      { key: 'customer', label: 'Cliente', type: 'text', width: 1.6 },
      { key: 'equipment', label: 'Equipo', type: 'text', width: 1.6 },
      { key: 'status', label: 'Estado', type: 'text', width: 1.3 },
      { key: 'technician', label: 'Técnico', type: 'text' },
      { key: 'total', label: 'Total', type: 'money', financial: true },
      { key: 'balance', label: 'Saldo', type: 'money', financial: true },
    ],
    sql: `SELECT r.folio, r.created_at, c.first_name || ' ' || c.last_name AS customer,
                 concat_ws(' ', e.brand, e.model) AS equipment, r.status, t.first_name || ' ' || t.last_name AS technician,
                 r.total, GREATEST(r.total - r.paid, 0) AS balance
            FROM repairs r JOIN customers c ON c.id = r.customer_id JOIN equipment e ON e.id = r.equipment_id
            LEFT JOIN users t ON t.id = r.technician_id
           WHERE r.created_at >= $1::date AND r.created_at < $2::date AND r.status <> 'cancelled'
           ORDER BY r.created_at DESC`,
    map: (r) => ({ ...r, status: STATUS_LABEL[r.status] }),
    summary: (rows) => {
      const finished = rows.filter((r) => ['Terminada', 'Lista para entregar', 'Entregada'].includes(r.status)).length;
      return [{ label: 'Total', value: rows.length }, { label: 'Terminadas/entregadas', value: finished }, { label: 'Pendientes', value: rows.length - finished }];
    },
  },
  repair_income: {
    title: 'Ingresos por reparaciones', permission: 'reports.financial', dated: true,
    columns: [
      { key: 'created_at', label: 'Fecha', type: 'date' },
      { key: 'folio', label: 'Folio pago', type: 'text' },
      { key: 'repair_folio', label: 'Reparación', type: 'text' },
      { key: 'customer', label: 'Cliente', type: 'text', width: 1.6 },
      { key: 'kind', label: 'Tipo', type: 'text' },
      { key: 'method', label: 'Método', type: 'text' },
      { key: 'amount', label: 'Monto', type: 'money' },
      { key: 'user_name', label: 'Cobró', type: 'text' },
    ],
    sql: `SELECT rp.created_at, rp.folio, r.folio AS repair_folio, c.first_name || ' ' || c.last_name AS customer,
                 CASE rp.kind WHEN 'advance' THEN 'Anticipo' ELSE 'Pago' END AS kind,
                 CASE rp.method WHEN 'cash' THEN 'Efectivo' WHEN 'card' THEN 'Tarjeta' ELSE 'Transferencia' END AS method,
                 rp.amount, u.first_name || ' ' || u.last_name AS user_name
            FROM repair_payments rp JOIN repairs r ON r.id = rp.repair_id JOIN customers c ON c.id = r.customer_id
            JOIN users u ON u.id = rp.user_id
           WHERE rp.status = 'valid' AND rp.created_at >= $1::date AND rp.created_at < $2::date ORDER BY rp.created_at DESC`,
    summary: (rows) => [{ label: 'Pagos', value: rows.length }, { label: 'Total cobrado', value: sum(rows, 'amount'), type: 'money' }],
  },
  services: {
    title: 'Servicios más solicitados', permission: 'reports.inventory', dated: true,
    chart: { x: 'service', series: [{ key: 'times', label: 'Veces' }], horizontal: true, limit: 10 },
    columns: [
      { key: 'service', label: 'Servicio', type: 'text', width: 2.5 },
      { key: 'times', label: 'Veces', type: 'int' },
      { key: 'repairs', label: 'Reparaciones', type: 'int' },
      { key: 'total', label: 'Importe', type: 'money', financial: true },
    ],
    sql: `SELECT COALESCE(s.name, ri.description) AS service, sum(ri.quantity) AS times, count(DISTINCT ri.repair_id) AS repairs,
                 sum(ri.line_total) AS total
            FROM repair_items ri JOIN repairs r ON r.id = ri.repair_id LEFT JOIN services s ON s.id = ri.service_id
           WHERE ri.item_type = 'labor' AND r.status <> 'cancelled' AND ri.created_at >= $1::date AND ri.created_at < $2::date
           GROUP BY COALESCE(s.name, ri.description) ORDER BY times DESC LIMIT 100`,
  },
  sales_by_employee: {
    title: 'Ventas por empleado', permission: 'reports.financial', dated: true,
    chart: { x: 'employee', series: [{ key: 'sales_total', label: 'Ventas' }, { key: 'repair_income', label: 'Cobros de reparación' }] },
    columns: [
      { key: 'employee', label: 'Empleado', type: 'text', width: 2 },
      { key: 'sales_count', label: 'Ventas', type: 'int' },
      { key: 'sales_total', label: 'Importe ventas', type: 'money' },
      { key: 'avg_ticket', label: 'Ticket promedio', type: 'money' },
      { key: 'repair_payments', label: 'Cobros reparación', type: 'int' },
      { key: 'repair_income', label: 'Importe cobros', type: 'money' },
    ],
    sql: `SELECT u.first_name || ' ' || u.last_name AS employee,
                 (SELECT count(*) FROM sales s WHERE s.user_id = u.id AND s.status='completed' AND s.created_at >= $1::date AND s.created_at < $2::date) AS sales_count,
                 (SELECT COALESCE(sum(total),0) FROM sales s WHERE s.user_id = u.id AND s.status='completed' AND s.created_at >= $1::date AND s.created_at < $2::date) AS sales_total,
                 (SELECT COALESCE(avg(total),0)::numeric(12,2) FROM sales s WHERE s.user_id = u.id AND s.status='completed' AND s.created_at >= $1::date AND s.created_at < $2::date) AS avg_ticket,
                 (SELECT count(*) FROM repair_payments rp WHERE rp.user_id = u.id AND rp.status='valid' AND rp.created_at >= $1::date AND rp.created_at < $2::date) AS repair_payments,
                 (SELECT COALESCE(sum(amount),0) FROM repair_payments rp WHERE rp.user_id = u.id AND rp.status='valid' AND rp.created_at >= $1::date AND rp.created_at < $2::date) AS repair_income
            FROM users u ORDER BY sales_total DESC, employee`,
  },
  purchases_by_supplier: {
    title: 'Compras por proveedor', permission: 'reports.financial', dated: true,
    chart: { x: 'supplier', series: [{ key: 'total', label: 'Comprado' }], horizontal: true, limit: 10 },
    columns: [
      { key: 'supplier', label: 'Proveedor', type: 'text', width: 2.5 },
      { key: 'purchases', label: 'Compras recibidas', type: 'int' },
      { key: 'units', label: 'Unidades', type: 'int' },
      { key: 'total', label: 'Importe', type: 'money' },
      { key: 'last_purchase', label: 'Última compra', type: 'date' },
    ],
    sql: `SELECT s.business_name AS supplier, count(DISTINCT pu.id) AS purchases,
                 COALESCE(sum(pi.quantity),0) AS units, COALESCE(sum(pi.line_total),0) AS total, max(pu.received_at) AS last_purchase
            FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id JOIN purchase_items pi ON pi.purchase_id = pu.id
           WHERE pu.status = 'received' AND pu.received_at >= $1::date AND pu.received_at < $2::date
           GROUP BY s.business_name ORDER BY total DESC`,
  },
  frequent_customers: {
    title: 'Clientes frecuentes', permission: 'reports.financial', dated: true,
    columns: [
      { key: 'customer', label: 'Cliente', type: 'text', width: 2 },
      { key: 'phone', label: 'Teléfono', type: 'text' },
      { key: 'purchases', label: 'Compras', type: 'int' },
      { key: 'purchases_total', label: 'Importe compras', type: 'money' },
      { key: 'repairs', label: 'Reparaciones', type: 'int' },
      { key: 'repair_payments', label: 'Pagado en reparaciones', type: 'money' },
      { key: 'total', label: 'Total', type: 'money' },
    ],
    sql: `SELECT * FROM (
            SELECT c.first_name || ' ' || c.last_name AS customer, c.phone,
              (SELECT count(*) FROM sales s WHERE s.customer_id = c.id AND s.status='completed' AND s.created_at >= $1::date AND s.created_at < $2::date) AS purchases,
              (SELECT COALESCE(sum(total),0) FROM sales s WHERE s.customer_id = c.id AND s.status='completed' AND s.created_at >= $1::date AND s.created_at < $2::date) AS purchases_total,
              (SELECT count(*) FROM repairs r WHERE r.customer_id = c.id AND r.status <> 'cancelled' AND r.created_at >= $1::date AND r.created_at < $2::date) AS repairs,
              (SELECT COALESCE(sum(rp.amount),0) FROM repair_payments rp JOIN repairs r ON r.id = rp.repair_id
                WHERE r.customer_id = c.id AND rp.status='valid' AND rp.created_at >= $1::date AND rp.created_at < $2::date) AS repair_payments
            FROM customers c) x
          WHERE purchases + repairs > 0
          ORDER BY (purchases + repairs) DESC, (purchases_total + repair_payments) DESC LIMIT 100`,
    map: (r) => ({ ...r, total: (Number(r.purchases_total) + Number(r.repair_payments)).toFixed(2) }),
  },
};

function sum(rows, key) {
  return rows.reduce((a, r) => a + Number(r[key] || 0), 0).toFixed(2);
}

/** Fecha AAAA-MM-DD en la zona horaria del negocio. */
function todayStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(d);
}

router.get('/', (req, res) => {
  const list = Object.entries(REPORTS)
    .filter(([, r]) => can(req, r.permission))
    .map(([key, r]) => ({ key, title: r.title, dated: r.dated, financial: r.permission === 'reports.financial' }));
  res.json(list);
});

router.get('/:key', validate({
  params: z.object({ key: z.string().max(40) }),
  query: z.object({
    from: dateStr.optional(),
    to: dateStr.optional(),
    format: z.enum(['json', 'xlsx', 'pdf']).default('json'),
  }),
}), ah(async (req, res) => {
  const def = REPORTS[req.params.key];
  if (!def) throw notFound('Reporte no encontrado.');
  if (!can(req, def.permission)) throw forbidden('No tienes permiso para consultar este reporte.');
  const from = req.query.from || todayStr(-29);
  const to = req.query.to || todayStr(0);
  if (from > to) throw badRequest('La fecha inicial debe ser anterior a la final.');
  const days = (new Date(to) - new Date(from)) / 86400000;
  if (days > 731) throw badRequest('El periodo máximo es de 2 años.');

  // El rango "hasta" es inclusivo para el usuario; la consulta usa límite exclusivo.
  const toExclusive = new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
  const { rows: raw } = await query(def.sql, def.dated ? [from, toExclusive] : []);
  const rows = def.map ? raw.map(def.map) : raw;
  const columns = def.columns.filter((c) => !c.financial || can(req, 'inventory.view_cost') || can(req, 'reports.financial'));
  const summary = def.summary ? def.summary(rows, req) : [];
  const subtitle = def.dated ? `Del ${from} al ${to}` : `Al ${todayStr(0)}`;

  if (req.query.format === 'json') {
    res.set('Cache-Control', 'private, no-store');
    return res.json({ key: req.params.key, title: def.title, subtitle, columns, rows, summary, chart: def.chart || null, from, to });
  }

  await audit(null, req, { action: 'report.export', entity: 'report', entityId: req.params.key, summary: `Exportó ${def.title} (${req.query.format.toUpperCase()})` });
  const settings = (await query('SELECT business_name FROM settings WHERE id = 1')).rows[0];
  const fileBase = `${req.params.key}_${from}_${to}`;

  if (req.query.format === 'pdf') {
    return sendPdf(res, tableReport(settings, { title: def.title, subtitle, columns, rows, summary }), `${fileBase}.pdf`);
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = settings.business_name;
  wb.created = new Date();
  const ws = wb.addWorksheet(def.title.slice(0, 31));
  ws.addRow([def.title]).font = { bold: true, size: 14 };
  ws.addRow([`${settings.business_name} · ${subtitle}`]);
  for (const s of summary) ws.addRow([s.label, s.type === 'money' ? Number(s.value) : s.value]);
  ws.addRow([]);
  const head = ws.addRow(columns.map((c) => c.label));
  head.font = { bold: true };
  head.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE3D4' } }; });
  for (const r of rows) {
    ws.addRow(columns.map((c) => {
      const v = r[c.key];
      if (v == null) return null;
      if (c.type === 'money' || c.type === 'int') return Number(v);
      if (c.type === 'date') return new Date(v);
      // Evita inyección de fórmulas en Excel (CSV/Formula injection)
      const s = String(v);
      return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    }));
  }
  columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(48, Math.max(12, c.label.length + 4, (c.width || 1) * 16));
    if (c.type === 'money') col.numFmt = '"$"#,##0.00';
    if (c.type === 'date') col.numFmt = 'dd/mm/yyyy hh:mm';
  });
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${fileBase}.xlsx"`,
    'Cache-Control': 'private, no-store',
  });
  await wb.xlsx.write(res);
  return res.end();
}));

module.exports = { router, REPORTS };
