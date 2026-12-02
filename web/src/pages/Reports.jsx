import { useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { qs, download, openPdf } from '../lib/api';
import { useApi } from '../lib/hooks';
import { money, int, dateTime, isoDay } from '../lib/format';
import {
  Badge, Button, Card, Empty, ErrorState, Field, Input, PageHeader, Segmented, Spinner, Stat, useToast,
} from '../components/ui';
import { ColumnChart, RankChart } from '../components/charts';

const PRESETS = [
  { value: '7', label: '7 días' },
  { value: '30', label: '30 días' },
  { value: '90', label: '90 días' },
  { value: 'month', label: 'Este mes' },
];

function rangeFor(preset) {
  if (preset === 'month') {
    const d = new Date();
    return { from: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`, to: isoDay(0) };
  }
  return { from: isoDay(-(Number(preset) - 1)), to: isoDay(0) };
}

function cell(c, v) {
  if (v == null || v === '') return <span className="muted">—</span>;
  if (c.type === 'money') return money(v);
  if (c.type === 'int') return int(v);
  if (c.type === 'date') return dateTime(v);
  return String(v);
}

function ReportChart({ report }) {
  const { chart, rows } = report;
  if (!chart || !rows.length) return null;
  if (chart.aggregate) {
    const counts = {};
    rows.forEach((r) => { counts[r[chart.x]] = (counts[r[chart.x]] || 0) + 1; });
    const data = Object.entries(counts).map(([k, v]) => ({ label: k, count: v })).sort((a, b) => b.count - a.count);
    return <RankChart data={data} label="label" value="count" seriesLabel="Reparaciones" />;
  }
  if (chart.horizontal) {
    const data = rows.slice(0, chart.limit || 10).map((r) => ({ ...r, [chart.series[0].key]: Number(r[chart.series[0].key]) }));
    const moneyKind = report.columns.find((c) => c.key === chart.series[0].key)?.type === 'money';
    return <RankChart data={data} label={chart.x} value={chart.series[0].key} seriesLabel={chart.series[0].label} kind={moneyKind ? 'money' : 'int'} />;
  }
  const data = rows.map((r) => Object.fromEntries([[chart.x, r[chart.x]], ...chart.series.map((s) => [s.key, Number(r[s.key])])]));
  const isDay = chart.x === 'day';
  return (
    <ColumnChart
      data={data}
      x={{ key: chart.x, label: report.columns.find((c) => c.key === chart.x)?.label || '' }}
      series={chart.series}
      tickFormat={isDay ? (d) => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' }) : undefined}
      labelFormat={isDay ? (d) => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { dateStyle: 'full' }) : undefined}
    />
  );
}

export default function Reports() {
  const list = useApi('/reports');
  const toast = useToast();
  const [key, setKey] = useState(null);
  const [preset, setPreset] = useState('30');
  const [range, setRange] = useState(rangeFor('30'));
  const current = key || list.data?.[0]?.key;
  const meta = list.data?.find((r) => r.key === current);
  const report = useApi(current ? `/reports/${current}${qs(range)}` : null);
  const [exporting, setExporting] = useState(null);

  const exportAs = async (format) => {
    setExporting(format);
    try {
      const path = `/reports/${current}${qs({ ...range, format })}`;
      if (format === 'pdf') await openPdf(path);
      else await download(path, `${current}_${range.from}_${range.to}.xlsx`);
    } catch (err) { toast(err.message, 'error'); } finally { setExporting(null); }
  };

  return (
    <>
      <PageHeader title="Reportes" subtitle="Información real de la base de datos, con exportación a Excel y PDF."
        actions={current && (
          <>
            <Button icon={FileSpreadsheet} loading={exporting === 'xlsx'} onClick={() => exportAs('xlsx')}>Excel</Button>
            <Button icon={FileText} loading={exporting === 'pdf'} onClick={() => exportAs('pdf')}>PDF</Button>
          </>
        )}
      />
      {list.loading && !list.data && <Spinner />}
      <ErrorState error={list.error} />
      {list.data && (
        <div className="stack">
          <div className="filters" style={{ marginBottom: 0 }}>
            <Field label="Reporte" className="grow">
              <select className="select" value={current} onChange={(e) => setKey(e.target.value)}>
                {list.data.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
              </select>
            </Field>
            {meta?.dated && (
              <>
                <Field label="Periodo"><Segmented label="Periodo" value={preset} onChange={(p) => { setPreset(p); setRange(rangeFor(p)); }} options={PRESETS} /></Field>
                <Field label="Desde"><Input type="date" value={range.from} max={range.to} onChange={(e) => { setPreset(''); setRange({ ...range, from: e.target.value }); }} /></Field>
                <Field label="Hasta"><Input type="date" value={range.to} min={range.from} onChange={(e) => { setPreset(''); setRange({ ...range, to: e.target.value }); }} /></Field>
              </>
            )}
          </div>
          {report.loading && !report.data && <Spinner />}
          <ErrorState error={report.error} onRetry={report.reload} />
          {report.data && (
            <>
              {report.data.summary.length > 0 && (
                <div className="grid cols-4">
                  {report.data.summary.map((s) => <Stat key={s.label} label={s.label} value={s.type === 'money' ? money(s.value) : int(s.value)} />)}
                </div>
              )}
              {report.data.chart && report.data.rows.length > 0 && (
                <Card title={report.data.title} subtitle={report.data.subtitle}><ReportChart report={report.data} /></Card>
              )}
              <Card title={report.data.chart ? 'Detalle' : report.data.title} subtitle={report.data.chart ? `${report.data.rows.length} registro(s)` : report.data.subtitle} flush
                actions={meta?.financial && <Badge tone="accent">Financiero</Badge>}
              >
                {report.data.rows.length === 0 ? <Empty title="Sin información para el periodo" /> : (
                  <div className="table-wrap" style={{ maxHeight: 560, overflowY: 'auto' }}>
                    <table className="table">
                      <thead><tr>{report.data.columns.map((c) => <th key={c.key} className={['money', 'int'].includes(c.type) ? 'num' : ''}>{c.label}</th>)}</tr></thead>
                      <tbody>
                        {report.data.rows.map((r, i) => (
                          // eslint-disable-next-line react/no-array-index-key
                          <tr key={i}>{report.data.columns.map((c) => <td key={c.key} className={['money', 'int'].includes(c.type) ? 'num' : ''}>{cell(c, r[c.key])}</td>)}</tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      )}
    </>
  );
}
