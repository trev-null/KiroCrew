/**
 * The Runners page's pool dialogs: create or edit a pool (how long a released
 * runner is kept, how it scales; who may use it is its compute groups', except
 * for the desktops' pool), and mint a token that adds runners
 * to it (an enrollment command) or lets an autoscaler read its demand.
 */
import { useEffect, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { CopyCommand } from '../../components/agentHarness/CopyCommand'
import ErrorNotice from '../../components/ErrorNotice'
import StatusNotice from '../../components/StatusNotice'
import Modal from '../../components/Modal'
import SegmentedControl from '../../components/SegmentedControl'
import { SettingsField, SettingsToggle } from '../../components/settings'
import { Btn, Input } from '../../components/ui'
import { LabelEditor } from './LabelEditor'
import { i18nT } from '../../i18n/t'
import { portalApi } from '../api'
import { errorText } from '../queries'
import { when } from '../time'
import type { NewPoolToken, Pool, PoolSettings, PoolTokenKind } from '../types'

interface PoolForm {
  name: string
  everyone: boolean
  holdMinutes: string
  holdMax: string
  holdsPerPerson: string
  scaleMin: string
  scaleMax: string
  spare: string
  labels: string[]
}

function formOf(pool: Pool | null): PoolForm {
  const s = pool?.settings
  return {
    name: pool?.name ?? '',
    everyone: s?.everyone ?? true,
    holdMinutes: String(s?.hold.minutes ?? 60),
    holdMax: String(s?.hold.max_minutes ?? 480),
    holdsPerPerson: String(s?.hold.per_person ?? 3),
    scaleMin: String(s?.autoscale.min ?? 0),
    scaleMax: String(s?.autoscale.max ?? 0),
    spare: String(s?.autoscale.spare ?? 0),
    labels: [...(s?.labels ?? [])],
  }
}

const whole = (v: string) => Math.max(0, Math.floor(Number(v) || 0))

/** The settings document to send: the pool's own, with this form's fields over it. */
function settingsOf(form: PoolForm, current: PoolSettings | undefined): Partial<PoolSettings> {
  const base: Partial<PoolSettings> = current ? { ...current } : {}
  return {
    ...base,
    everyone: form.everyone,
    labels: form.labels,
    hold: { minutes: whole(form.holdMinutes), max_minutes: whole(form.holdMax), per_person: whole(form.holdsPerPerson) },
    autoscale: {
      min: whole(form.scaleMin),
      max: whole(form.scaleMax),
      spare: whole(form.spare),
      slots_per_runner: current?.autoscale.slots_per_runner ?? 1,
    },
  }
}

function NumberField({ id, label, hint, value, onChange, min = 0 }: {
  id: string; label: string; hint?: string; value: string; onChange: (v: string) => void; min?: number
}) {
  return (
    <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={label} hint={hint} controlId={id}>
      <Input id={id} type="number" inputMode="numeric" min={min} value={value} onChange={e => onChange(e.target.value)} />
    </SettingsField>
  )
}

/** Create a pool (`pool` null) or edit one. */
export function PoolDialog({ open, pool, onClose, onSaved, suggestions = [] }: {
  open: boolean
  pool: Pool | null
  onClose: () => void
  onSaved: (pool: Pool) => void
  /** Labels in use elsewhere, for the label picker. */
  suggestions?: string[]
}) {
  const [form, setForm] = useState<PoolForm>(() => formOf(pool))
  useEffect(() => { if (open) setForm(formOf(pool)) }, [open, pool])
  const set = <K extends keyof PoolForm>(key: K) => (value: PoolForm[K]) => setForm(f => ({ ...f, [key]: value }))
  const save = useMutation({
    mutationFn: () => {
      const settings = settingsOf(form, pool?.settings)
      return pool
        ? portalApi.updatePool(pool.id, { name: form.name.trim(), settings })
        : portalApi.createPool(form.name.trim(), settings)
    },
    onSuccess: saved => { save.reset(); onSaved(saved) },
  })
  const close = () => { save.reset(); onClose() }
  const submit = (e?: FormEvent) => { e?.preventDefault(); if (form.name.trim()) save.mutate() }
  const autoscaled = whole(form.scaleMax) > 0

  return (
    <Modal
      deferInitialFocus
      open={open}
      onClose={close}
      title={pool ? i18nT('kiroCrewServer.pools.edit_title', { name: pool.name }) : i18nT('kiroCrewServer.pools.add')}
      maxWidth={560}
      guardAccidentalDismiss={!pool && form.name.trim() !== ''}
      footer={(
        <>
          <Btn onClick={close}>{i18nT('kiroCrewServer.common.cancel')}</Btn>
          <Btn primary busy={save.isPending} disabled={save.isPending || !form.name.trim()} onClick={() => submit()} data-testid="pool-save">
            {pool ? i18nT('kiroCrewServer.pools.save') : i18nT('kiroCrewServer.pools.create')}
          </Btn>
        </>
      )}
    >
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="pool-dialog">
        {/* No hand-off: the dialog holds the pool being filled in. */}
        <ErrorNotice message={save.isError ? errorText(save.error, i18nT('kiroCrewServer.pools.save_failed')) : null} noHandoffReason="unsaved pool form" />
        <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.name')} controlId="pcs-pool-name">
          <Input id="pcs-pool-name" value={form.name} onChange={e => set('name')(e.target.value)} maxLength={64} autoFocus={!pool} />
        </SettingsField>
        {/* Other pools are shared through compute groups; members' own desktops keep this rule. */}
        {pool?.desktop && (
          <SettingsToggle /* no-config-key: a Kiro Crew Server record, not a gateway config path */
            label={i18nT('kiroCrewServer.pools.everyone')}
            description={form.everyone ? undefined : i18nT('kiroCrewServer.pools.everyone_off')}
            checked={form.everyone}
            onChange={set('everyone')}
            anchor={false}
          />
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberField id="pcs-pool-hold" label={i18nT('kiroCrewServer.pools.hold_minutes')} hint={i18nT('kiroCrewServer.pools.hold_minutes_hint')} value={form.holdMinutes} onChange={set('holdMinutes')} />
          <NumberField id="pcs-pool-hold-max" label={i18nT('kiroCrewServer.pools.hold_max')} value={form.holdMax} onChange={set('holdMax')} />
          <NumberField id="pcs-pool-holds" label={i18nT('kiroCrewServer.pools.holds_per_person')} value={form.holdsPerPerson} onChange={set('holdsPerPerson')} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberField id="pcs-pool-min" label={i18nT('kiroCrewServer.pools.scale_min')} value={form.scaleMin} onChange={set('scaleMin')} />
          <NumberField id="pcs-pool-max" label={i18nT('kiroCrewServer.pools.scale_max')} hint={i18nT('kiroCrewServer.pools.scale_max_hint')} value={form.scaleMax} onChange={set('scaleMax')} />
          <NumberField id="pcs-pool-spare" label={i18nT('kiroCrewServer.pools.spare')} hint={i18nT('kiroCrewServer.pools.spare_hint')} value={form.spare} onChange={set('spare')} />
        </div>
        {!autoscaled && <StatusNotice tone="info" message={i18nT('kiroCrewServer.pools.fixed_notice')} />}
        <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.labels.own')} hint={i18nT('kiroCrewServer.labels.pool_field_hint')} controlId="pcs-pool-labels">
          <LabelEditor id="pcs-pool-labels" value={form.labels} onChange={set('labels')} suggestions={suggestions} />
        </SettingsField>
      </form>
    </Modal>
  )
}

/** How to start a runner: in Docker (the runner image), or with the CLI on a machine. */
export function RunnerCommands({ docker, cli }: { docker?: string; cli: string }) {
  return (
    <>
      {docker && (
        <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.runners.docker_command')} hint={i18nT('kiroCrewServer.runners.docker_command_hint')}>
          <CopyCommand><code className="whitespace-pre" data-testid="runner-docker-command">{docker}</code></CopyCommand>
        </SettingsField>
      )}
      <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.runners.cli_command')} hint={i18nT('kiroCrewServer.runners.cli_command_hint')}>
        <CopyCommand><code data-testid="runner-cli-command">{cli}</code></CopyCommand>
      </SettingsField>
    </>
  )
}

/** Mint an enrollment or scale token for `pool`; its secret shows once. */
export function TokenDialog({ pool, onClose, onCreated }: { pool: Pool | null; onClose: () => void; onCreated: () => void }) {
  const [kind, setKind] = useState<PoolTokenKind>('enroll')
  const [created, setCreated] = useState<NewPoolToken | null>(null)
  const mint = useMutation({
    mutationFn: () => portalApi.createPoolToken(pool!.id, { kind }),
    onSuccess: answer => { setCreated(answer); onCreated() },
  })
  const close = () => { setCreated(null); setKind('enroll'); mint.reset(); onClose() }

  return (
    <Modal
      open={pool !== null}
      onClose={close}
      title={pool ? i18nT('kiroCrewServer.pools.token_title', { name: pool.name }) : ''}
      maxWidth={600}
      footer={created
        ? <Btn primary onClick={close}>{i18nT('kiroCrewServer.common.done')}</Btn>
        : (
          <>
            <Btn onClick={close}>{i18nT('kiroCrewServer.common.cancel')}</Btn>
            <Btn primary busy={mint.isPending} onClick={() => mint.mutate()} data-testid="pool-token-create">{i18nT('kiroCrewServer.pools.token_create')}</Btn>
          </>
        )}
    >
      {created ? (
        <div className="flex flex-col gap-3" data-testid="pool-token-created">
          {created.command ? (
            <RunnerCommands docker={created.docker_command} cli={created.command} />
          ) : (
            <>
              <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.scale_url')} hint={i18nT('kiroCrewServer.pools.scale_url_hint')}>
                <CopyCommand><code>{created.scale_url ?? ''}</code></CopyCommand>
              </SettingsField>
              <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.secret')}>
                <CopyCommand><code>{created.secret}</code></CopyCommand>
              </SettingsField>
              {created.scaler_commands ? (
                <>
                  <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.scaler_ecs')}>
                    <CopyCommand><code>{created.scaler_commands.ecs}</code></CopyCommand>
                  </SettingsField>
                  <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.scaler_ec2')}>
                    <CopyCommand><code>{created.scaler_commands.ec2}</code></CopyCommand>
                  </SettingsField>
                </>
              ) : created.scaler_command && (
                <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.scaler_command')}>
                  <CopyCommand><code>{created.scaler_command}</code></CopyCommand>
                </SettingsField>
              )}
            </>
          )}
          <StatusNotice message={i18nT('kiroCrewServer.pools.secret_once', { when: when(created.token.expires_at) })} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <ErrorNotice message={mint.isError ? errorText(mint.error, i18nT('kiroCrewServer.pools.token_failed')) : null} noHandoffReason="the portal runs no agent" />
          <SettingsField /* no-config-key: a Kiro Crew Server record, not a gateway config path */ label={i18nT('kiroCrewServer.pools.token_kind')} description={kind === 'enroll' ? i18nT('kiroCrewServer.pools.kind_enroll_hint') : i18nT('kiroCrewServer.pools.kind_scale_hint')}>
            <div className="flex">
              <SegmentedControl<PoolTokenKind>
                layoutId="pcs-pool-token-kind"
                collapse={false}
                value={kind}
                onChange={setKind}
                ariaLabel={i18nT('kiroCrewServer.pools.token_kind')}
                segments={[
                  { key: 'enroll', label: i18nT('kiroCrewServer.pools.kind_enroll') },
                  { key: 'scale', label: i18nT('kiroCrewServer.pools.kind_scale') },
                ]}
              />
            </div>
          </SettingsField>
        </div>
      )}
    </Modal>
  )
}
