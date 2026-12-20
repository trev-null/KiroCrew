// Experiments widgets: the experiment list every widget reads, how a verdict is
// drawn, and how a saved image is fetched.
//
// Hand-written ES modules, so the app installs without a build step. React, the
// SDK and its UI kit come from the host's import map.
import React, { useCallback, useEffect, useState } from 'react'
import { useAppApi, useProjectSpace, fmtRelative } from '@kirocrew/app-sdk'
import { Badge } from '@kirocrew/app-sdk/ui'

export const h = React.createElement
const POLL_MS = 5000
const VERDICT_BADGE = { supported: 'ok', refuted: 'err', inconclusive: 'warn' }

/** The CSS colour of each verdict, for SVG marks and tinted bands. */
export const VERDICT_COLOR = {
  supported: 'var(--ok)',
  refuted: 'var(--danger)',
  inconclusive: 'var(--warn)',
  running: 'var(--accent)',
  failed: 'var(--muted)',
}
/** Series colours: the baseline is neutral, the variant carries the accent. */
export const SERIES_COLORS = ['var(--muted)', 'var(--accent)', 'var(--info)', 'var(--warn)']

export function toneOf(experiment) {
  if (experiment.status !== 'done') return experiment.status
  return experiment.verdict || 'inconclusive'
}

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

  const imageUrl = useCallback((experiment, file) => (base
    ? `${base}/${encodeURIComponent(experiment.id)}/images/${encodeURIComponent(file)}`
    : null), [base])

  return { project, experiments, error, running, starting, propose, imageUrl }
}

/** An object URL for an image the app's API serves, fetched with the app's token. */
export function useImage(url) {
  const api = useAppApi()
  const [src, setSrc] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!url) return undefined
    let alive = true
    let made = null
    setFailed(false)
    api.raw(url)
      .then((resp) => resp.blob())
      .then((blob) => {
        if (!alive) return
        made = URL.createObjectURL(blob)
        setSrc(made)
      })
      .catch(() => { if (alive) setFailed(true) })
    return () => {
      alive = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [api, url])
  return { src, failed }
}

/** A number with its unit, short. */
export function fmtValue(value, unit) {
  if (typeof value !== 'number') return '—'
  const abs = Math.abs(value)
  const text = abs >= 100 ? Math.round(value).toLocaleString()
    : abs >= 10 ? value.toFixed(1).replace(/\.0$/, '')
      : value.toFixed(2).replace(/\.?0+$/, '')
  if (!unit) return text
  return /^[%/]/.test(unit) ? `${text}${unit}` : `${text} ${unit}`
}

/** How much a metric moved, and whether that is the good direction. */
export function change(metric) {
  const { baseline, variant, better } = metric
  if (typeof baseline !== 'number' || typeof variant !== 'number') return null
  const pct = baseline === 0 ? null : ((variant - baseline) / Math.abs(baseline)) * 100
  const improved = better === 'higher' ? variant > baseline : variant < baseline
  return { pct, improved, same: variant === baseline }
}

export function duration(experiment) {
  const { started, finished } = experiment
  if (typeof started !== 'number') return ''
  const secs = Math.max(0, Math.round((typeof finished === 'number' ? finished : Date.now() / 1000) - started))
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${secs % 60}s`
  return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`
}

export function when(seconds) {
  return typeof seconds === 'number' ? fmtRelative(new Date(seconds * 1000)) : ''
}

export function Verdict({ experiment }) {
  if (experiment.status === 'running') return h(Badge, { variant: 'aim' }, 'running')
  if (experiment.status === 'failed') return h(Badge, { variant: 'muted' }, 'failed')
  return h(Badge, { variant: VERDICT_BADGE[experiment.verdict] || 'muted' }, experiment.verdict || 'inconclusive')
}

/** A ref and the width of the element it is on, kept current as the element resizes.
 *  Widgets lay themselves out by their own width, not the window's: the same widget
 *  is a narrow card on the overview and a full-width tab. */
export function useWidth() {
  // A callback ref, so an element that mounts after the first render (a list that
  // waits for its data) is still observed.
  const [node, setNode] = useState(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width))
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return [setNode, width]
}
