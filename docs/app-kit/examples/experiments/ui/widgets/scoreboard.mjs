// Experiments' overview card: how many hypotheses held up, and the latest three.
import { useProjectSpace } from '@kirocrew/app-sdk'
import { EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { Verdict, h, useExperiments } from './shared.mjs'

const LATEST = 3

function Count({ label, value }) {
  return h('div', { className: 'rounded-md border border-border px-2.5 py-2 min-w-0' },
    h('div', { className: 'text-xl font-semibold text-text' }, value),
    h('div', { className: 'text-[11px] text-muted truncate' }, label))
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
  const count = (verdict) => experiments.filter((e) => e.status === 'done' && e.verdict === verdict).length
  return h('div', { className: 'flex flex-col gap-3' },
    h('div', { className: 'grid grid-cols-3 gap-2' },
      h(Count, { label: 'Supported', value: count('supported') }),
      h(Count, { label: 'Refuted', value: count('refuted') }),
      h(Count, { label: 'Running', value: experiments.filter((e) => e.status === 'running').length })),
    h('ul', { className: 'flex flex-col gap-1.5' },
      experiments.slice(0, LATEST).map((e) => h('li', { key: e.id, className: 'flex items-center gap-2 min-w-0' },
        h(Verdict, { experiment: e }),
        h('span', { className: 'text-sm truncate', title: e.hypothesis }, e.hypothesis)))))
}
