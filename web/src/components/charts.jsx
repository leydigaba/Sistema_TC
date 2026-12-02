import { useState } from 'react';
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { money, int } from '../lib/format';

// Paleta validada (light, superficie blanca): ΔE CVD 25.8, piso normal 27.0.
export const SERIES_COLORS = ['#F08A55', '#8A4220'];
const AXIS = { fontSize: 12, fill: '#8A7466' };

const fmtValue = (v, kind) => (kind === 'money' ? money(v) : int(v));
const compactMoney = (v) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1 })}k` : `$${v}`);

function ChartTooltip({ active, payload, label, kind, labelFormat }) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s, p) => s + Number(p.value || 0), 0);
  return (
    <div className="chart-tooltip">
      <strong>{labelFormat ? labelFormat(label) : label}</strong>
      {payload.map((p) => (
        <div key={p.dataKey} className="row" style={{ gap: 6 }}>
          <i style={{ width: 9, height: 9, borderRadius: 2, background: p.color, display: 'inline-block' }} />
          <span>{p.name}:</span> <span className="strong">{fmtValue(p.value, kind)}</span>
        </div>
      ))}
      {payload.length > 1 && <div className="muted">Total: <span className="strong">{fmtValue(total, kind)}</span></div>}
    </div>
  );
}

export function Legend({ series }) {
  if (series.length < 2) return null;
  return (
    <div className="legend" aria-hidden>
      {series.map((s, i) => <span key={s.key}><i style={{ background: SERIES_COLORS[i] }} />{s.label}</span>)}
    </div>
  );
}

/** Tabla equivalente para accesibilidad (alternativa a la gráfica). */
function DataTable({ data, x, series, kind, labelFormat }) {
  return (
    <div className="table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
      <table className="table">
        <thead><tr><th>{x.label}</th>{series.map((s) => <th key={s.key} className="num">{s.label}</th>)}</tr></thead>
        <tbody>
          {data.map((d) => (
            <tr key={d[x.key]}>
              <td>{labelFormat ? labelFormat(d[x.key]) : d[x.key]}</td>
              {series.map((s) => <td key={s.key} className="num">{fmtValue(d[s.key], kind)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Barras verticales (apiladas si hay 2 series: el total del día sigue siendo legible).
 * Un solo eje Y.
 */
export function ColumnChart({ data, x, series, kind = 'money', labelFormat, tickFormat, height = 260 }) {
  const [asTable, setAsTable] = useState(false);
  const stacked = series.length > 1;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row between">
        <Legend series={series} />
        <button type="button" className="btn sm ghost" onClick={() => setAsTable((t) => !t)}>{asTable ? 'Ver gráfica' : 'Ver tabla'}</button>
      </div>
      {asTable ? <DataTable data={data} x={x} series={series} kind={kind} labelFormat={labelFormat} /> : (
        <div style={{ width: '100%', height }} role="img" aria-label={`Gráfica: ${series.map((s) => s.label).join(' y ')}`}>
          <ResponsiveContainer>
            <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barCategoryGap="28%">
              <CartesianGrid vertical={false} stroke="#F1E4DC" />
              <XAxis dataKey={x.key} tick={AXIS} tickLine={false} axisLine={{ stroke: '#E6D2C6' }} tickFormatter={tickFormat} interval="preserveStartEnd" minTickGap={12} />
              <YAxis tick={AXIS} tickLine={false} axisLine={false} width={kind === 'money' ? 56 : 36} tickFormatter={kind === 'money' ? compactMoney : int} allowDecimals={false} />
              <Tooltip content={<ChartTooltip kind={kind} labelFormat={labelFormat} />} cursor={{ fill: '#FFF0E8' }} />
              {series.map((s, i) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  stackId={stacked ? 'a' : undefined}
                  fill={SERIES_COLORS[i]}
                  stroke="#FFFFFF"
                  strokeWidth={stacked ? 2 : 0}
                  maxBarSize={28}
                  radius={!stacked || i === series.length - 1 ? [4, 4, 0, 0] : 0}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/** Barras horizontales para rankings (una serie). */
export function RankChart({ data, label, value, kind = 'int', seriesLabel, height }) {
  const h = height || Math.max(140, data.length * 34 + 20);
  return (
    <div style={{ width: '100%', height: h }} role="img" aria-label={`Ranking: ${seriesLabel}`}>
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }} barCategoryGap="30%">
          <CartesianGrid horizontal={false} stroke="#F1E4DC" />
          <XAxis type="number" tick={AXIS} tickLine={false} axisLine={false} tickFormatter={kind === 'money' ? compactMoney : int} allowDecimals={false} />
          <YAxis type="category" dataKey={label} tick={AXIS} tickLine={false} axisLine={false} width={150}
            tickFormatter={(v) => (String(v).length > 22 ? `${String(v).slice(0, 21)}…` : v)}
          />
          <Tooltip content={<ChartTooltip kind={kind} />} cursor={{ fill: '#FFF0E8' }} />
          <Bar dataKey={value} name={seriesLabel} fill={SERIES_COLORS[0]} maxBarSize={18} radius={[0, 4, 4, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
