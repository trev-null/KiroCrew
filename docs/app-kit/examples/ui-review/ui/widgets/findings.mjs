// UI Review's overview card: the latest review's summary and top findings, and a
// button that starts another review of every repository in the project.
import { useProjectSpace } from '@kirocrew/app-sdk'
import { Btn, EmptyState, Skeleton } from '@kirocrew/app-sdk/ui'
import { Finding, StatusLine, h, useReviews } from './shared.mjs'

const TOP_FINDINGS = 3

export default function UiReviewFindings() {
  const project = useProjectSpace()
  const { reviews, error, running, starting, start } = useReviews()
  if (!project) {
    return h(EmptyState, { icon: '🔍', title: 'Open a project to see its UI review' })
  }
  const latest = reviews && reviews[0]
  const runButton = h(Btn, {
    primary: !latest,
    busy: starting,
    disabled: running || starting || project.repos.length === 0,
    onClick: () => start(''),
  }, running ? 'Reviewing…' : 'Run UI review')

  return h('div', { className: 'flex flex-col gap-2' },
    error ? h('p', { className: 'text-xs text-danger' }, error) : null,
    reviews === null ? h(Skeleton, { className: 'h-16' }) : null,
    reviews !== null && !latest
      ? h(EmptyState, { icon: '🔍', title: 'No UI review yet', subtitle: 'Review the screens and components in this project for usability and accessibility problems.', action: runButton })
      : null,
    latest ? h('div', { className: 'flex items-center justify-between gap-2' }, h(StatusLine, { review: latest }), runButton) : null,
    latest && latest.summary ? h('p', { className: 'text-sm' }, latest.summary) : null,
    latest && latest.findings.length
      ? h('ul', null, latest.findings.slice(0, TOP_FINDINGS).map((f, i) => h(Finding, { key: i, finding: f })))
      : null,
    latest && latest.findings.length > TOP_FINDINGS
      ? h('p', { className: 'text-xs text-muted' }, `${latest.findings.length - TOP_FINDINGS} more in the UI reviews tab`)
      : null)
}
