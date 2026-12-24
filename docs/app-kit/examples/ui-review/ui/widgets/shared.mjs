// UI Review widgets: the review list both widgets read, and how a finding is drawn.
//
// Hand-written ES modules, so the app installs without a build step. React, the
// SDK and its UI kit come from the host's import map.
import React, { useCallback, useEffect, useState } from 'react'
import { useAppApi, useProjectSpace, fmtRelative } from '@kirocrew/app-sdk'
import { Badge } from '@kirocrew/app-sdk/ui'

export const h = React.createElement
const POLL_MS = 5000
const SEVERITY_BADGE = { high: 'err', medium: 'warn', low: 'muted' }

/** The project's reviews, polled while one runs, and a way to start another. */
export function useReviews() {
  const api = useAppApi()
  const project = useProjectSpace()
  const base = project ? `/api/apps/ui-review/projects/${encodeURIComponent(project.id)}/reviews` : null
  const [reviews, setReviews] = useState(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)

  const load = useCallback(() => {
    if (!base) return Promise.resolve()
    return api.get(base)
      .then((data) => { setReviews(data.reviews || []); setError(data.ok ? '' : data.error || '') })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
  }, [api, base])

  useEffect(() => { void load() }, [load])

  const running = Boolean(reviews && reviews.some((r) => r.status === 'running'))
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => { void load() }, POLL_MS)
    return () => clearInterval(timer)
  }, [running, load])

  const start = useCallback((focus) => {
    if (!base || !project) return
    setStarting(true)
    api.post(base, { repos: project.repos.map((r) => r.path), focus: focus || '' })
      .then((data) => { if (!data.ok) setError(data.error || 'Could not start a review') })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
      .finally(() => { setStarting(false); void load() })
  }, [api, base, project, load])

  return { project, reviews, error, running, starting, start }
}

export function when(seconds) {
  return typeof seconds === 'number' ? fmtRelative(new Date(seconds * 1000)) : ''
}

export function Finding({ finding }) {
  return h('li', { className: 'py-2 border-b border-border last:border-b-0' },
    h('div', { className: 'flex items-center gap-2' },
      h(Badge, { variant: SEVERITY_BADGE[finding.severity] || 'muted' }, finding.severity),
      h('span', { className: 'text-sm font-medium' }, finding.title)),
    finding.detail ? h('p', { className: 'text-xs text-muted mt-1' }, finding.detail) : null,
    finding.file ? h('code', { className: 'text-[11px] text-muted' }, finding.file) : null)
}

export function StatusLine({ review }) {
  if (review.status === 'running') return h('span', { className: 'text-xs text-muted' }, `Reviewing… started ${when(review.started)}`)
  if (review.status === 'failed') return h('span', { className: 'text-xs text-danger' }, `Failed: ${review.error || 'unknown error'}`)
  return h('span', { className: 'text-xs text-muted' }, `Reviewed ${when(review.finished)}`)
}
