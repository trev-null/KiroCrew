// UI Review's project tab: every review of the project, newest first, with all of
// its findings and the focus it was asked to look at.
import { useState } from 'react'
import { useProjectSpace } from '@kirocrew/app-sdk'
import { Btn, Card, CardTitle, EmptyState, Input, Skeleton } from '@kirocrew/app-sdk/ui'
import { Finding, StatusLine, h, useReviews } from './shared.mjs'

export default function UiReviewHistory() {
  const project = useProjectSpace()
  const { reviews, error, running, starting, start } = useReviews()
  const [focus, setFocus] = useState('')
  if (!project) {
    return h(EmptyState, { icon: '🔍', title: 'Open a project to see its UI reviews' })
  }
  const submit = (event) => {
    event.preventDefault()
    start(focus.trim())
    setFocus('')
  }

  return h('div', { className: 'flex flex-col gap-4' },
    h('form', { className: 'flex flex-wrap gap-2 items-center', onSubmit: submit },
      h(Input, {
        value: focus,
        onChange: (e) => setFocus(e.target.value),
        placeholder: 'Optional focus, such as "the settings pages" or "keyboard access"',
        maxLength: 500,
        'aria-label': 'Review focus',
        className: 'flex-1 min-w-48',
      }),
      h(Btn, { primary: true, type: 'submit', busy: starting, disabled: running || starting || project.repos.length === 0 },
        running ? 'Reviewing…' : 'Run UI review')),
    error ? h('p', { className: 'text-xs text-danger' }, error) : null,
    reviews === null ? h(Skeleton, { className: 'h-24' }) : null,
    reviews !== null && reviews.length === 0
      ? h(EmptyState, { icon: '🔍', title: 'No UI review yet', subtitle: 'Run one above. Each review reads every repository in the project and changes nothing.' })
      : null,
    (reviews || []).map((review) => h(Card, { key: review.id, className: 'p-4 mb-0' },
      h('div', { className: 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1' },
        h(CardTitle, { className: 'mb-0' }, review.focus ? `Review: ${review.focus}` : 'Full review'),
        h(StatusLine, { review })),
      review.summary ? h('p', { className: 'text-sm my-2' }, review.summary) : null,
      review.findings.length
        ? h('ul', null, review.findings.map((f, i) => h(Finding, { key: i, finding: f })))
        : null)))
}
