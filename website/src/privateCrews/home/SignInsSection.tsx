/**
 * Agent sign-ins: what the server keeps, per harness, to sign in the agents
 * the person's chats run on its runners (`GET /api/v1/me/harness-profile`).
 * One row per harness the server names a sign-in for, then any it keeps one
 * for besides: the variables it holds (name and hint, never a value), *Add* or
 * *Replace* to type them, and *Remove*.
 */
import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Trash2 } from 'lucide-react'
import ErrorNotice from '../../components/ErrorNotice'
import { Btn, Input } from '../../components/ui'
import { Badge } from '../Badge'
import { CardSkeletons } from '../art'
import { acpBackendName } from '../../api/acpBackend'
import { fmtList } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { portalApi } from '../api'
import { notify } from '../notify'
import { QK, errorText } from '../queries'
import type { HarnessProfile, HarnessSignIn } from '../types'
import { RowCard, RowIcon, SectionTitle, TAP } from './parts'

function SignInRow({ harness, names, kept }: { harness: string; names: string[]; kept: HarnessSignIn | undefined }) {
  const client = useQueryClient()
  const formId = useId()
  const [typing, setTyping] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const name = acpBackendName({ id: harness })
  const refresh = () => void client.invalidateQueries({ queryKey: QK.harnessProfile })
  const save = useMutation({
    mutationFn: (env: Record<string, string>) => portalApi.setHarnessSignIn(harness, env),
    onSuccess: () => {
      setTyping(false)
      setValues({})
      refresh()
      notify(i18nT('privateCrews.home.sign_in_saved', { name }))
    },
  })
  const remove = useMutation({
    mutationFn: () => portalApi.removeHarnessSignIn(harness),
    onSuccess: () => {
      refresh()
      notify(i18nT('privateCrews.home.sign_in_removed', { name }))
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const env = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ''))
    if (Object.keys(env).length) save.mutate(env)
  }
  const busy = save.isPending || remove.isPending
  const failed = save.error ?? remove.error
  const shown = kept
    ? kept.variables.map(v => (v.hint ? i18nT('privateCrews.home.sign_in_hint', { name: v.name, hint: v.hint }) : v.name)).join(', ')
    : fmtList(names, { type: 'disjunction' })
  return (
    <div data-testid="sign-in-row" data-harness={harness}>
      <div className="flex flex-wrap items-center gap-3">
        <RowIcon live={!!kept}><KeyRound size={16} aria-hidden="true" /></RowIcon>
        <div className="min-w-0 flex-1 basis-[12rem]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-text-strong">{name}</span>
            <Badge variant={kept ? 'ok' : 'muted'} data-testid={kept ? 'sign-in-set' : 'sign-in-missing'}>
              {kept ? i18nT('privateCrews.home.sign_in_set') : i18nT('privateCrews.home.sign_in_not_set')}
            </Badge>
          </div>
          <div className="mt-0.5 truncate font-mono text-[11.5px] text-muted" title={shown}>{shown}</div>
        </div>
        {!typing && (
          <div className="ml-12 flex shrink-0 items-center gap-1.5 sm:ml-auto [&_button]:whitespace-nowrap">
            <Btn onClick={() => setTyping(true)} disabled={busy} className={TAP} data-testid="sign-in-enter">
              {kept ? i18nT('privateCrews.home.sign_in_replace') : i18nT('privateCrews.home.sign_in_add')}
            </Btn>
            {kept && (
              <Btn onClick={() => remove.mutate()} busy={remove.isPending} disabled={busy} className={TAP}
                aria-label={i18nT('privateCrews.home.sign_in_remove_named', { name })} data-testid="sign-in-remove">
                <Trash2 className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.home.sign_in_remove')}
              </Btn>
            )}
          </div>
        )}
      </div>
      {typing && (
        <form id={formId} onSubmit={submit} className="mt-3 space-y-2 sm:ml-12" data-testid="sign-in-form">
          {names.map(n => (
            <label key={n} className="block font-mono text-[12px] text-muted">
              {n}
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={values[n] ?? ''}
                onChange={e => setValues(v => ({ ...v, [n]: e.target.value }))}
                className="mt-1 block w-full max-w-md"
                data-testid="sign-in-value"
              />
            </label>
          ))}
          <div className="flex gap-2">
            <Btn primary type="submit" busy={save.isPending} disabled={busy || !Object.values(values).some(v => v.trim())} data-testid="sign-in-save">
              {i18nT('privateCrews.home.sign_in_save')}
            </Btn>
            <Btn type="button" onClick={() => { setTyping(false); setValues({}) }}>{i18nT('privateCrews.common.cancel')}</Btn>
          </div>
        </form>
      )}
      {/* No hand-off: a typed sign-in is a draft the hand-off would leave. */}
      {failed && <ErrorNotice variant="inline" className="mt-2" message={errorText(failed, i18nT('privateCrews.home.sign_in_failed'))} testId="sign-in-error" noHandoffReason="the portal runs no agent" />}
    </div>
  )
}

/** The rows: every harness the server names a sign-in for, then any it keeps one for besides. */
export function signInRows(profile: HarnessProfile): { harness: string; names: string[] }[] {
  const rows = Object.entries(profile.suggested).map(([harness, names]) => ({ harness, names }))
  for (const kept of profile.harnesses) {
    if (!(kept.harness in profile.suggested)) rows.push({ harness: kept.harness, names: kept.variables.map(v => v.name) })
  }
  return rows
}

export function SignInsSection() {
  const profile = useQuery({ queryKey: QK.harnessProfile, queryFn: portalApi.harnessProfile })
  const data = profile.data
  const rows = data ? signInRows(data) : []
  return (
    <section data-testid="home-sign-ins">
      <SectionTitle label={i18nT('privateCrews.home.sign_ins')} count={data ? data.harnesses.length : undefined} />
      {profile.isPending ? <CardSkeletons count={1} /> : profile.isError || !data ? (
        <ErrorNotice message={errorText(profile.error, i18nT('privateCrews.home.sign_ins_failed'))} noHandoffReason="the portal runs no agent" />
      ) : (
        <RowCard>
          {rows.map(r => <SignInRow key={r.harness} harness={r.harness} names={r.names} kept={data.harnesses.find(h => h.harness === r.harness)} />)}
        </RowCard>
      )}
    </section>
  )
}
