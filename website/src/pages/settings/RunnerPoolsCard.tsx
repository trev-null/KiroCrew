import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Layers, Pencil, Plus, Trash2, X } from 'lucide-react'

import {
  api,
  type RunnerPlan,
  type RunnerPool,
  type RunnerProfile,
  type RunnerRule,
  type RunnersOverview,
  type RunnerStrategy,
} from '../../api/client'
import ErrorNotice from '../../components/ErrorNotice'
import InfoTip from '../../components/InfoTip'
import Modal from '../../components/Modal'
import { useConfirm } from '../../components/ConfirmDialog'
import SimpleSelect from '../../components/SimpleSelect'
import { Badge, Btn, Checkbox, Input, PanelSectionHeader } from '../../components/ui'
import { useSharedCrewCapabilities, useSharedCrewPeople } from '../../hooks/sharedCrew/useSharedCrew'
import { isUnknownPrincipal, principalName, sharedCrewPreviewOn } from '../../api/sharedCrewUi'
import { fmtDuration, fmtList, fmtNumber } from '../../i18n/format'

/** Mirrors STRATEGIES in runner_pools/catalog.py. */
const STRATEGIES: RunnerStrategy[] = ['least_loaded', 'first_free', 'round_robin', 'weighted']
const RUNNERS_QUERY_KEY = ['runners'] as const
/** Live load moves as chats start and end elsewhere. */
const RUNNERS_POLL_MS = 15_000

type ProfileDraft = Omit<RunnerProfile, 'owner' | 'mine'> & { shared: boolean; isNew: boolean }
/** A pool being edited; `isNew` until it is saved, so a saved pool's ID (which
 *  runner profiles' rules name) cannot be changed by accident. */
type PoolDraft = RunnerPool & { isNew?: boolean }

/** An ID the catalog accepts (`_ID_RE` in runner_pools/catalog.py) from a name,
 *  so a new pool or profile needs no ID typed by hand. */
export function idFromName(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
}

/** The fields `PUT /api/runners/pools` takes, without the live load. */
function poolBody(p: RunnerPool) {
  return {
    id: p.id, name: p.name, description: p.description, max_per_person: p.max_per_person, members: p.members,
    runners: p.runners.map(r => ({ profile: r.profile, capacity: r.capacity, weight: r.weight })),
  }
}

/** A small caption over a field, so a filled-in field still says what it is. */
function Field({ label, children, grow }: { label: string; children: ReactNode; grow?: boolean }) {
  // `basis` keeps a field readable when the row wraps on a phone: it takes the
  // whole line there instead of shrinking to a few pixels.
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-xs text-muted ${grow ? 'flex-[2_1_14rem]' : 'flex-[1_1_10rem]'}`}>
      {label}
      {children}
    </label>
  )
}

/** People this Crew knows (a Shared Crew's People list), id -> display name. Empty
 *  on a personal Crew, where every runner use is the owner's. */
function usePeopleNames(): Map<string, string> {
  const { capabilities } = useSharedCrewCapabilities()
  const people = useSharedCrewPeople(sharedCrewPreviewOn(capabilities)).data?.people
  const names = new Map<string, string>()
  for (const row of people ?? []) {
    if (isUnknownPrincipal(row.principal)) continue
    const name = (row.member?.alias || principalName(row.principal)).trim()
    if (name) names.set(row.principal.id, name)
  }
  return names
}

/** A pool's member list: chips of names and a picker of the people not yet in
 *  it. Without a People list (a personal Crew) it is a comma-separated ID field. */
function MembersField({ members, names, onChange }: {
  members: string[]
  names: Map<string, string>
  onChange: (members: string[]) => void
}) {
  const { t } = useTranslation()
  if (names.size === 0) {
    return (
      <Input
        placeholder={t('sessionEnvironments.runners.everyone')}
        value={members.join(', ')}
        onChange={e => onChange(e.target.value.split(',').map(m => m.trim()).filter(Boolean))}
      />
    )
  }
  const addable = [...names.keys()].filter(id => !members.includes(id))
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1.5">
      {members.length === 0 && <span className="text-sm text-muted">{t('sessionEnvironments.runners.everyone')}</span>}
      {members.map(id => (
        <span key={id} className="inline-flex items-center gap-1 rounded-full bg-bg-hover px-2 py-0.5 text-sm text-text">
          {names.get(id) ?? id}
          <button
            type="button"
            className="inline-flex text-muted hover:text-text"
            aria-label={t('sessionEnvironments.runners.removeMember', { name: names.get(id) ?? id })}
            onClick={() => onChange(members.filter(m => m !== id))}
          >
            <X size={12} aria-hidden />
          </button>
        </span>
      ))}
      {addable.length > 0 && (
        <SimpleSelect
          aria-label={t('sessionEnvironments.runners.addMember')}
          options={addable}
          optionLabels={addable.map(id => names.get(id) ?? id)}
          value=""
          triggerFallback={t('sessionEnvironments.runners.addMember')}
          onChange={id => id && onChange([...members, id])}
        />
      )}
    </div>
  )
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function strategyLabel(t: (key: string) => string, strategy: RunnerStrategy): string {
  switch (strategy) {
    case 'first_free': return t('sessionEnvironments.runners.strategy.first_free')
    case 'round_robin': return t('sessionEnvironments.runners.strategy.round_robin')
    case 'weighted': return t('sessionEnvironments.runners.strategy.weighted')
    default: return t('sessionEnvironments.runners.strategy.least_loaded')
  }
}

function LoadBar({ load, capacity }: { load: number; capacity: number }) {
  const { t } = useTranslation()
  const ratio = capacity > 0 ? Math.min(1, load / capacity) : 0
  return (
    <div className="flex items-center gap-2 text-sm text-muted" data-testid="runner-load">
      <div className="h-1.5 w-24 overflow-hidden rounded bg-bg-hover" aria-hidden="true">
        <div className="h-full bg-accent" style={{ width: `${Math.round(ratio * 100)}%` }} />
      </div>
      <span>{t('sessionEnvironments.runners.load', { load: fmtNumber(load), capacity: fmtNumber(capacity) })}</span>
    </div>
  )
}

function PlanSteps({ plan }: { plan: RunnerPlan }) {
  const { t } = useTranslation()
  return (
    <ol className="mt-2 space-y-1 text-sm" data-testid="runner-plan">
      {plan.steps.map(step => {
        const values = { rule: fmtNumber(step.rule + 1), pool: step.pool, runner: step.runner }
        let text: string
        switch (step.outcome) {
          case 'placed': text = t('sessionEnvironments.runners.outcome.placed', values); break
          case 'pool_missing': text = t('sessionEnvironments.runners.outcome.pool_missing', values); break
          case 'not_member': text = t('sessionEnvironments.runners.outcome.not_member', values); break
          case 'person_cap': text = t('sessionEnvironments.runners.outcome.person_cap', values); break
          case 'spill': text = t('sessionEnvironments.runners.outcome.spill', values); break
          case 'no_environment': text = t('sessionEnvironments.runners.outcome.no_environment', values); break
          default: text = t('sessionEnvironments.runners.outcome.pool_full', values)
        }
        return <li key={step.rule}>{text}</li>
      })}
      {!plan.placed && <li className="text-danger">{t('sessionEnvironments.runners.outcome.none')}</li>}
    </ol>
  )
}

/** A short hint per balancing strategy, shown beside its name in the picker. */
function strategyHint(t: (key: string) => string, strategy: RunnerStrategy): string {
  switch (strategy) {
    case 'first_free': return t('sessionEnvironments.runners.strategyHint.first_free')
    case 'round_robin': return t('sessionEnvironments.runners.strategyHint.round_robin')
    case 'weighted': return t('sessionEnvironments.runners.strategyHint.weighted')
    default: return t('sessionEnvironments.runners.strategyHint.least_loaded')
  }
}

/** A wait in seconds as minutes and seconds (`2 min`). */
function waitText(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes && rest) return fmtDuration([[minutes, 'minute'], [rest, 'second']])
  return minutes ? fmtDuration([[minutes, 'minute']]) : fmtDuration([[rest, 'second']])
}

/**
 * A profile's fallback chain, one step per group and then what happens when every
 * group is busy: "Team until 75% full › Burst › Wait up to 2 min".
 */
export function chainSteps(t: (key: string, values?: Record<string, string>) => string, profile: Pick<RunnerProfile, 'rules' | 'when_full' | 'wait_secs'>, groupName: (id: string) => string): string[] {
  if (profile.rules.length === 0) return [t('sessionEnvironments.runners.chain.empty')]
  const steps = profile.rules.map(rule => (rule.spill_at < 100
    ? t('sessionEnvironments.runners.chain.step_until', { group: groupName(rule.pool), percent: fmtNumber(rule.spill_at) })
    : groupName(rule.pool)))
  steps.push(profile.when_full === 'wait'
    ? t('sessionEnvironments.runners.chain.else_wait', { time: waitText(profile.wait_secs) })
    : t('sessionEnvironments.runners.chain.else_refuse'))
  return steps
}

/** The chain drawn as one line of steps, each leading to the next. */
function Chain({ steps, testId, className = '' }: { steps: string[]; testId: string; className?: string }) {
  const { t } = useTranslation()
  return (
    <ol className={`m-0 flex list-none flex-wrap items-center gap-1 p-0 text-[13px] text-text ${className}`} aria-label={t('sessionEnvironments.runners.chain.label')} data-testid={testId}>
      {steps.map((step, i) => (
        <li key={i} className="inline-flex items-center gap-1">
          {i > 0 && <ChevronRight size={13} className="text-muted" aria-hidden="true" />}
          {step}
        </li>
      ))}
    </ol>
  )
}

/** The ID of a new group or profile follows its name; this shows it for anyone who
 *  must set it by hand, and shows a saved one read-only. */
function AdvancedId({ label, value, locked, onChange }: { label: string; value: string; locked: boolean; onChange: (id: string) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-2">
      <Btn type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} data-testid="runner-advanced">
        <ChevronRight size={14} className={`lucide-inline transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        {t('sessionEnvironments.runners.advanced')}
      </Btn>
      {open && (
        <Field label={label}>
          <Input value={value} disabled={locked} onChange={e => onChange(e.target.value)} />
        </Field>
      )}
    </div>
  )
}

/** One group, read-only: its live load, its environments and who may use it. */
function GroupCard({ pool, names, onEdit }: { pool: RunnerPool; names: Map<string, string>; onEdit: () => void }) {
  const { t } = useTranslation()
  const members = pool.members.length === 0
    ? t('sessionEnvironments.runners.everyone')
    : fmtList(pool.members.map(id => names.get(id) ?? id))
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3" data-testid="runner-pool">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate text-[14px] font-semibold text-text-strong">{pool.name || pool.id}</span>
        <LoadBar load={pool.load ?? 0} capacity={pool.capacity ?? 0} />
        <Btn className="ml-auto" onClick={onEdit} aria-label={t('sessionEnvironments.runners.editNamed', { name: pool.name || pool.id })} data-testid="runner-pool-edit">
          <Pencil size={14} className="lucide-inline" aria-hidden="true" />{t('sessionEnvironments.runners.edit')}
        </Btn>
      </div>
      <p className="m-0 text-[13px] text-muted">
        {t('sessionEnvironments.runners.groupSummary', {
          members,
          limit: pool.max_per_person ? fmtNumber(pool.max_per_person) : t('sessionEnvironments.runners.noLimit'),
        })}
      </p>
      {pool.runners.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {pool.runners.map(runner => (
            <li key={runner.profile} className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[12px] text-text" data-testid="runner-row">
              {runner.profile}
              <span className="text-muted">{t('sessionEnvironments.runners.load', { load: fmtNumber(runner.load ?? 0), capacity: fmtNumber(runner.capacity) })}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Adds or edits one group. The catalog saves every group at once, so Save sends
 *  the saved list with this group put in. */
function GroupDialog({ overview, index, names, onClose, onSaved }: {
  overview: RunnersOverview
  /** The group being edited, or null for a new one. */
  index: number | null
  names: Map<string, string>
  onClose: () => void
  onSaved: (o: RunnersOverview) => void
}) {
  const { t } = useTranslation()
  const saved = overview.pools ?? []
  const isNew = index === null
  const [draft, setDraft] = useState<PoolDraft>(() => (index === null
    ? { id: '', name: '', description: '', runners: [], max_per_person: 0, members: [], isNew: true }
    : saved[index]))
  const { confirm, confirmDialog } = useConfirm()
  const environments = (overview.environments ?? []).map(e => e.id)
  const providerOf = new Map((overview.environments ?? []).map(e => [e.id, e.provider]))
  // Weight matters only to a rule that balances a group by weight; hide it otherwise.
  const weighted = (overview.profiles ?? []).some(p => p.rules.some(r => r.pool === draft.id && r.strategy === 'weighted'))
  const write = useMutation({
    mutationFn: (pools: RunnerPool[]) => api.saveRunnerPools(pools.map(poolBody), overview.default_profile ?? ''),
    onSuccess: next => { onSaved(next); onClose() },
  })
  const update = (change: Partial<PoolDraft>) => setDraft(d => ({ ...d, ...change }))
  const save = () => write.mutate(isNew ? [...saved, draft] : saved.map((p, i) => (i === index ? draft : p)))
  const remove = async () => {
    const ok = await confirm({
      title: t('sessionEnvironments.runners.removeGroupTitle', { name: draft.name || draft.id }),
      body: t('sessionEnvironments.runners.removeGroupBody'),
      confirmLabel: t('sessionEnvironments.runners.removePool'),
      danger: true,
    })
    if (ok) write.mutate(saved.filter((_, i) => i !== index))
  }
  return (
    <Modal
      open
      onClose={onClose}
      guardAccidentalDismiss
      title={isNew ? t('sessionEnvironments.runners.addPool') : t('sessionEnvironments.runners.editNamed', { name: draft.name || draft.id })}
      footer={(
        <>
          {!isNew && <Btn danger className="mr-auto" onClick={() => { void remove() }}>{t('sessionEnvironments.runners.removePool')}</Btn>}
          <Btn onClick={onClose}>{t('sessionEnvironments.runners.cancel')}</Btn>
          <Btn primary busy={write.isPending} disabled={!draft.id || !draft.name.trim()} onClick={save} data-testid="runner-pool-save">{t('sessionEnvironments.runners.save')}</Btn>
        </>
      )}
    >
      <div className="space-y-3" data-testid="runner-pool-dialog">
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('sessionEnvironments.runners.name')}>
            <Input
              value={draft.name}
              onChange={e => update({
                name: e.target.value,
                // A new group's ID follows its name until the ID is typed by hand.
                ...(draft.isNew && draft.id === idFromName(draft.name) ? { id: idFromName(e.target.value) } : {}),
              })}
            />
          </Field>
          <Field label={t('sessionEnvironments.runners.maxPerPerson')}>
            <Input type="number" min={0} className="w-28" placeholder={t('sessionEnvironments.runners.noLimit')} value={draft.max_per_person || ''} onChange={e => update({ max_per_person: Math.max(0, Number(e.target.value) || 0) })} />
          </Field>
        </div>
        <Field label={t('sessionEnvironments.runners.members')} grow>
          <MembersField members={draft.members} names={names} onChange={members => update({ members })} />
        </Field>
        <PanelSectionHeader label={t('sessionEnvironments.runners.environments')} count={draft.runners.length} />
        {draft.runners.map((runner, r) => {
          const setRunner = (change: Partial<typeof runner>) =>
            update({ runners: draft.runners.map((x, i) => (i === r ? { ...x, ...change } : x)) })
          // A runner whose environment was removed still shows its saved ID.
          const options = environments.includes(runner.profile) || !runner.profile ? environments : [runner.profile, ...environments]
          return (
            <div key={r} className="flex flex-wrap items-center gap-2 border-l-2 border-border pl-3" data-testid="runner-row-edit">
              <SimpleSelect
                aria-label={t('sessionEnvironments.runners.environment')}
                options={options}
                optionNotes={options.map(id => providerOf.get(id))}
                value={runner.profile}
                onChange={profile => setRunner({ profile })}
              />
              <label className="flex items-center gap-1 text-sm">
                {t('sessionEnvironments.runners.capacity')}
                <Input type="number" min={1} className="w-16" value={runner.capacity} onChange={e => setRunner({ capacity: Math.max(1, Number(e.target.value) || 1) })} />
              </label>
              {(weighted || runner.weight !== 1) && (
                <label className="flex items-center gap-1 text-sm">
                  {t('sessionEnvironments.runners.weight')}
                  <Input type="number" min={1} className="w-16" value={runner.weight} onChange={e => setRunner({ weight: Math.max(1, Number(e.target.value) || 1) })} />
                </label>
              )}
              <Btn className="ml-auto" onClick={() => update({ runners: draft.runners.filter((_, i) => i !== r) })}>
                <Trash2 size={14} className="lucide-inline" aria-hidden="true" />{t('sessionEnvironments.runners.removeRunner')}
              </Btn>
            </div>
          )
        })}
        {environments.length === 0
          ? <p className="text-sm text-muted">{t('sessionEnvironments.runners.noEnvironments')}</p>
          : (
            <Btn onClick={() => update({ runners: [...draft.runners, { profile: environments.find(e => !draft.runners.some(r => r.profile === e)) ?? environments[0], capacity: 1, weight: 1 }] })}>
              <Plus size={14} className="lucide-inline" /> {t('sessionEnvironments.runners.addRunner')}
            </Btn>
          )}
        <AdvancedId label={t('sessionEnvironments.runners.poolId')} value={draft.id} locked={!draft.isNew} onChange={id => update({ id })} />
        {/* No hand-off: the unsaved group in this dialog would be lost. */}
        {write.error && <ErrorNotice message={errorText(write.error)} />}
      </div>
      {confirmDialog}
    </Modal>
  )
}

function toDraft(profile: RunnerProfile): ProfileDraft {
  return {
    id: profile.id, name: profile.name, description: profile.description, rules: profile.rules,
    when_full: profile.when_full, wait_secs: profile.wait_secs, shared: !profile.owner, isNew: false,
  }
}

/** One profile, read-only: its fallback chain as a sentence and a placement preview. */
function ProfileCard({ profile, groupName, onEdit }: { profile: RunnerProfile; groupName: (id: string) => string; onEdit: () => void }) {
  const { t } = useTranslation()
  const [plan, setPlan] = useState<RunnerPlan | null>(null)
  const preview = useMutation({ mutationFn: () => api.runnerPlan(profile.id), onSuccess: setPlan })
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3" data-testid="runner-profile">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate text-[14px] font-semibold text-text-strong">{profile.name || profile.id}</span>
        {!profile.owner && <Badge variant="muted" className="!font-body">{t('sessionEnvironments.runners.shared')}</Badge>}
        <div className="ml-auto flex items-center gap-1.5">
          <Btn busy={preview.isPending} onClick={() => preview.mutate()}>{t('sessionEnvironments.runners.preview')}</Btn>
          <Btn onClick={onEdit} aria-label={t('sessionEnvironments.runners.editNamed', { name: profile.name || profile.id })} data-testid="runner-profile-edit">
            <Pencil size={14} className="lucide-inline" aria-hidden="true" />{t('sessionEnvironments.runners.edit')}
          </Btn>
        </div>
      </div>
      <Chain steps={chainSteps(t, profile, groupName)} testId="runner-profile-chain" />
      {plan && <PlanSteps plan={plan} />}
      {preview.error && <ErrorNotice message={errorText(preview.error)} />}
    </div>
  )
}

function ProfileDialog({ profile, pools, onClose, onSaved }: {
  /** The profile being edited, or null for a new one. */
  profile: RunnerProfile | null
  pools: RunnerPool[]
  onClose: () => void
  onSaved: (o: RunnersOverview) => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<ProfileDraft>(() => (profile
    ? toDraft(profile)
    : { id: '', name: '', description: '', rules: [], when_full: 'fail', wait_secs: 0, shared: false, isNew: true }))
  const { confirm, confirmDialog } = useConfirm()
  const poolIds = pools.map(p => p.id)
  const poolLabels = pools.map(p => p.name || p.id)
  const done = (next: RunnersOverview) => { onSaved(next); onClose() }
  const save = useMutation({
    mutationFn: () => api.saveRunnerProfile(
      { id: draft.id, name: draft.name, description: draft.description, rules: draft.rules, when_full: draft.when_full, wait_secs: draft.wait_secs },
      draft.shared,
    ),
    onSuccess: done,
  })
  const remove = useMutation({ mutationFn: () => api.deleteRunnerProfile(draft.id), onSuccess: done })
  const askRemove = async () => {
    const ok = await confirm({
      title: t('sessionEnvironments.runners.deleteConfirm', { name: draft.name || draft.id }),
      confirmLabel: t('sessionEnvironments.runners.deleteProfile'),
      danger: true,
    })
    if (ok) remove.mutate()
  }
  const setRule = (index: number, ruleChange: Partial<RunnerRule>) =>
    setDraft(d => ({ ...d, rules: d.rules.map((r, i) => (i === index ? { ...r, ...ruleChange } : r)) }))
  const groupName = (id: string) => pools.find(p => p.id === id)?.name || id
  return (
    <Modal
      open
      onClose={onClose}
      guardAccidentalDismiss
      maxWidth={720}
      title={draft.isNew ? t('sessionEnvironments.runners.addProfile') : t('sessionEnvironments.runners.editNamed', { name: draft.name || draft.id })}
      footer={(
        <>
          {!draft.isNew && <Btn danger className="mr-auto" busy={remove.isPending} onClick={() => { void askRemove() }}>{t('sessionEnvironments.runners.deleteProfile')}</Btn>}
          <Btn onClick={onClose}>{t('sessionEnvironments.runners.cancel')}</Btn>
          <Btn primary disabled={!draft.id || draft.rules.length === 0} busy={save.isPending} onClick={() => save.mutate()} data-testid="runner-profile-save">{t('sessionEnvironments.runners.save')}</Btn>
        </>
      )}
    >
      <div className="space-y-3" data-testid="runner-profile-dialog">
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('sessionEnvironments.runners.name')}>
            <Input
              value={draft.name}
              onChange={e => setDraft(d => ({
                ...d,
                name: e.target.value,
                // A new profile's ID follows its name until the ID is typed by hand.
                ...(d.isNew && d.id === idFromName(d.name) ? { id: idFromName(e.target.value) } : {}),
              }))}
            />
          </Field>
          <label className="flex items-center gap-1 pb-2 text-sm">
            <Checkbox checked={draft.shared} onChange={e => setDraft(d => ({ ...d, shared: e.target.checked }))} />
            {t('sessionEnvironments.runners.shared')}
          </label>
        </div>
        {draft.rules.map((rule, index) => (
          <div key={index} className="flex flex-wrap items-center gap-2 border-l-2 border-border pl-3" data-testid="runner-rule">
            <span className="text-sm text-muted">
              {index === 0 ? t('sessionEnvironments.runners.ruleFirst') : t('sessionEnvironments.runners.ruleThen')}
            </span>
            <SimpleSelect
              aria-label={t('sessionEnvironments.runners.pool')}
              // A rule naming a removed group still shows its saved ID.
              options={poolIds.includes(rule.pool) ? poolIds : [rule.pool, ...poolIds]}
              optionLabels={poolIds.includes(rule.pool) ? poolLabels : [rule.pool, ...poolLabels]}
              value={rule.pool}
              onChange={pool => setRule(index, { pool })}
            />
            <SimpleSelect
              aria-label={t('sessionEnvironments.runners.balancing')}
              options={STRATEGIES}
              optionLabels={STRATEGIES.map(s => strategyLabel(t, s))}
              optionNotes={STRATEGIES.map(s => strategyHint(t, s))}
              value={rule.strategy}
              onChange={strategy => setRule(index, { strategy: strategy as RunnerStrategy })}
            />
            <label className="flex items-center gap-1 text-sm">
              {t('sessionEnvironments.runners.spillAt')}
              <Input type="number" min={1} max={100} className="w-16" value={rule.spill_at} onChange={e => setRule(index, { spill_at: Math.min(100, Math.max(1, Number(e.target.value) || 100)) })} />
              <InfoTip text={t('sessionEnvironments.runners.spillAtHint')} />
            </label>
            <Btn className="ml-auto" onClick={() => setDraft(d => ({ ...d, rules: d.rules.filter((_, i) => i !== index) }))}>
              <Trash2 size={14} className="lucide-inline" aria-hidden="true" />{t('sessionEnvironments.runners.removeRule')}
            </Btn>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          {poolIds.length === 0
            ? <p className="text-sm text-muted">{t('sessionEnvironments.runners.noPools')}</p>
            : (
              <Btn onClick={() => setDraft(d => ({ ...d, rules: [...d.rules, { pool: poolIds.find(id => !d.rules.some(r => r.pool === id)) ?? poolIds[0], strategy: 'least_loaded', spill_at: 100 }] }))}>
                <Plus size={14} className="lucide-inline" /> {draft.rules.length === 0 ? t('sessionEnvironments.runners.addFirstRule') : t('sessionEnvironments.runners.addRule')}
              </Btn>
            )}
          <label className="flex items-center gap-2 text-sm">
            {t('sessionEnvironments.runners.whenFull')}
            <SimpleSelect
              aria-label={t('sessionEnvironments.runners.whenFull')}
              options={['fail', 'wait']}
              optionLabels={[t('sessionEnvironments.runners.whenFullFail'), t('sessionEnvironments.runners.whenFullWait')]}
              value={draft.when_full}
              onChange={v => setDraft(d => ({ ...d, when_full: v === 'wait' ? 'wait' : 'fail', wait_secs: v === 'wait' ? d.wait_secs || 120 : 0 }))}
            />
          </label>
          {draft.when_full === 'wait' && (
            <label className="flex items-center gap-1 text-sm">
              {t('sessionEnvironments.runners.waitSecs')}
              <Input type="number" min={1} max={1800} className="w-20" value={draft.wait_secs} onChange={e => setDraft(d => ({ ...d, wait_secs: Math.min(1800, Math.max(1, Number(e.target.value) || 1)) }))} />
            </label>
          )}
        </div>
        {draft.rules.length > 0 && (
          <Chain steps={chainSteps(t, draft, groupName)} testId="runner-profile-chain-draft" className="rounded-md bg-bg-elevated px-3 py-2" />
        )}
        <AdvancedId label={t('sessionEnvironments.runners.profileId')} value={draft.id} locked={!draft.isNew} onChange={id => setDraft(d => ({ ...d, id }))} />
        {/* No hand-off: the unsaved profile in this dialog would be lost. */}
        {save.error && <ErrorNotice message={errorText(save.error)} />}
        {remove.error && <ErrorNotice message={errorText(remove.error)} />}
      </div>
      {confirmDialog}
    </Modal>
  )
}

/** Settings > Session Environments > Environment groups: shared groups of
 *  environments, the runner profiles that balance and fall back across them, and
 *  live leases. Groups and profiles show read-only; each edits in a dialog. */
export function RunnerPoolsCard() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data, error, isLoading } = useQuery({ queryKey: RUNNERS_QUERY_KEY, queryFn: api.runners, refetchInterval: RUNNERS_POLL_MS })
  const [editingGroup, setEditingGroup] = useState<{ index: number | null } | null>(null)
  const [editingProfile, setEditingProfile] = useState<{ profile: RunnerProfile | null } | null>(null)
  const names = usePeopleNames()
  const onSaved = (overview: RunnersOverview) => queryClient.setQueryData(RUNNERS_QUERY_KEY, overview)
  const setDefault = useMutation({
    mutationFn: (profile: string) => api.saveRunnerPools((data?.pools ?? []).map(poolBody), profile),
    onSuccess: onSaved,
  })
  if (isLoading) return null
  if (error) return <ErrorNotice message={t('sessionEnvironments.runners.loadError')} askAgent />
  if (!data?.enabled) {
    return (
      <p className="text-sm text-muted">
        {data?.off_reason === 'developer_flag' ? t('sessionEnvironments.runners.offDeveloperFlag') : t('sessionEnvironments.runners.off')}
      </p>
    )
  }
  const pools = data.pools ?? []
  const leases = data.leases ?? []
  // Someone else's personal profile is never sent; the filter keeps that true here.
  const profiles = (data.profiles ?? []).filter(p => !p.owner || p.mine)
  const shared = (data.profiles ?? []).filter(p => !p.owner)
  const poolName = new Map(pools.map(p => [p.id, p.name || p.id]))
  const groupName = (id: string) => poolName.get(id) ?? id
  return (
    <div className="space-y-6" data-testid="runner-pools-card">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <Layers size={16} aria-hidden="true" /> {t('sessionEnvironments.runners.title')}
      </h3>
      <section className="space-y-3">
        <PanelSectionHeader
          label={t('sessionEnvironments.runners.pools')}
          count={pools.length}
          trailing={<Btn onClick={() => setEditingGroup({ index: null })} data-testid="runner-pool-add"><Plus size={14} className="lucide-inline" /> {t('sessionEnvironments.runners.addPool')}</Btn>}
        />
        {pools.map((pool, index) => <GroupCard key={pool.id} pool={pool} names={names} onEdit={() => setEditingGroup({ index })} />)}
        <label className="flex flex-wrap items-center gap-2 text-sm">
          {t('sessionEnvironments.runners.defaultProfile')}
          <SimpleSelect
            aria-label={t('sessionEnvironments.runners.defaultProfile')}
            options={['', ...shared.map(p => p.id)]}
            optionLabels={[t('sessionEnvironments.runners.none'), ...shared.map(p => p.name)]}
            value={data.default_profile ?? ''}
            busy={setDefault.isPending}
            onChange={profile => setDefault.mutate(profile)}
          />
        </label>
        {setDefault.error && <ErrorNotice message={errorText(setDefault.error)} />}
      </section>
      <section className="space-y-3">
        <PanelSectionHeader
          label={t('sessionEnvironments.runners.profiles')}
          count={profiles.length}
          trailing={<Btn onClick={() => setEditingProfile({ profile: null })} data-testid="runner-profile-add"><Plus size={14} className="lucide-inline" /> {t('sessionEnvironments.runners.addProfile')}</Btn>}
        />
        {profiles.map(profile => <ProfileCard key={profile.id} profile={profile} groupName={groupName} onEdit={() => setEditingProfile({ profile })} />)}
      </section>
      <section className="space-y-2">
        <PanelSectionHeader label={t('sessionEnvironments.runners.leases')} count={leases.length} />
        {leases.length === 0
          ? <p className="text-sm text-muted">{t('sessionEnvironments.runners.leasesNone')}</p>
          : (
            <ul className="space-y-1 text-sm" data-testid="runner-leases">
              {leases.map(lease => (
                <li key={lease.session_key}>
                  {t('sessionEnvironments.runners.leaseRow', { runner: lease.runner, pool: groupName(lease.pool), person: lease.person === data.person ? t('sessionEnvironments.runners.you') : names.get(lease.person) ?? (lease.person || t('sessionEnvironments.runners.nobody')) })}
                </li>
              ))}
            </ul>
          )}
      </section>
      {editingGroup && (
        <GroupDialog overview={data} index={editingGroup.index} names={names} onClose={() => setEditingGroup(null)} onSaved={onSaved} />
      )}
      {editingProfile && (
        <ProfileDialog profile={editingProfile.profile} pools={pools} onClose={() => setEditingProfile(null)} onSaved={onSaved} />
      )}
    </div>
  )
}
