// Project Pulse's checkpoints card: the latest commits across every repository of
// the project, each with the agent or person who wrote it and the size of the change.
import { EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { AgentChip, DiffStat, Problem, h, usePulse, when } from './shared.mjs'

const SHOWN = 8

export default function Checkpoints() {
  const { project, pulse, error } = usePulse()
  if (!project) return h(EmptyState, { icon: '🧭', title: 'Open a project to see its checkpoints' })
  if (!pulse) return error ? h(Problem, { error }) : h(Skeleton, { className: 'h-40' })
  const multiRepo = pulse.repos.length > 1
  return h('div', { className: 'flex flex-col gap-2' },
    h(Problem, { pulse, error }),
    pulse.checkpoints.length === 0
      ? h(EmptyState, { icon: '🧭', title: 'No commits yet', subtitle: 'Checkpoints appear as work is committed to the project\'s repositories.' })
      : h('ol', { className: 'relative flex flex-col' },
        pulse.checkpoints.slice(0, SHOWN).map((c) => h('li', { key: `${c.repo}:${c.sha}`, className: 'flex gap-3 py-2 border-b border-border last:border-b-0' },
          h('span', { className: `mt-1.5 w-2 h-2 rounded-full shrink-0 ${c.agent ? 'bg-accent' : 'bg-bg-hover border border-border'}` }),
          h('div', { className: 'min-w-0 flex-1' },
            h('div', { className: 'flex items-center gap-2 min-w-0' },
              h('span', { className: 'text-sm text-text truncate flex-1', title: c.subject }, c.subject),
              h(DiffStat, { added: c.added, removed: c.removed })),
            h('div', { className: 'flex items-center gap-2 mt-1 text-[11px] text-muted min-w-0' },
              h(AgentChip, { agent: c.agent, author: c.agent ? '' : c.author }),
              c.agent ? h('span', { className: 'truncate' }, `with ${c.author}`) : null,
              multiRepo ? h('span', { className: 'truncate' }, c.repo) : null,
              h('code', { className: 'font-mono' }, c.sha.slice(0, 7)),
              h('span', { className: 'ml-auto shrink-0' }, when(c.time))))))))
}
