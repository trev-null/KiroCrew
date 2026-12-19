// Experiments' project tab: propose a hypothesis, and read each experiment's
// method, result and suggested next step.
import { useState } from 'react'
import { useProjectSpace } from '@kirocrew/app-sdk'
import { Btn, Card, EmptyState, Input, Skeleton } from '@kirocrew/app-sdk/ui'
import { Verdict, h, useExperiments, when } from './shared.mjs'

function Section({ label, text }) {
  if (!text) return null
  return h('div', { className: 'mt-2' },
    h('div', { className: 'text-[11px] uppercase tracking-[.04em] text-muted' }, label),
    h('p', { className: 'text-sm whitespace-pre-wrap' }, text))
}

export default function ExperimentLab() {
  const project = useProjectSpace()
  const { experiments, error, starting, propose } = useExperiments()
  const [hypothesis, setHypothesis] = useState('')
  if (!project) return h(EmptyState, { icon: '🧪', title: 'Open a project to run experiments' })
  const submit = (event) => {
    event.preventDefault()
    const text = hypothesis.trim()
    if (!text) return
    propose(text)
    setHypothesis('')
  }

  return h('div', { className: 'flex flex-col gap-4' },
    h('form', { className: 'flex gap-2 items-center', onSubmit: submit },
      h(Input, {
        value: hypothesis,
        onChange: (e) => setHypothesis(e.target.value),
        placeholder: 'Hypothesis, such as "caching the config read halves startup time"',
        maxLength: 500,
        'aria-label': 'Hypothesis',
        className: 'flex-1',
      }),
      h(Btn, { primary: true, type: 'submit', busy: starting, disabled: starting || !hypothesis.trim() || project.repos.length === 0 },
        'Run experiment')),
    error ? h('p', { className: 'text-xs text-danger' }, error) : null,
    experiments === null ? h(Skeleton, { className: 'h-24' }) : null,
    experiments !== null && experiments.length === 0
      ? h(EmptyState, { icon: '🧪', title: 'No experiments yet', subtitle: 'Each experiment is small and reversible: it never changes the project\'s working tree.' })
      : null,
    (experiments || []).map((e) => h(Card, { key: e.id },
      h('div', { className: 'flex items-center gap-2' },
        h(Verdict, { experiment: e }),
        h('span', { className: 'text-sm font-medium flex-1 min-w-0' }, e.hypothesis),
        h('span', { className: 'text-xs text-muted shrink-0' }, when(e.finished || e.started))),
      e.status === 'failed' ? h('p', { className: 'text-xs text-danger mt-2' }, `Failed: ${e.error || 'unknown error'}`) : null,
      h(Section, { label: 'Method', text: e.method }),
      h(Section, { label: 'Result', text: e.result }),
      h(Section, { label: 'Next', text: e.next }))))
}
