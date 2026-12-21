/**
 * The harness sign-ins a private server keeps for the person, set from this computer.
 *
 * A chat placed on one of the server's runner pools runs its agent on the
 * runner, signed in with what the person keeps on that server for the chat's
 * harness. One row per harness the server knows a sign-in for: the variables it
 * holds (name and hint, never a value), *Use this computer's* when this
 * computer has the values, *Enter* to type them, and *Remove*.
 *
 * Shown on each server's card in Settings → Private servers and as the connect
 * dialog's last step. Routes: `handlers/private_server_harness_profile.py`.
 */
import { useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Laptop, Trash2 } from 'lucide-react'
import { api, type PrivateServerHarnessProfile, type PrivateServerHarnessSignIn } from '../api/client'
import { acpBackendName } from '../api/acpBackend'
import { privateServerErrorCode, privateServerRefusalText } from '../hooks/usePrivateServers'
import ErrorNotice from './ErrorNotice'
import { Badge, Btn, Input, PanelSectionHeader } from './ui'

export const harnessProfileKey = (serverId: string) => ['private-servers', serverId, 'harness-profile'] as const

function HarnessRow({ serverId, harness, names, kept, local }: {
  serverId: string
  harness: string
  names: string[]
  kept: PrivateServerHarnessSignIn | undefined
  local: string[]
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [typing, setTyping] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const refresh = () => void queryClient.invalidateQueries({ queryKey: harnessProfileKey(serverId) })
  const save = useMutation({
    mutationFn: (body: { env: Record<string, string> } | { fromThisComputer: true }) =>
      api.privateServerSetHarnessSignIn(serverId, harness, body),
    onSuccess: () => { setTyping(false); setValues({}); refresh() },
  })
  const remove = useMutation({
    mutationFn: () => api.privateServerRemoveHarnessSignIn(serverId, harness),
    onSuccess: refresh,
  })
  const failed = save.error ?? remove.error
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const env = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ''))
    if (Object.keys(env).length) save.mutate({ env })
  }
  const busy = save.isPending || remove.isPending
  const name = acpBackendName({ id: harness })
  return (
    <li className="py-2" data-testid="harness-sign-in-row" data-harness={harness}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-text-strong min-w-0 flex-1 basis-[8rem]">{name}</span>
        {kept ? (
          <Badge variant="ok" className="text-[12px] px-1.5 py-0" data-testid="harness-sign-in-kept">
            {kept.variables.map(v => (v.hint ? t('components.privateServers.harness_kept_hint', { name: v.name, hint: v.hint }) : v.name)).join(', ')}
          </Badge>
        ) : (
          <Badge variant="muted" className="text-[12px] px-1.5 py-0" data-testid="harness-sign-in-missing">
            {t('components.privateServers.harness_not_set')}
          </Badge>
        )}
        <div className="flex items-center gap-2 ml-auto">
          {local.length > 0 && (
            <Btn onClick={() => save.mutate({ fromThisComputer: true })} busy={save.isPending} disabled={busy} data-testid="harness-sign-in-local">
              <Laptop className="lucide-inline" /> {t('components.privateServers.harness_use_local')}
            </Btn>
          )}
          {!typing && (
            <Btn onClick={() => setTyping(true)} disabled={busy} data-testid="harness-sign-in-enter">
              <KeyRound className="lucide-inline" /> {t('components.privateServers.harness_enter')}
            </Btn>
          )}
          {kept && (
            <Btn onClick={() => remove.mutate()} busy={remove.isPending} disabled={busy} aria-label={t('components.privateServers.harness_remove_label', { name })} data-testid="harness-sign-in-remove">
              <Trash2 className="lucide-inline" /> {t('components.privateServers.harness_remove')}
            </Btn>
          )}
        </div>
      </div>
      {typing && (
        <form id={formId} onSubmit={submit} className="mt-2 space-y-2" data-testid="harness-sign-in-form">
          {names.map(n => (
            <label key={n} className="block text-[12px] text-muted">
              {n}
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={values[n] ?? ''}
                onChange={e => setValues(v => ({ ...v, [n]: e.target.value }))}
                className="mt-1 block w-full max-w-md"
                data-testid="harness-sign-in-value"
              />
            </label>
          ))}
          <div className="flex justify-end gap-2">
            <Btn type="button" onClick={() => { setTyping(false); setValues({}) }}>{t('components.privateServers.cancel')}</Btn>
            <Btn primary type="submit" busy={save.isPending} disabled={busy || !Object.values(values).some(v => v.trim())} data-testid="harness-sign-in-save">
              {t('components.privateServers.harness_save')}
            </Btn>
          </div>
        </form>
      )}
      {/* No hand-off: a typed sign-in is a draft the hand-off would leave. */}
      {failed && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(failed))} testId="harness-sign-in-error" />}
    </li>
  )
}

/** The rows, in the server's order: every harness it names a sign-in for, then any it keeps one for besides. */
function rowsOf(profile: PrivateServerHarnessProfile): { harness: string; names: string[] }[] {
  const rows = Object.entries(profile.suggested).map(([harness, names]) => ({ harness, names }))
  for (const kept of profile.harnesses) {
    if (!(kept.harness in profile.suggested)) rows.push({ harness: kept.harness, names: kept.variables.map(v => v.name) })
  }
  return rows
}

export default function PrivateServerHarnessSignIns({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation()
  const profile = useQuery({
    queryKey: harnessProfileKey(serverId),
    queryFn: () => api.privateServerHarnessProfile(serverId),
  })
  if (profile.isLoading) return null
  if (profile.isError || !profile.data) {
    // askAgent on: nothing here is a draft.
    return <ErrorNotice variant="inline" impact="partial" message={privateServerRefusalText(privateServerErrorCode(profile.error))} testId="harness-sign-ins-failed" askAgent />
  }
  const data = profile.data
  const rows = rowsOf(data)
  if (rows.length === 0) return null
  return (
    <section aria-label={t('components.privateServers.harness_heading', { name: serverName })} data-testid="harness-sign-ins">
      <PanelSectionHeader label={t('components.privateServers.harness_heading', { name: serverName })} />
      <ul className="divide-y divide-border">
        {rows.map(r => (
          <HarnessRow
            key={r.harness}
            serverId={serverId}
            harness={r.harness}
            names={r.names}
            kept={data.harnesses.find(h => h.harness === r.harness)}
            local={data.onThisComputer[r.harness] ?? []}
          />
        ))}
      </ul>
    </section>
  )
}
