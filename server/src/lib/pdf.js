'use strict';
const path = require('node:path');
const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const config = require('../config');

const ACCENT = '#E07A45';
const INK = '#3A2418';
const MUTED = '#8A7466';
const LOGO = [
  path.resolve(__dirname, '..', '..', '..', 'web', 'public', 'taller-logo.png'),
].find((p) => fs.existsSync(p));

const mxn = (v) => `$${Number(v || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => new Date(d).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short', timeZone: config.timezone });

function sendPdf(res, doc, filename) {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${filename.replace(/[^\w.-]/g, '_')}"`,
    'Cache-Control': 'private, no-store',
  });
  doc.pipe(res);
  doc.end();
}

/**
 * Comprobante tipo ticket (80 mm).
 * blocks: [{ label, value }] información general
 * lines: [{ name, detail, amount }]
 * totals: [{ label, value, bold }]
 */
function receipt(settings, { title, folio, date, blocks = [], lines = [], totals = [], notes = [] }) {
  const width = 226; // 80 mm
  const height = 330 + blocks.length * 14 + lines.length * 28 + totals.length * 15 + notes.length * 30;
  const doc = new PDFDocument({ size: [width, Math.max(height, 400)], margin: 14, info: { Title: `${title} ${folio}` } });
  const w = width - 28;
  if (LOGO) {
    doc.image(LOGO, (width - 70) / 2, 10, { width: 70 });
    doc.y = 84;
  }
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(settings.business_name, { align: 'center', width: w });
  doc.font('Helvetica').fontSize(7).fillColor(MUTED);
  for (const l of [settings.legal_name, settings.rfc && `RFC: ${settings.rfc}`, settings.address, settings.phone && `Tel. ${settings.phone}`].filter(Boolean)) {
    doc.text(l, { align: 'center', width: w });
  }
  doc.moveDown(0.6);
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(9).text(title.toUpperCase(), { align: 'center', width: w });
  doc.fillColor(INK).fontSize(8).text(`Folio ${folio}`, { align: 'center', width: w });
  doc.font('Helvetica').fontSize(7).fillColor(MUTED).text(fmtDate(date), { align: 'center', width: w });
  doc.moveDown(0.5);
  for (const b of blocks) {
    doc.font('Helvetica-Bold').fontSize(7).fillColor(INK).text(`${b.label}: `, { continued: true, width: w })
      .font('Helvetica').text(String(b.value ?? '—'));
  }
  const rule = () => {
    doc.moveDown(0.3);
    doc.strokeColor('#F2D5C4').lineWidth(0.6).moveTo(14, doc.y).lineTo(width - 14, doc.y).stroke();
    doc.moveDown(0.4);
  };
  rule();
  for (const l of lines) {
    const y = doc.y;
    doc.font('Helvetica').fontSize(7.5).fillColor(INK).text(l.name, 14, y, { width: w - 60 });
    const afterName = doc.y;
    doc.text(mxn(l.amount), width - 74, y, { width: 60, align: 'right' });
    doc.y = afterName;
    if (l.detail) doc.fontSize(6.5).fillColor(MUTED).text(l.detail, 14, doc.y, { width: w - 60 });
    doc.moveDown(0.25);
  }
  rule();
  for (const t of totals) {
    const y = doc.y;
    doc.font(t.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(t.bold ? 9 : 7.5).fillColor(INK)
      .text(t.label, 14, y, { width: w - 80 });
    doc.text(typeof t.value === 'string' ? t.value : mxn(t.value), width - 94, y, { width: 80, align: 'right' });
    doc.moveDown(0.15);
  }
  doc.moveDown(0.6);
  for (const n of notes.filter(Boolean)) {
    doc.font('Helvetica').fontSize(6.5).fillColor(MUTED).text(n, 14, doc.y, { align: 'center', width: w });
    doc.moveDown(0.4);
  }
  return doc;
}

/**
 * Reporte tabular en hoja carta horizontal.
 * columns: [{ key, label, type: 'text'|'money'|'int'|'date'|'percent', width? }]
 */
function tableReport(settings, { title, subtitle, columns, rows, summary = [] }) {
  const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: title } });
  const pageW = doc.page.width - 72;
  const totalWeight = columns.reduce((s, c) => s + (c.width || 1), 0);
  const widths = columns.map((c) => (pageW * (c.width || 1)) / totalWeight);

  const header = () => {
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(title, 36, 36);
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`${settings.business_name} · ${subtitle || ''}`);
    doc.moveDown(0.8);
  };
  const tableHead = () => {
    const y = doc.y;
    doc.rect(36, y - 3, pageW, 18).fill('#FFF1EA');
    let x = 36;
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(8);
    columns.forEach((c, i) => {
      doc.text(c.label, x + 4, y + 2, { width: widths[i] - 8, align: ['money', 'int', 'percent'].includes(c.type) ? 'right' : 'left', lineBreak: false, ellipsis: true });
      x += widths[i];
    });
    doc.y = y + 18;
  };
  const fmt = (c, v) => {
    if (v == null || v === '') return '—';
    if (c.type === 'money') return mxn(v);
    if (c.type === 'int') return Number(v).toLocaleString('es-MX');
    if (c.type === 'percent') return `${Number(v).toFixed(1)}%`;
    if (c.type === 'date') return fmtDate(v);
    return String(v);
  };

  header();
  if (summary.length) {
    doc.font('Helvetica').fontSize(9).fillColor(INK);
    doc.text(summary.map((s) => `${s.label}: ${s.type === 'money' ? mxn(s.value) : s.value}`).join('     '));
    doc.moveDown(0.8);
  }
  tableHead();
  doc.font('Helvetica').fontSize(8);
  rows.forEach((r, idx) => {
    if (doc.y > doc.page.height - 60) {
      doc.addPage();
      header();
      tableHead();
      doc.font('Helvetica').fontSize(8);
    }
    const y = doc.y;
    if (idx % 2 === 1) doc.rect(36, y - 2, pageW, 15).fill('#FFFAF7');
    let x = 36;
    doc.fillColor(INK);
    columns.forEach((c, i) => {
      doc.text(fmt(c, r[c.key]), x + 4, y + 1, { width: widths[i] - 8, align: ['money', 'int', 'percent'].includes(c.type) ? 'right' : 'left', lineBreak: false, ellipsis: true });
      x += widths[i];
    });
    doc.y = y + 15;
  });
  if (!rows.length) doc.fillColor(MUTED).text('Sin registros para el periodo seleccionado.', 36, doc.y + 6);

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text(`Generado ${fmtDate(new Date())} · Página ${i + 1} de ${range.count}`, 36, doc.page.height - 28, { width: pageW, align: 'right', lineBreak: false });
  }
  return doc;
}

module.exports = { receipt, tableReport, sendPdf, mxn, fmtDate };
