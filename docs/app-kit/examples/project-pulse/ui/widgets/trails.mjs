// Project Pulse's trails card: the branches in flight, each with its diff against
// the default branch, how far ahead and behind it is, and the agents on it.
import { EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { AgentChip, DiffStat, Problem, h, usePulse, when } from './shared.mjs'

export default function Trails() {
  const { project, pulse, error } = usePulse()
  if (!project) return h(EmptyState, { icon: '🛤️', title: 'Open a project to see its trails' })
  if (!pulse) return error ? h(Problem, { error }) : h(Skeleton, { className: 'h-32' })
  return h('div', { className: 'flex flex-col gap-2' },
    h(Problem, { pulse, error }),
    pulse.trails.length === 0
      ? h(EmptyState, { icon: '🛤️', title: 'No branches in flight', subtitle: 'Every branch is merged into its default branch.' })
      : pulse.trails.map((t) => h('div', { key: `${t.repo}:${t.branch}`, className: 'rounded-md border border-border px-3 py-2 flex flex-col gap-1' },
        h('div', { className: 'flex items-center gap-2 min-w-0' },
          h('span', { className: 'text-[11px] text-muted shrink-0' }, t.repo),
          h('code', { className: 'text-xs font-mono text-text truncate flex-1', title: t.branch }, t.branch),
          h(DiffStat, { added: t.added, removed: t.removed })),
        h('div', { className: 'text-sm text-text truncate', title: t.subject }, t.subject),
        h('div', { className: 'flex items-center gap-2 text-[11px] text-muted' },
          t.agents.length ? t.agents.map((a) => h(AgentChip, { key: a, agent: a })) : h(AgentChip, { agent: '', author: 'Person' }),
          h('span', null, `${t.ahead} ahead · ${t.behind} behind ${t.base}`),
          h('span', { className: 'ml-auto' }, when(t.time))))))
}
