'use strict';
const express = require('express');
const { query } = require('../db');
const { ah } = require('../lib/errors');
const { requirePermission, can } = require('../middleware/auth');

const router = express.Router();

router.get('/dashboard', requirePermission('dashboard.view'), ah(async (req, res) => {
  const financial = can(req, 'dashboard.financial');
  const own = financial ? null : req.user.id; // el empleado ve solo sus operaciones
  const seeAudit = can(req, 'audit.view');

  const [sales, repairPay, inventory, repairs, pending, chart, top, activity, lowStock] = await Promise.all([
    query(
      `SELECT count(*) AS count, COALESCE(sum(total), 0) AS total FROM sales
        WHERE status = 'completed' AND created_at >= date_trunc('day', now()) AND ($1::bigint IS NULL OR user_id = $1)`,
      [own],
    ),
    query(
      `SELECT count(*) AS count, COALESCE(sum(amount), 0) AS total FROM repair_payments
        WHERE status = 'valid' AND created_at >= date_trunc('day', now()) AND ($1::bigint IS NULL OR user_id = $1)`,
      [own],
    ),
    query(
      `SELECT count(*) AS products,
              count(*) FILTER (WHERE stock > 0 AND stock <= min_stock) AS low_stock,
              count(*) FILTER (WHERE stock = 0) AS out_of_stock
         FROM products WHERE active`,
    ),
    query(
      `SELECT count(*) FILTER (WHERE status IN ('received','pending_diagnosis','diagnosing','awaiting_approval','repairing','awaiting_parts')) AS pending,
              count(*) FILTER (WHERE status IN ('finished','ready')) AS finished,
              count(*) FILTER (WHERE status = 'ready') AS ready
         FROM repairs`,
    ),
    query(
      `SELECT count(*) AS count, COALESCE(sum(total - paid), 0) AS amount FROM repairs
        WHERE status NOT IN ('cancelled','delivered') AND total > paid`,
    ),
    query(
      `WITH days AS (SELECT generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') AS d)
       SELECT to_char(d, 'YYYY-MM-DD') AS day,
              COALESCE((SELECT sum(total) FROM sales s WHERE s.status = 'completed' AND s.created_at >= d AND s.created_at < d + interval '1 day'
                         AND ($1::bigint IS NULL OR s.user_id = $1)), 0) AS sales_total,
              COALESCE((SELECT count(*) FROM sales s WHERE s.status = 'completed' AND s.created_at >= d AND s.created_at < d + interval '1 day'
                         AND ($1::bigint IS NULL OR s.user_id = $1)), 0) AS sales_count,
              COALESCE((SELECT sum(amount) FROM repair_payments rp WHERE rp.status = 'valid' AND rp.created_at >= d AND rp.created_at < d + interval '1 day'
                         AND ($1::bigint IS NULL OR rp.user_id = $1)), 0) AS repairs_total
         FROM days ORDER BY d`,
      [own],
    ),
    query(
      `SELECT si.product_id, si.product_name AS name, sum(si.quantity) AS units, sum(si.line_total) AS total
         FROM sale_items si JOIN sales s ON s.id = si.sale_id
        WHERE s.status = 'completed' AND s.created_at >= now() - interval '30 days'
        GROUP BY si.product_id, si.product_name ORDER BY units DESC, total DESC LIMIT 5`,
    ),
    query(
      `SELECT a.id, a.action, a.entity, a.entity_id, a.summary, a.created_at, u.first_name || ' ' || u.last_name AS user_name
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action NOT LIKE 'auth.%' AND ($1::bigint IS NULL OR a.user_id = $1)
        ORDER BY a.created_at DESC, a.id DESC LIMIT 8`,
      [seeAudit ? null : req.user.id],
    ),
    query(
      `SELECT id, sku, name, stock, min_stock FROM products
        WHERE active AND stock <= min_stock ORDER BY stock, name LIMIT 6`,
    ),
  ]);

  res.set('Cache-Control', 'private, no-store');
  res.json({
    scope: financial ? 'business' : 'own',
    today: {
      salesCount: sales.rows[0].count,
      salesTotal: sales.rows[0].total,
      repairPaymentsCount: repairPay.rows[0].count,
      repairPaymentsTotal: repairPay.rows[0].total,
      income: (Number(sales.rows[0].total) + Number(repairPay.rows[0].total)).toFixed(2),
    },
    inventory: inventory.rows[0],
    repairs: repairs.rows[0],
    pendingPayments: { count: pending.rows[0].count, amount: financial ? pending.rows[0].amount : null },
    chart: chart.rows.map((r) => ({
      day: r.day,
      sales: Number(r.sales_total),
      salesCount: Number(r.sales_count),
      repairs: Number(r.repairs_total),
    })),
    topProducts: top.rows,
    activity: activity.rows,
    lowStock: lowStock.rows,
  });
}));

module.exports = { router };
