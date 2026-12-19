// Experiments widgets: the experiment list both widgets read, and how a verdict is drawn.
//
// Hand-written ES modules, so the app installs without a build step. React, the
// SDK and its UI kit come from the host's import map.
import React, { useCallback, useEffect, useState } from 'react'
import { useAppApi, useProjectSpace, fmtRelative } from '@kirocrew/app-sdk'
import { Badge } from '@kirocrew/app-sdk/ui'

export const h = React.createElement
const POLL_MS = 5000
const VERDICT_BADGE = { supported: 'ok', refuted: 'err', inconclusive: 'warn' }

/** The project's experiments, polled while one runs, and a way to propose another. */
export function useExperiments() {
  const api = useAppApi()
  const project = useProjectSpace()
  const base = project ? `/api/apps/experiments/projects/${encodeURIComponent(project.id)}/experiments` : null
  const [experiments, setExperiments] = useState(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)

  const load = useCallback(() => {
    if (!base) return Promise.resolve()
    return api.get(base)
      .then((data) => { setExperiments(data.experiments || []); setError(data.ok ? '' : data.error || '') })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
  }, [api, base])

  useEffect(() => { void load() }, [load])

  const running = Boolean(experiments && experiments.some((e) => e.status === 'running'))
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => { void load() }, POLL_MS)
    return () => clearInterval(timer)
  }, [running, load])

  const propose = useCallback((hypothesis) => {
    if (!base || !project) return
    setStarting(true)
    api.post(base, { hypothesis, repos: project.repos.map((r) => r.path) })
      .then((data) => { if (!data.ok) setError(data.error || 'Could not start the experiment') })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
      .finally(() => { setStarting(false); void load() })
  }, [api, base, project, load])

  return { project, experiments, error, running, starting, propose }
}

export function when(seconds) {
  return typeof seconds === 'number' ? fmtRelative(new Date(seconds * 1000)) : ''
}

export function Verdict({ experiment }) {
  if (experiment.status === 'running') return h(Badge, { variant: 'aim' }, 'running')
  if (experiment.status === 'failed') return h(Badge, { variant: 'muted' }, 'failed')
  return h(Badge, { variant: VERDICT_BADGE[experiment.verdict] || 'muted' }, experiment.verdict || 'inconclusive')
}
