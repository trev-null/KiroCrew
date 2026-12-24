// Project Pulse's "Ask history" tab: ask why or when something changed, and an
// agent searches the project's git history for the commit that answers it.
import { useCallback, useEffect, useState } from 'react'
import { useAppApi, useProjectSpace } from '@kirocrew/app-sdk'
import { Btn, Card, EmptyState, Input, Skeleton } from '@kirocrew/app-sdk/ui'
import { base, h, when } from './shared.mjs'

const POLL_MS = 5000

function useQuestions() {
  const api = useAppApi()
  const project = useProjectSpace()
  const [questions, setQuestions] = useState(null)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)
  const url = project ? base(project, 'questions') : null

  const load = useCallback(() => {
    if (!url) return
    api.get(url)
      .then((data) => { setQuestions(data.questions || []); setError('') })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
  }, [api, url])

  useEffect(() => { load() }, [load])
  const running = Boolean(questions && questions.some((q) => q.status === 'running'))
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [running, load])

  const ask = useCallback((question) => {
    if (!url || !project) return
    setAsking(true)
    api.post(url, { question, repos: project.repos.map((r) => r.path) })
      .catch((err) => setError(String(err && err.message ? err.message : err)))
      .finally(() => { setAsking(false); load() })
  }, [api, url, project, load])

  return { project, questions, error, running, asking, ask }
}

export default function AskHistory() {
  const { project, questions, error, running, asking, ask } = useQuestions()
  const [draft, setDraft] = useState('')
  if (!project) return h(EmptyState, { icon: '🔎', title: 'Open a project to ask about its history' })
  const submit = (event) => {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    ask(text)
    setDraft('')
  }
  return h('div', { className: 'flex flex-col gap-4' },
    h('form', { className: 'flex flex-wrap gap-2 items-center', onSubmit: submit },
      h(Input, {
        value: draft,
        onChange: (e) => setDraft(e.target.value),
        placeholder: 'Ask about the history, such as "When did upload retries break?"',
        maxLength: 500,
        'aria-label': 'Question about the project history',
        className: 'flex-1 min-w-48',
      }),
      h(Btn, { primary: true, type: 'submit', busy: asking, disabled: asking || running || !draft.trim() }, running ? 'Searching…' : 'Ask')),
    error ? h('p', { className: 'text-xs text-danger' }, error) : null,
    questions === null ? h(Skeleton, { className: 'h-24' }) : null,
    questions !== null && questions.length === 0
      ? h(EmptyState, { icon: '🔎', title: 'No questions yet', subtitle: 'An agent reads the git history to find when and why something changed. It never changes the repository.' })
      : null,
    (questions || []).map((q) => h(Card, { key: q.id, className: 'p-4 mb-0' },
      h('div', { className: 'flex items-start gap-2' },
        h('span', { className: 'text-sm font-medium text-text flex-1' }, q.question),
        h('span', { className: 'text-xs text-muted shrink-0' }, when(q.started))),
      q.status === 'running' ? h('p', { className: 'text-xs text-muted mt-2' }, 'Searching the history…') : null,
      q.status === 'failed' ? h('p', { className: 'text-xs text-danger mt-2' }, `Failed: ${q.error || 'unknown error'}`) : null,
      q.steps && q.steps.length
        ? h('ul', { className: 'mt-2 flex flex-col gap-0.5' }, q.steps.map((s, i) => h('li', { key: i, className: 'text-xs text-muted' }, `✓ ${s}`)))
        : null,
      q.answer ? h('p', { className: 'text-sm mt-2 whitespace-pre-wrap' }, q.answer) : null,
      q.commits && q.commits.length
        ? h('div', { className: 'flex gap-1.5 mt-2 flex-wrap' }, q.commits.map((c) => h('code', { key: c, className: 'text-[11px] font-mono rounded bg-bg-hover px-1.5 py-0.5' }, c)))
        : null)))
}
