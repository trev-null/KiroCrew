// Experiments' project tab: propose a hypothesis, pick an experiment from the list,
// and read its full report: what it looked like before and after, the numbers, the
// charts, the steps it took and what to do next.
import { useEffect, useState } from 'react'
import { useProjectSpace } from '@kirocrew/app-sdk'
import { Btn, Card, EmptyState, Input, Skeleton } from '@kirocrew/app-sdk/ui'
import { Chart, ConfidenceRing, MetricCompare, Sparkline } from './charts.mjs'
import { Imagery, Shot } from './imagery.mjs'
import { VERDICT_COLOR, Verdict, duration, h, toneOf, useExperiments, useWidth, when } from './shared.mjs'

/** Below this width the list sits above the report, as a row that scrolls sideways. */
const STACK_BELOW = 720

const STEP_MARK = { ok: ['✓', 'var(--ok)'], fail: ['✕', 'var(--danger)'], info: ['•', 'var(--muted)'] }

function Label({ children }) {
  return h('div', { className: 'text-[11px] uppercase tracking-[.04em] text-muted mb-1.5' }, children)
}

function Prose({ label, text }) {
  if (!text) return null
  return h('div', { className: 'min-w-0' },
    h(Label, null, label),
    h('p', { className: 'text-sm whitespace-pre-wrap leading-relaxed' }, text))
}

function Steps({ steps }) {
  return h('ol', { className: 'flex flex-col' },
    steps.map((step, i) => {
      const [mark, color] = STEP_MARK[step.outcome] || STEP_MARK.info
      return h('li', { key: i, className: 'flex gap-3' },
        h('div', { className: 'flex flex-col items-center' },
          h('span', { className: 'flex items-center justify-center rounded-full text-[11px] font-semibold shrink-0', style: { width: 20, height: 20, color, border: `1.5px solid ${color}` } }, mark),
          i < steps.length - 1 ? h('span', { className: 'flex-1', style: { width: 1.5, background: 'var(--border)', minHeight: 12 } }) : null),
        h('div', { className: 'pb-3 min-w-0' },
          h('div', { className: 'text-sm font-medium' }, step.label),
          step.detail ? h('div', { className: 'text-xs text-muted' }, step.detail) : null))
    }))
}

function Running({ experiment }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return h('div', { className: 'flex flex-col items-center justify-center gap-3 py-12 text-center' },
    h('div', { className: 'relative', style: { width: 56, height: 56 } },
      h('span', { className: 'absolute inset-0 rounded-full animate-pulse', style: { background: 'var(--accent)', opacity: 0.2 } }),
      h('span', { className: 'absolute rounded-full flex items-center justify-center text-xl', style: { inset: 12, background: 'var(--accent)' } }, '🧪')),
    h('div', { className: 'text-sm font-medium' }, 'The experimenter is running this one'),
    h('div', { className: 'text-xs text-muted tabular-nums' }, `${duration(experiment)} so far · in a scratch copy, never your working tree`))
}

/** The full report of one experiment. */
function Report({ experiment, urlFor, compact = false }) {
  const tone = toneOf(experiment)
  const color = VERDICT_COLOR[tone] || 'var(--muted)'
  const metrics = experiment.metrics || []
  const charts = experiment.charts || []
  const steps = experiment.steps || []
  const findings = experiment.findings || []
  return h(Card, { className: 'overflow-hidden p-0 mb-0 min-w-0' },
    h('div', { className: `flex items-start ${compact ? 'gap-3 p-3' : 'gap-4 p-4'}`, style: { borderTop: `4px solid ${color}`, background: `color-mix(in srgb, ${color} 8%, transparent)` } },
      h('div', { className: 'flex-1 min-w-0 flex flex-col gap-1.5' },
        h('div', { className: 'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted' },
          h(Verdict, { experiment }),
          h('span', null, when(experiment.finished || experiment.started)),
          experiment.status !== 'running' ? h('span', null, `· took ${duration(experiment)}`) : null),
        h('h3', { className: `${compact ? 'text-base' : 'text-lg'} font-semibold leading-snug m-0 break-words` }, experiment.title || experiment.hypothesis),
        experiment.title
          ? h('p', { className: 'text-sm text-muted m-0', style: { borderLeft: '2px solid var(--border)', paddingLeft: 8 } }, experiment.hypothesis)
          : null),
      experiment.status === 'done'
        ? h('div', { className: 'flex flex-col items-center gap-0.5 shrink-0' },
          h(ConfidenceRing, { value: experiment.confidence, tone, size: compact ? 44 : 56 }),
          h('span', { className: 'text-[10px] text-muted' }, 'confidence'))
        : null),
    h('div', { className: `${compact ? 'p-3' : 'p-4'} flex flex-col gap-5 min-w-0` },
      experiment.status === 'running' ? h(Running, { experiment }) : null,
      experiment.status === 'failed' ? h('p', { className: 'text-sm text-danger' }, `Failed: ${experiment.error || 'unknown error'}`) : null,
      (experiment.images || []).length
        ? h('section', null, h(Label, null, 'What it looked like'), h(Imagery, { experiment, urlFor }))
        : null,
      metrics.length
        ? h('section', null, h(Label, null, 'Measurements'),
          h('div', { className: 'grid gap-2', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' } },
            metrics.map((m, i) => h(MetricCompare, { key: i, metric: m }))))
        : null,
      charts.length
        ? h('section', { className: 'grid gap-4', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 620px))' } },
          charts.map((c, i) => h('div', { key: i, className: 'rounded-lg border border-border p-3' }, h(Chart, { chart: c }))))
        : null,
      findings.length || steps.length
        ? h('section', { className: 'grid gap-4', style: { gridTemplateColumns: findings.length && steps.length ? 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' : '1fr' } },
          steps.length ? h('div', null, h(Label, null, 'How it ran'), h(Steps, { steps })) : null,
          findings.length
            ? h('div', null, h(Label, null, 'Findings'),
              h('ul', { className: 'flex flex-col gap-1.5' }, findings.map((f, i) => h('li', { key: i, className: 'text-sm flex gap-2' },
                h('span', { style: { color } }, '◆'), h('span', null, f)))))
            : null)
        : null,
      experiment.method || experiment.result || experiment.next
        ? h('section', { className: 'grid gap-4', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' } },
          h(Prose, { label: 'Method', text: experiment.method }),
          h(Prose, { label: 'Result', text: experiment.result }),
          experiment.next
            ? h('div', { className: 'rounded-lg p-3', style: { background: 'color-mix(in srgb, var(--accent) 8%, transparent)' } },
              h(Prose, { label: 'Next step', text: experiment.next }))
            : null)
        : null,
      h('div', { className: 'text-[11px] text-muted break-all' }, `Repositories: ${(experiment.repos || []).join(', ')}`)))
}

/** One row of the experiment list: a thumbnail or sparkline, the title and verdict. */
function Row({ experiment, selected, onSelect, urlFor }) {
  const image = (experiment.images || []).find((i) => i.role === 'variant') || (experiment.images || [])[0]
  const series = (experiment.charts || [])[0]?.series
  const line = series && series[series.length - 1]
  return h('button', {
    type: 'button',
    onClick: () => onSelect(experiment.id),
    className: `w-full text-left flex items-center gap-2.5 rounded-lg border p-2 cursor-pointer ${selected ? 'border-accent bg-bg-hover' : 'border-border bg-transparent hover:bg-bg-hover'}`,
    'aria-pressed': selected,
  },
  h('div', { className: 'shrink-0 overflow-hidden rounded-md', style: { width: 56, height: 36, borderLeft: `3px solid ${VERDICT_COLOR[toneOf(experiment)]}` } },
    image
      ? h(Shot, { url: urlFor(experiment, image.file), image, label: false, className: 'w-full h-full border-0 rounded-none', aspect: 'auto' })
      : h('div', { className: 'w-full h-full flex items-center justify-center bg-bg-hover' },
        line ? h(Sparkline, { values: line.values, width: 48, height: 24 }) : h('span', { className: 'text-sm' }, '🧪'))),
  h('div', { className: 'flex-1 min-w-0' },
    h('div', { className: 'text-sm font-medium truncate' }, experiment.title || experiment.hypothesis),
    h('div', { className: 'flex items-center gap-1.5 mt-0.5' },
      h(Verdict, { experiment }),
      h('span', { className: 'text-[11px] text-muted truncate' }, when(experiment.finished || experiment.started)))))
}

export default function ExperimentLab() {
  const project = useProjectSpace()
  const { experiments, error, starting, propose, imageUrl } = useExperiments()
  const [hypothesis, setHypothesis] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [rootRef, width] = useWidth()
  if (!project) return h(EmptyState, { icon: '🧪', title: 'Open a project to run experiments' })
  const submit = (event) => {
    event.preventDefault()
    const text = hypothesis.trim()
    if (!text) return
    propose(text)
    setHypothesis('')
    setSelectedId(null)
  }
  const list = experiments || []
  const selected = list.find((e) => e.id === selectedId) || list[0]

  const stacked = width > 0 && width < STACK_BELOW

  return h('div', { ref: rootRef, className: 'flex flex-col gap-4 min-w-0' },
    h('form', { className: 'flex flex-wrap gap-2 items-center', onSubmit: submit },
      h(Input, {
        value: hypothesis,
        onChange: (e) => setHypothesis(e.target.value),
        placeholder: 'Hypothesis, such as "caching the config read halves startup time"',
        maxLength: 500,
        'aria-label': 'Hypothesis',
        className: 'flex-1 min-w-48',
      }),
      h(Btn, { primary: true, type: 'submit', busy: starting, disabled: starting || !hypothesis.trim() || project.repos.length === 0 },
        'Run experiment')),
    error ? h('p', { className: 'text-xs text-danger' }, error) : null,
    experiments === null ? h(Skeleton, { className: 'h-48' }) : null,
    experiments !== null && list.length === 0
      ? h(EmptyState, { icon: '🧪', title: 'No experiments yet', subtitle: 'Each experiment is small and reversible: it never changes the project\'s working tree.' })
      : null,
    list.length
      ? h('div', {
        className: 'grid gap-4 items-start',
        style: { gridTemplateColumns: stacked ? 'minmax(0, 1fr)' : 'minmax(220px, 300px) minmax(0, 1fr)' },
      },
      h('div', {
        className: stacked ? 'flex gap-2 overflow-x-auto pb-1' : 'flex flex-col gap-1.5',
        role: 'list',
        'aria-label': 'Experiments',
      },
      list.map((e) => h('div', { key: e.id, role: 'listitem', className: 'min-w-0', style: stacked ? { flex: '0 0 240px' } : undefined },
        h(Row, { experiment: e, selected: selected && e.id === selected.id, onSelect: setSelectedId, urlFor: imageUrl })))),
      selected ? h(Report, { key: selected.id, experiment: selected, urlFor: imageUrl, compact: stacked }) : null)
      : null)
}
