// Experiments' gallery card: the latest experiments as picture tiles. A tile shows
// the screenshot the experiment saved, or its headline measurement when it saved none.
import { useProjectSpace } from '@kirocrew/app-sdk'
import { EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { Sparkline } from './charts.mjs'
import { Shot } from './imagery.mjs'
import { VERDICT_COLOR, Verdict, change, fmtValue, h, toneOf, useExperiments, useWidth } from './shared.mjs'

const TILE_MIN = 150
const GAP = 8
const MAX_ROWS = 2

function Figure({ experiment }) {
  const metric = (experiment.metrics || [])[0]
  const series = (experiment.charts || [])[0]?.series
  const moved = metric && change(metric)
  return h('div', { className: 'w-full h-full flex flex-col items-center justify-center gap-1 bg-bg-hover px-3 text-center', style: { aspectRatio: '16 / 10' } },
    metric
      ? h('div', { className: 'text-2xl font-semibold tabular-nums', style: { color: moved && !moved.same ? (moved.improved ? 'var(--ok)' : 'var(--danger)') : 'var(--text)' } },
        moved && moved.pct !== null ? `${moved.pct > 0 ? '+' : ''}${moved.pct.toFixed(0)}%` : fmtValue(metric.variant, metric.unit))
      : h('span', { className: 'text-2xl' }, experiment.status === 'running' ? '⏳' : '🧪'),
    metric ? h('div', { className: 'text-[11px] text-muted' }, `${metric.name}: ${fmtValue(metric.baseline, metric.unit)} → ${fmtValue(metric.variant, metric.unit)}`) : null,
    series ? h(Sparkline, { values: series[series.length - 1].values, width: 96, height: 20 }) : null)
}

export default function ExperimentGallery() {
  const project = useProjectSpace()
  const { experiments, error, imageUrl } = useExperiments()
  const [ref, width] = useWidth()
  if (!project) return h(EmptyState, { icon: '🖼️', title: 'Open a project to see its experiments' })
  if (error) return h('p', { className: 'text-xs text-danger' }, error)
  if (experiments === null) return h(Skeleton, { className: 'h-32' })
  if (experiments.length === 0) {
    return h(EmptyState, { icon: '🖼️', title: 'No experiments yet', subtitle: 'Screenshots and charts from each experiment show here.' })
  }
  // Whole rows only: a lone tile on a second row reads as a gap in the card.
  const fits = Math.max(1, Math.floor((width + GAP) / (TILE_MIN + GAP)))
  // Fewer experiments than fit: the tiles widen to fill the row.
  const columns = Math.min(fits, experiments.length)
  let shown = Math.min(experiments.length, columns * MAX_ROWS)
  if (shown > columns) shown -= shown % columns
  return h('div', { ref, className: 'grid gap-2', style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } },
    experiments.slice(0, width ? shown : 0).map((e) => {
      const image = (e.images || []).find((i) => i.role === 'variant') || (e.images || [])[0]
      return h('figure', { key: e.id, className: 'm-0 flex flex-col gap-1.5 min-w-0 rounded-lg border border-border overflow-hidden', style: { borderTop: `3px solid ${VERDICT_COLOR[toneOf(e)]}` } },
        image
          ? h(Shot, { url: imageUrl(e, image.file), image, className: 'w-full border-0 rounded-none' })
          : h(Figure, { experiment: e }),
        h('figcaption', { className: 'px-2 pb-2 flex flex-col items-start gap-1 min-w-0' },
          h('span', { className: 'text-xs font-medium line-clamp-2', title: e.hypothesis }, e.title || e.hypothesis),
          h(Verdict, { experiment: e })))
    }))
}
