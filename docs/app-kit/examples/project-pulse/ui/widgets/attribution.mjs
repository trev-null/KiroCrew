// Project Pulse's attribution card: how much of the last 30 days' new code agents
// wrote, split by agent, against what people wrote by hand.
import { EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { Problem, h, num, toneOf, usePulse } from './shared.mjs'

export default function Attribution() {
  const { project, pulse, error } = usePulse()
  if (!project) return h(EmptyState, { icon: '🤝', title: 'Open a project to see who wrote it' })
  if (!pulse) return error ? h(Problem, { error }) : h(Skeleton, { className: 'h-32' })
  const a = pulse.attribution
  const total = a.agentLines + a.humanLines
  if (!total) {
    return h(EmptyState, { icon: '🤝', title: 'Nothing written in the last 30 days' })
  }
  const segments = [
    ...a.agents.map((g) => ({ key: g.name, label: g.name, lines: g.lines, tone: toneOf(g.name) })),
    { key: 'people', label: 'People', lines: a.humanLines, tone: toneOf('') },
  ].filter((s) => s.lines > 0)
  return h('div', { className: 'flex flex-col gap-3' },
    h(Problem, { pulse, error }),
    h('div', null,
      h('div', { className: 'text-3xl font-semibold text-text' }, `${a.agentPercent}%`),
      h('div', { className: 'text-xs text-muted' }, `of new lines written with agents, last ${a.days} days`)),
    h('div', { className: 'flex h-2.5 rounded-full overflow-hidden bg-bg-hover', role: 'img', 'aria-label': `${a.agentPercent}% agent-written` },
      segments.map((s) => h('span', { key: s.key, className: s.tone.bar, style: { width: `${(100 * s.lines) / total}%` } }))),
    h('ul', { className: 'flex flex-col gap-1' },
      segments.map((s) => h('li', { key: s.key, className: 'flex items-center gap-2 text-xs' },
        h('span', { className: `w-2 h-2 rounded-sm shrink-0 ${s.tone.bar}` }),
        h('span', { className: 'text-text flex-1' }, s.label),
        h('span', { className: 'text-muted font-mono' }, num(s.lines))))),
    h('div', { className: 'text-[11px] text-muted' }, `${num(a.agentCommits)} of ${num(a.commits)} commits had an agent co-author`))
}
