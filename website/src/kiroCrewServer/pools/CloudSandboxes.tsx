/**
 * A pool's cloud sandboxes, inline on its panel: an E2B template and key that
 * start the pool's runners on demand, one lease per sandbox, each stopped when
 * its lease ends, an idle chat's kept suspended for some days first and its files
 * for some more. The key is write-only; the panel shows its last four characters, what runs now and what was stopped recently, and why.
 */
import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { Cloud } from 'lucide-react'
import { CopyCommand } from '../../components/agentHarness/CopyCommand'
import ErrorNotice from '../../components/ErrorNotice'
import StatusNotice from '../../components/StatusNotice'
import { SettingsField, SettingsToggle } from '../../components/settings'
import { Btn, Input, PanelSectionHeader } from '../../components/ui'
import { Badge } from '../Badge'
import { fmtNumber } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { portalApi } from '../api'
import { notify } from '../notify'
import { QK, errorText } from '../queries'
import { ago, when } from '../time'
import type { CloudStopReason, Pool, PoolCloud, PoolCloudChange } from '../types'

const DEFAULT_API = 'https://api.e2b.app'
const DOMAIN_EXAMPLE = 'e2b.app'
const LOOPBACK_EXAMPLE = '127.0.0.1'

interface CloudForm {
  template: string
  apiKey: string
  apiUrl: string
  domain: string
  connectTo: string
  lifetime: string
  suspendDays: string
  suspendPerPerson: string
  snapshotDays: string
  cpu: string
  memory: string
}

function formOf(cloud: PoolCloud | null): CloudForm {
  return {
    template: cloud?.template ?? '',
    apiKey: '',
    apiUrl: cloud?.api_url ?? DEFAULT_API,
    domain: cloud?.sandbox_domain ?? '',
    connectTo: cloud?.connect_to ?? '',
    lifetime: String(cloud?.max_lifetime_minutes ?? 60),
    suspendDays: String(cloud?.suspend_days ?? 3),
    suspendPerPerson: String(cloud?.suspend_per_person ?? 3),
    snapshotDays: String(cloud?.snapshot_days ?? 14),
    cpu: String(cloud?.cpu_count ?? 0),
    memory: String(cloud?.memory_mb ?? 0),
  }
}

const whole = (v: string) => Math.max(0, Math.floor(Number(v) || 0))

function changeOf(form: CloudForm, enabled: boolean): PoolCloudChange {
  const change: PoolCloudChange = {
    provider: 'e2b',
    template: form.template.trim(),
    api_url: form.apiUrl.trim() || DEFAULT_API,
    sandbox_domain: form.domain.trim(),
    connect_to: form.connectTo.trim(),
    max_lifetime_minutes: whole(form.lifetime),
    suspend_days: whole(form.suspendDays),
    suspend_per_person: whole(form.suspendPerPerson),
    snapshot_days: whole(form.snapshotDays),
    cpu_count: whole(form.cpu),
    memory_mb: whole(form.memory),
    enabled,
  }
  if (form.apiKey.trim()) change.api_key = form.apiKey.trim()
  return change
}

function reasonText(reason: CloudStopReason): string {
  switch (reason) {
    case 'lifetime': return i18nT('kiroCrewServer.pools.cloud.reason_lifetime')
    case 'never_enrolled': return i18nT('kiroCrewServer.pools.cloud.reason_never_enrolled')
    case 'runner_revoked': return i18nT('kiroCrewServer.pools.cloud.reason_runner_revoked')
    case 'runner_gone': return i18nT('kiroCrewServer.pools.cloud.reason_runner_gone')
    case 'lease_ended': return i18nT('kiroCrewServer.pools.cloud.reason_lease_ended')
    case 'scale_in': return i18nT('kiroCrewServer.pools.cloud.reason_scale_in')
    case 'pool_removed': return i18nT('kiroCrewServer.pools.cloud.reason_pool_removed')
    case 'turned_off': return i18nT('kiroCrewServer.pools.cloud.reason_turned_off')
    default: return reason
  }
}

function NumberField({ id, label, hint, value, onChange }: { id: string; label: string; hint?: string; value: string; onChange: (v: string) => void }) {
  return (
    <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={label} hint={hint} controlId={id}>
      <Input id={id} type="number" inputMode="numeric" min={0} value={value} onChange={e => onChange(e.target.value)} />
    </SettingsField>
  )
}

export function CloudSandboxes({ pool }: { pool: Pool }) {
  const client = useQueryClient()
  const answer = useQuery({ queryKey: QK.poolCloud(pool.id), queryFn: () => portalApi.getPoolCloud(pool.id), refetchInterval: 15_000 })
  const cloud = answer.data?.cloud ?? null
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [form, setForm] = useState<CloudForm>(() => formOf(cloud))
  useEffect(() => { if (!editing) setForm(formOf(cloud)) }, [cloud, editing])
  const set = <K extends keyof CloudForm>(key: K) => (value: CloudForm[K]) => setForm(f => ({ ...f, [key]: value }))
  const refresh = () => {
    void client.invalidateQueries({ queryKey: QK.poolCloud(pool.id) })
    void client.invalidateQueries({ queryKey: QK.pools })
  }
  const save = useMutation({
    mutationFn: (change: PoolCloudChange) => portalApi.setPoolCloud(pool.id, change),
    onSuccess: saved => {
      client.setQueryData(QK.poolCloud(pool.id), saved)
      refresh()
      setEditing(false)
      notify(i18nT('kiroCrewServer.pools.cloud.saved'))
    },
  })
  const remove = useMutation({
    mutationFn: () => portalApi.deletePoolCloud(pool.id),
    onSuccess: () => { setRemoving(false); refresh(); notify(i18nT('kiroCrewServer.pools.cloud.removed')) },
  })
  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    if (form.template.trim()) save.mutate(changeOf(form, cloud?.enabled ?? true))
  }
  const toggle = (enabled: boolean) => { if (cloud) save.mutate({ ...changeOf(formOf(cloud), enabled) }) }
  const autoscaled = (pool.settings?.autoscale.max ?? 0) > 0
  const status = cloud?.status ?? null
  const failed = save.isError ? errorText(save.error, i18nT('kiroCrewServer.pools.cloud.save_failed'))
    : remove.isError ? errorText(remove.error, i18nT('kiroCrewServer.pools.cloud.save_failed')) : null

  return (
    <div className="flex flex-col gap-2" data-testid="pool-cloud">
      <PanelSectionHeader label={i18nT('kiroCrewServer.pools.cloud.title')} />
      {answer.isError && <ErrorNotice message={errorText(answer.error, i18nT('kiroCrewServer.pools.cloud.load_failed'))} noHandoffReason="the portal runs no agent" />}
      {/* No hand-off: the inline form holds the template and key being typed. */}
      <ErrorNotice message={failed} noHandoffReason="unsaved cloud sandbox form" />
      {/* One card: the summary and its edit form trade places inside it. */}
      {(cloud || editing) && (
        <motion.div layout className="rounded-lg border border-border px-3 py-2.5" data-testid="pool-cloud-card">
          {cloud && !editing && (
            <div className="flex flex-col gap-2" data-testid="pool-cloud-summary">
              <div className="flex flex-wrap items-center gap-2">
                <Cloud size={14} className={cloud.enabled ? 'text-accent' : 'text-muted'} aria-hidden="true" />
                <span className="text-[13px] font-medium text-text-strong">{i18nT('kiroCrewServer.pools.cloud.provider_e2b')}</span>
                <code className="truncate text-[12px] text-muted">{cloud.template}</code>
                <Badge variant="muted">{i18nT('kiroCrewServer.pools.cloud.one_lease')}</Badge>
                {!cloud.enabled && <Badge variant="muted">{i18nT('kiroCrewServer.pools.cloud.off')}</Badge>}
                <div className="ml-auto flex items-center gap-1.5 [&_button]:whitespace-nowrap">
                  <Btn onClick={() => setEditing(true)} data-testid="pool-cloud-edit">{i18nT('kiroCrewServer.pools.cloud.edit')}</Btn>
                  <Btn onClick={() => setRemoving(true)} data-testid="pool-cloud-remove">{i18nT('kiroCrewServer.pools.cloud.remove')}</Btn>
                </div>
              </div>
              {removing && (
                <div className="flex flex-wrap items-center gap-2" data-testid="pool-cloud-remove-confirm">
                  <span className="text-[12px] text-text-strong">{i18nT('kiroCrewServer.pools.cloud.remove_confirm')}</span>
                  <Btn danger busy={remove.isPending} onClick={() => remove.mutate()} data-testid="pool-cloud-remove-yes">{i18nT('kiroCrewServer.pools.cloud.remove')}</Btn>
                  <Btn onClick={() => setRemoving(false)}>{i18nT('kiroCrewServer.common.cancel')}</Btn>
                </div>
              )}
              <SettingsToggle /* no-config-key: a Kiro Crew Server record, not a gateway config path */
                label={i18nT('kiroCrewServer.pools.cloud.on')}
                checked={cloud.enabled}
                onChange={toggle}
                busy={save.isPending}
                anchor={false}
              />
              <div className="text-[12px] text-muted" title={status?.checked_at ? when(status.checked_at) : undefined}>
                {[
                  i18nT('kiroCrewServer.pools.cloud.key_saved', { hint: cloud.key_hint ?? '' }),
                  i18nT('kiroCrewServer.pools.cloud.lifetime_short', { n: fmtNumber(cloud.max_lifetime_minutes) }),
                  status ? i18nT('kiroCrewServer.pools.cloud.summary', { running: fmtNumber(status.running), booting: fmtNumber(status.booting), wanted: fmtNumber(status.wanted) }) : '',
                  status?.suspended ? i18nT('kiroCrewServer.pools.cloud.suspended', { n: fmtNumber(status.suspended) }) : '',
                ].filter(Boolean).join(' · ')}
              </div>
              {status?.error && <ErrorNotice message={status.error} noHandoffReason="the sandbox provider's answer, not an agent task" />}
              {cloud.enabled && !autoscaled && <StatusNotice tone="info" message={i18nT('kiroCrewServer.pools.cloud.not_autoscaled')} />}
              {status && status.recent_stops.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px] text-muted" aria-label={i18nT('kiroCrewServer.pools.cloud.stops')} data-testid="pool-cloud-stops">
                  {status.recent_stops.map(stop => (
                    <li key={`${stop.sandbox}-${stop.at}`} className="truncate">
                      <code>{stop.sandbox}</code>{' · '}{reasonText(stop.reason)}{' · '}{ago(stop.at)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {editing && (
            <form className="flex flex-col gap-3" onSubmit={submit} data-testid="pool-cloud-form">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.cloud.template')} controlId={`pcs-cloud-template-${pool.id}`}>
                  <Input id={`pcs-cloud-template-${pool.id}`} value={form.template} onChange={e => set('template')(e.target.value)} maxLength={128} placeholder="kirocrew-runner" autoFocus />
                </SettingsField>
                <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */
                  label={i18nT('kiroCrewServer.pools.cloud.api_key')}
                  hint={cloud?.key_set ? i18nT('kiroCrewServer.pools.cloud.api_key_keep', { hint: cloud.key_hint ?? '' }) : undefined}
                  controlId={`pcs-cloud-key-${pool.id}`}
                >
                  <Input id={`pcs-cloud-key-${pool.id}`} type="password" autoComplete="off" value={form.apiKey} onChange={e => set('apiKey')(e.target.value)} maxLength={512} />
                </SettingsField>
              </div>
              <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.cloud.api_url')} controlId={`pcs-cloud-url-${pool.id}`}>
                <Input id={`pcs-cloud-url-${pool.id}`} type="url" value={form.apiUrl} onChange={e => set('apiUrl')(e.target.value)} maxLength={256} />
              </SettingsField>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.cloud.sandbox_domain')} controlId={`pcs-cloud-domain-${pool.id}`}>
                  <Input id={`pcs-cloud-domain-${pool.id}`} value={form.domain} onChange={e => set('domain')(e.target.value)} placeholder={DOMAIN_EXAMPLE} maxLength={259} />
                </SettingsField>
                <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.cloud.connect_to')} controlId={`pcs-cloud-pin-${pool.id}`}>
                  <Input id={`pcs-cloud-pin-${pool.id}`} value={form.connectTo} onChange={e => set('connectTo')(e.target.value)} placeholder={LOOPBACK_EXAMPLE} maxLength={64} />
                </SettingsField>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <NumberField id={`pcs-cloud-life-${pool.id}`} label={i18nT('kiroCrewServer.pools.cloud.lifetime')} value={form.lifetime} onChange={set('lifetime')} />
                <NumberField id={`pcs-cloud-cpu-${pool.id}`} label={i18nT('kiroCrewServer.pools.cloud.cpu')} hint={i18nT('kiroCrewServer.pools.cloud.size_hint')} value={form.cpu} onChange={set('cpu')} />
                <NumberField id={`pcs-cloud-mem-${pool.id}`} label={i18nT('kiroCrewServer.pools.cloud.memory')} hint={i18nT('kiroCrewServer.pools.cloud.size_hint')} value={form.memory} onChange={set('memory')} />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <NumberField id={`pcs-cloud-suspend-${pool.id}`} label={i18nT('kiroCrewServer.pools.cloud.suspend_days')} hint={i18nT('kiroCrewServer.pools.cloud.suspend_days_hint')} value={form.suspendDays} onChange={set('suspendDays')} />
                <NumberField id={`pcs-cloud-suspend-each-${pool.id}`} label={i18nT('kiroCrewServer.pools.cloud.suspend_per_person')} hint={i18nT('kiroCrewServer.pools.cloud.suspend_per_person_hint')} value={form.suspendPerPerson} onChange={set('suspendPerPerson')} />
                <NumberField id={`pcs-cloud-snapshot-${pool.id}`} label={i18nT('kiroCrewServer.pools.cloud.snapshot_days')} hint={i18nT('kiroCrewServer.pools.cloud.snapshot_days_hint')} value={form.snapshotDays} onChange={set('snapshotDays')} />
              </div>
              {answer.data && (
                <details className="text-[12px]" data-testid="pool-cloud-template-help">
                  <summary className="cursor-pointer text-text-strong">{i18nT('kiroCrewServer.pools.cloud.build_template')}</summary>
                  <div className="mt-2 flex flex-col gap-2">
                    <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.cloud.template_file')}>
                      <CopyCommand><code className="whitespace-pre">{answer.data.template_file}</code></CopyCommand>
                    </SettingsField>
                    <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.cloud.build_command')}>
                      <CopyCommand><code>{answer.data.template_command}</code></CopyCommand>
                    </SettingsField>
                  </div>
                </details>
              )}
              <div className="flex justify-end gap-1.5">
                <Btn onClick={() => { save.reset(); setEditing(false) }}>{i18nT('kiroCrewServer.common.cancel')}</Btn>
                <Btn primary type="submit" busy={save.isPending} disabled={save.isPending || !form.template.trim() || (!cloud?.key_set && !form.apiKey.trim())} data-testid="pool-cloud-save">
                  {i18nT('kiroCrewServer.pools.cloud.save')}
                </Btn>
              </div>
            </form>
          )}
        </motion.div>
      )}
      {!cloud && !editing && answer.isSuccess && (
        <div className="flex">
          <Btn onClick={() => setEditing(true)} data-testid="pool-cloud-setup">
            <Cloud className="lucide-inline" aria-hidden="true" />{i18nT('kiroCrewServer.pools.cloud.setup')}
          </Btn>
        </div>
      )}
    </div>
  )
}
