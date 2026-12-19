// Experiments' overview card: how many hypotheses held up, drawn as a donut, and
// the latest three with their headline number.
import { useProjectSpace } from '@kirocrew/app-sdk'
import { EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { VerdictDonut } from './charts.mjs'
import { VERDICT_COLOR, Verdict, change, fmtValue, h, toneOf, useExperiments } from './shared.mjs'

const LATEST = 3
const LEGEND = [['supported', 'Supported'], ['refuted', 'Refuted'], ['inconclusive', 'Inconclusive'], ['running', 'Running']]

function Headline({ experiment }) {
  const metric = (experiment.metrics || [])[0]
  const moved = metric && change(metric)
  if (!moved || moved.pct === null) return null
  return h('span', {
    className: `text-xs font-semibold tabular-nums shrink-0 ${moved.same ? 'text-muted' : moved.improved ? 'text-ok' : 'text-danger'}`,
    title: `${metric.name}: ${fmtValue(metric.baseline, metric.unit)} → ${fmtValue(metric.variant, metric.unit)}`,
  }, `${moved.pct > 0 ? '+' : ''}${moved.pct.toFixed(0)}%`)
}

export default function ExperimentScoreboard() {
  const project = useProjectSpace()
  const { experiments, error } = useExperiments()
  if (!project) return h(EmptyState, { icon: '🧪', title: 'Open a project to see its experiments' })
  if (error) return h('p', { className: 'text-xs text-danger' }, error)
  if (experiments === null) return h(Skeleton, { className: 'h-16' })
  if (experiments.length === 0) {
    return h(EmptyState, { icon: '🧪', title: 'No experiments yet', subtitle: 'Propose a hypothesis on the Experiments tab.' })
  }
  const counts = {}
  for (const e of experiments) {
    const tone = toneOf(e)
    if (tone !== 'failed') counts[tone] = (counts[tone] || 0) + 1
  }
  return h('div', { className: 'flex flex-col gap-3' },
    h('div', { className: 'flex items-center gap-4' },
      h(VerdictDonut, { counts }),
      h('ul', { className: 'flex flex-col gap-1 text-xs min-w-0' },
        LEGEND.map(([key, label]) => h('li', { key, className: 'flex items-center gap-2' },
          h('span', { className: 'rounded-full shrink-0', style: { width: 8, height: 8, background: VERDICT_COLOR[key] } }),
          h('span', { className: 'text-muted flex-1' }, label),
          h('span', { className: 'font-semibold tabular-nums' }, counts[key] || 0))))),
    h('ul', { className: 'flex flex-col gap-1.5' },
      experiments.slice(0, LATEST).map((e) => h('li', { key: e.id, className: 'flex items-center gap-2 min-w-0' },
        h(Verdict, { experiment: e }),
        h('span', { className: 'text-sm truncate flex-1', title: e.hypothesis }, e.title || e.hypothesis),
        h(Headline, { experiment: e })))))
}
