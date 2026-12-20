// Experiments' charts: small SVG drawings of an experiment's numbers. They take
// their colours from the host theme's CSS variables, so they follow light and dark.
import { SERIES_COLORS, VERDICT_COLOR, change, fmtValue, h, useWidth } from './shared.mjs'

const AXIS = 'var(--border)'
const LABEL = 'var(--muted)'

function niceMax(value) {
  if (!(value > 0)) return 1
  const step = 10 ** Math.floor(Math.log10(value))
  return Math.ceil(value / step) * step
}

function Legend({ series }) {
  return h('div', { className: 'flex flex-wrap gap-3 text-[11px] text-muted' },
    series.map((s, i) => h('span', { key: i, className: 'inline-flex items-center gap-1.5' },
      h('span', { style: { width: 10, height: 3, borderRadius: 2, background: SERIES_COLORS[i % SERIES_COLORS.length] } }),
      s.name || `series ${i + 1}`)))
}

/** A line or grouped-bar chart of up to four series over shared labels. */
export function Chart({ chart, height = 180 }) {
  // Drawn at the width it is shown at, so its labels stay legible on a phone
  // instead of shrinking with a fixed viewBox.
  const [ref, measured] = useWidth()
  const width = Math.max(240, Math.round(measured) || 520)
  const pad = { l: 44, r: 22, t: 10, b: 22 }
  const values = chart.series.flatMap((s) => s.values).filter((v) => typeof v === 'number')
  const lo = Math.min(0, ...values)
  const hi = niceMax(Math.max(...values))
  const n = Math.max(...chart.series.map((s) => s.values.length))
  const plotW = width - pad.l - pad.r
  const plotH = height - pad.t - pad.b
  const y = (v) => pad.t + plotH - ((v - lo) / (hi - lo || 1)) * plotH
  const ticks = [lo, (lo + hi) / 2, hi]
  const labelEvery = Math.max(1, Math.ceil(n / 8))
  const slot = plotW / Math.max(n, 1)
  const x = (i) => (chart.kind === 'bar' ? pad.l + slot * i + slot / 2 : pad.l + (n <= 1 ? plotW / 2 : (plotW * i) / (n - 1)))

  const marks = chart.kind === 'bar'
    ? chart.series.flatMap((s, si) => s.values.map((v, i) => {
      if (typeof v !== 'number') return null
      const bw = Math.max(2, (slot * 0.7) / chart.series.length)
      const bx = pad.l + slot * i + slot * 0.15 + bw * si
      return h('rect', {
        key: `${si}-${i}`, x: bx, y: y(Math.max(v, 0)), width: bw - 1, height: Math.abs(y(v) - y(0)), rx: 2,
        fill: SERIES_COLORS[si % SERIES_COLORS.length],
      }, h('title', null, `${s.name}: ${fmtValue(v, chart.unit)}`))
    }))
    : chart.series.flatMap((s, si) => {
      const color = SERIES_COLORS[si % SERIES_COLORS.length]
      const pts = s.values.map((v, i) => (typeof v === 'number' ? [x(i), y(v), v] : null)).filter(Boolean)
      const d = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ')
      return [
        h('path', { key: `l${si}`, d, fill: 'none', stroke: color, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' }),
        ...pts.map(([px, py, v], i) => h('circle', { key: `p${si}-${i}`, cx: px, cy: py, r: 2.5, fill: color },
          h('title', null, `${s.name}: ${fmtValue(v, chart.unit)}`))),
      ]
    })

  return h('figure', { ref, className: 'flex flex-col gap-1.5 m-0 min-w-0' },
    chart.title || chart.unit
      ? h('figcaption', { className: 'text-xs font-medium' }, chart.title,
        chart.unit ? h('span', { className: 'text-muted font-normal' }, `${chart.title ? ' · ' : ''}${chart.unit}`) : null)
      : null,
    h('svg', { viewBox: `0 0 ${width} ${height}`, className: 'w-full', role: 'img', 'aria-label': chart.title || 'Chart' },
      ticks.map((t, i) => h('g', { key: i },
        h('line', { x1: pad.l, x2: width - pad.r, y1: y(t), y2: y(t), stroke: AXIS, strokeDasharray: i ? '3 4' : '' }),
        h('text', { x: pad.l - 6, y: y(t) + 3, textAnchor: 'end', fontSize: 10, fill: LABEL }, fmtValue(t, '')))),
      chart.labels.map((label, i) => (i % labelEvery === 0 && label
        ? h('text', { key: i, x: x(i), y: height - 6, textAnchor: chart.kind !== 'bar' && i === n - 1 ? 'end' : 'middle', fontSize: 10, fill: LABEL }, label)
        : null)),
      marks),
    h(Legend, { series: chart.series }))
}

/** One metric: the baseline and the variant as two bars, and the change between them. */
export function MetricCompare({ metric }) {
  const moved = change(metric)
  const top = Math.max(Math.abs(metric.baseline || 0), Math.abs(metric.variant || 0)) || 1
  const bar = (value, color) => h('div', { className: 'h-2 rounded-full bg-bg-hover overflow-hidden' },
    h('div', { style: { width: `${Math.max(2, (Math.abs(value || 0) / top) * 100)}%`, height: '100%', background: color, borderRadius: 999 } }))
  const tone = !moved || moved.same ? 'text-muted' : moved.improved ? 'text-ok' : 'text-danger'
  const arrow = !moved || moved.same ? '→' : (metric.variant > metric.baseline ? '▲' : '▼')
  return h('div', { className: 'rounded-lg border border-border p-3 flex flex-col gap-2 min-w-0' },
    h('div', { className: 'flex items-start gap-2 min-w-0' },
      h('span', { className: 'text-xs text-muted line-clamp-2 flex-1 min-w-0', title: metric.name }, metric.name),
      moved && moved.pct !== null
        ? h('span', { className: `text-xs font-semibold tabular-nums ${tone}` }, `${arrow} ${Math.abs(moved.pct).toFixed(moved.pct > -10 && moved.pct < 10 ? 1 : 0)}%`)
        : null),
    h('div', { className: 'text-xl font-semibold tabular-nums leading-tight' }, fmtValue(metric.variant ?? metric.baseline, metric.unit)),
    h('div', { className: 'flex flex-col gap-1' },
      h('div', { className: 'flex items-center gap-2 text-[10px] text-muted' },
        h('span', { style: { width: 44 } }, 'baseline'),
        h('div', { className: 'flex-1' }, bar(metric.baseline, SERIES_COLORS[0])),
        h('span', { className: 'tabular-nums', style: { width: 64, textAlign: 'right' } }, fmtValue(metric.baseline, metric.unit))),
      h('div', { className: 'flex items-center gap-2 text-[10px] text-muted' },
        h('span', { style: { width: 44 } }, 'variant'),
        h('div', { className: 'flex-1' }, bar(metric.variant, SERIES_COLORS[1])),
        h('span', { className: 'tabular-nums', style: { width: 64, textAlign: 'right' } }, fmtValue(metric.variant, metric.unit)))))
}

/** A ring showing the agent's confidence in its verdict. */
export function ConfidenceRing({ value, tone, size = 56 }) {
  const r = size / 2 - 5
  const c = 2 * Math.PI * r
  const known = typeof value === 'number'
  return h('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': known ? `Confidence ${value}%` : 'Confidence unknown' },
    h('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: 'var(--border)', strokeWidth: 5 }),
    known ? h('circle', {
      cx: size / 2, cy: size / 2, r, fill: 'none', stroke: VERDICT_COLOR[tone] || 'var(--accent)', strokeWidth: 5,
      strokeDasharray: `${(c * value) / 100} ${c}`, strokeLinecap: 'round', transform: `rotate(-90 ${size / 2} ${size / 2})`,
    }) : null,
    h('text', { x: '50%', y: '50%', dy: '0.35em', textAnchor: 'middle', fontSize: size / 4, fontWeight: 600, fill: 'var(--text)' }, known ? `${value}` : '?'))
}

/** A donut of verdict counts: supported, refuted, inconclusive, running. */
export function VerdictDonut({ counts, size = 88 }) {
  const order = ['supported', 'refuted', 'inconclusive', 'running']
  const total = order.reduce((sum, k) => sum + (counts[k] || 0), 0)
  const r = size / 2 - 8
  const c = 2 * Math.PI * r
  let offset = 0
  const arcs = total === 0 ? [] : order.filter((k) => counts[k]).map((k) => {
    const len = (c * counts[k]) / total
    const arc = h('circle', {
      key: k, cx: size / 2, cy: size / 2, r, fill: 'none', stroke: VERDICT_COLOR[k], strokeWidth: 10,
      strokeDasharray: `${Math.max(len - 2, 1)} ${c}`, strokeDashoffset: -offset, transform: `rotate(-90 ${size / 2} ${size / 2})`,
    }, h('title', null, `${k}: ${counts[k]}`))
    offset += len
    return arc
  })
  const rate = total ? Math.round(((counts.supported || 0) / total) * 100) : 0
  return h('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': `${rate}% of hypotheses supported` },
    h('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: 'var(--border)', strokeWidth: 10 }),
    arcs,
    h('text', { x: '50%', y: '46%', textAnchor: 'middle', fontSize: 18, fontWeight: 700, fill: 'var(--text)' }, `${rate}%`),
    h('text', { x: '50%', y: '64%', textAnchor: 'middle', fontSize: 9, fill: LABEL }, 'held up'))
}

/** A tiny line of one chart series, for list rows. */
export function Sparkline({ values, color = 'var(--accent)', width = 72, height = 22 }) {
  const nums = values.filter((v) => typeof v === 'number')
  if (nums.length < 2) return null
  const lo = Math.min(...nums)
  const hi = Math.max(...nums)
  const d = nums.map((v, i) => {
    const px = (i / (nums.length - 1)) * (width - 2) + 1
    const py = height - 2 - ((v - lo) / (hi - lo || 1)) * (height - 4)
    return `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`
  }).join(' ')
  return h('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': true },
    h('path', { d, fill: 'none', stroke: color, strokeWidth: 1.5, strokeLinejoin: 'round' }))
}
