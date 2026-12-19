// Project Pulse widgets: one shared read of the project's git history, and the
// small pieces every card draws (agent chips, diff bars, relative times).
//
// Hand-written ES modules, so the app installs without a build step. React, the
// SDK and its UI kit come from the host's import map.
import React, { useCallback, useEffect, useState } from 'react'
import { useAppApi, useProjectSpace, fmtRelative, fmtNumber } from '@kirocrew/app-sdk'

export const h = React.createElement
const REFRESH_MS = 60000
// Each agent keeps one colour on every card; people are drawn neutral.
const AGENT_TONE = {
  Claude: { bar: 'bg-accent', chip: 'bg-accent/15 text-accent' },
  Kiro: { bar: 'bg-info', chip: 'bg-info/15 text-info' },
  Codex: { bar: 'bg-ok', chip: 'bg-ok/10 text-ok' },
}
const OTHER_AGENT = { bar: 'bg-warn', chip: 'bg-warn/10 text-warn' }
const PERSON = { bar: 'bg-bg-hover', chip: 'bg-bg-hover text-muted' }

export function toneOf(agent) {
  return agent ? AGENT_TONE[agent] || OTHER_AGENT : PERSON
}

export function base(project, path) {
  return `/api/apps/project-pulse/projects/${encodeURIComponent(project.id)}/${path}`
}

/** The project's checkpoints, attribution and trails, read again every minute. */
export function usePulse() {
  const api = useAppApi()
  const project = useProjectSpace()
  const [pulse, setPulse] = useState(null)
  const [error, setError] = useState('')
  const repos = project ? project.repos.map((r) => r.path) : []
  const key = repos.join('\n')

  const load = useCallback(() => {
    if (!project || !repos.length) return
    api.post(base(project, 'pulse'), { repos })
      .then((data) => { if (data.ok) { setPulse(data); setError('') } else setError(data.error || 'Could not read the history') })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
  }, [api, project && project.id, key]) // `key` stands for `repos`

  useEffect(() => {
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])

  return { project, pulse, error }
}

export function when(seconds) {
  return typeof seconds === 'number' && seconds > 0 ? fmtRelative(new Date(seconds * 1000)) : ''
}

export function num(n) {
  return fmtNumber(n || 0)
}

export function AgentChip({ agent, author }) {
  const label = agent || author || 'Person'
  return h('span', {
    className: `inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium shrink-0 ${toneOf(agent).chip}`,
    title: agent ? `Written with ${agent}` : `Written by ${label}`,
  }, label)
}

/** `+12 −3` with a five-box bar in the proportion GitHub uses. */
export function DiffStat({ added, removed }) {
  const total = (added || 0) + (removed || 0)
  const green = total ? Math.round((5 * added) / total) : 0
  const boxes = Array.from({ length: 5 }, (_, i) => h('span', {
    key: i,
    className: `inline-block w-1.5 h-1.5 rounded-[1px] ${!total ? 'bg-bg-hover' : i < green ? 'bg-ok' : 'bg-danger'}`,
  }))
  return h('span', { className: 'inline-flex items-center gap-1.5 text-[11px] font-mono shrink-0' },
    h('span', { className: 'text-ok' }, `+${num(added)}`),
    h('span', { className: 'text-danger' }, `−${num(removed)}`),
    h('span', { className: 'inline-flex gap-px' }, boxes))
}

export function Problem({ pulse, error }) {
  const broken = pulse ? pulse.repos.filter((r) => !r.ok) : []
  if (!error && !broken.length) return null
  return h('p', { className: 'text-xs text-danger' },
    error || broken.map((r) => `${r.name}: ${r.error}`).join(' · '))
}
