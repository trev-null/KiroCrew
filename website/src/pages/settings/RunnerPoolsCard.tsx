import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Layers, Plus, Trash2, X } from 'lucide-react'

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
import SimpleSelect from '../../components/SimpleSelect'
import { Badge, Btn, Checkbox, Input, PanelSectionHeader } from '../../components/ui'
import { useSharedCrewCapabilities, useSharedCrewPeople } from '../../hooks/sharedCrew/useSharedCrew'
import { isUnknownPrincipal, principalName, sharedCrewPreviewOn } from '../../api/sharedCrewUi'
import { fmtNumber } from '../../i18n/format'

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

function PoolsEditor({ overview, names, onSaved }: { overview: RunnersOverview; names: Map<string, string>; onSaved: (o: RunnersOverview) => void }) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<PoolDraft[]>(() => overview.pools ?? [])
  const [defaultProfile, setDefaultProfile] = useState(overview.default_profile ?? '')
  const environments = (overview.environments ?? []).map(e => e.id)
  const providerOf = new Map((overview.environments ?? []).map(e => [e.id, e.provider]))
  const shared = (overview.profiles ?? []).filter(p => !p.owner)
  const live = new Map((overview.pools ?? []).map(p => [p.id, p]))
  const dirty = defaultProfile !== (overview.default_profile ?? '')
    || JSON.stringify(draft.map(poolBody)) !== JSON.stringify((overview.pools ?? []).map(poolBody))
  const save = useMutation({
    mutationFn: () => api.saveRunnerPools(draft.map(poolBody), defaultProfile),
    onSuccess: saved => {
      setDraft(pools => pools.map(p => ({ ...p, isNew: false })))
      onSaved(saved)
    },
  })
  // Weight matters only to a rule that balances a pool by weight; hide it otherwise.
  const weightedPools = new Set((overview.profiles ?? []).flatMap(p => p.rules.filter(r => r.strategy === 'weighted').map(r => r.pool)))
  const update = (index: number, change: Partial<PoolDraft>) =>
    setDraft(pools => pools.map((p, i) => (i === index ? { ...p, ...change } : p)))
  return (
    <section className="space-y-3">
      <PanelSectionHeader label={t('sessionEnvironments.runners.pools')} count={draft.length} />
      {draft.map((pool, index) => {
        const current = pool.isNew ? undefined : live.get(pool.id)
        return (
          <div key={index} className="space-y-3 rounded border border-border p-3" data-testid="runner-pool">
            <div className="flex flex-wrap items-end gap-2">
              <Field label={t('sessionEnvironments.runners.name')}>
                <Input
                  value={pool.name}
                  onChange={e => update(index, {
                    name: e.target.value,
                    // A new pool's ID follows its name until the ID is typed by hand.
                    ...(pool.isNew && pool.id === idFromName(pool.name) ? { id: idFromName(e.target.value) } : {}),
                  })}
                />
              </Field>
              <Field label={t('sessionEnvironments.runners.poolId')}>
                <Input value={pool.id} disabled={!pool.isNew} onChange={e => update(index, { id: e.target.value })} />
              </Field>
              {current && <LoadBar load={current.load ?? 0} capacity={current.capacity ?? 0} />}
              <Btn className="ml-auto" aria-label={t('sessionEnvironments.runners.removePool')} title={t('sessionEnvironments.runners.removePool')} onClick={() => setDraft(pools => pools.filter((_, i) => i !== index))}>
                <Trash2 size={14} />
              </Btn>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <Field label={t('sessionEnvironments.runners.maxPerPerson')}>
                <Input type="number" min={0} className="w-28" placeholder={t('sessionEnvironments.runners.noLimit')} value={pool.max_per_person || ''} onChange={e => update(index, { max_per_person: Math.max(0, Number(e.target.value) || 0) })} />
              </Field>
              <Field label={t('sessionEnvironments.runners.members')} grow>
                <MembersField members={pool.members} names={names} onChange={members => update(index, { members })} />
              </Field>
            </div>
            {pool.runners.map((runner, r) => {
              const usesWeight = weightedPools.has(pool.id) || runner.weight !== 1
              const liveRunner = current?.runners.find(x => x.profile === runner.profile)
              const setRunner = (change: Partial<typeof runner>) =>
                update(index, { runners: pool.runners.map((x, i) => (i === r ? { ...x, ...change } : x)) })
              return (
                <div key={r} className="flex flex-wrap items-center gap-2 border-l-2 border-border pl-3" data-testid="runner-row">
                  <SimpleSelect
                    aria-label={t('sessionEnvironments.runners.environment')}
                    // A runner whose environment was removed still shows its saved ID.
                    options={environments.includes(runner.profile) || !runner.profile ? environments : [runner.profile, ...environments]}
                    optionNotes={(environments.includes(runner.profile) || !runner.profile ? environments : [runner.profile, ...environments]).map(id => providerOf.get(id))}
                    value={runner.profile}
                    onChange={profile => setRunner({ profile })}
                  />
                  <label className="flex items-center gap-1 text-sm">
                    {t('sessionEnvironments.runners.capacity')}
                    <Input type="number" min={1} className="w-16" value={runner.capacity} onChange={e => setRunner({ capacity: Math.max(1, Number(e.target.value) || 1) })} />
                  </label>
                  {usesWeight && (
                    <label className="flex items-center gap-1 text-sm">
                      {t('sessionEnvironments.runners.weight')}
                      <Input type="number" min={1} className="w-16" value={runner.weight} onChange={e => setRunner({ weight: Math.max(1, Number(e.target.value) || 1) })} />
                    </label>
                  )}
                  {liveRunner && <LoadBar load={liveRunner.load ?? 0} capacity={runner.capacity} />}
                  <Btn className="ml-auto" aria-label={t('sessionEnvironments.runners.removeRunner')} title={t('sessionEnvironments.runners.removeRunner')} onClick={() => update(index, { runners: pool.runners.filter((_, i) => i !== r) })}>
                    <Trash2 size={14} />
                  </Btn>
                </div>
              )
            })}
            {environments.length === 0
              ? <p className="text-sm text-muted">{t('sessionEnvironments.runners.noEnvironments')}</p>
              : (
                <Btn onClick={() => update(index, { runners: [...pool.runners, { profile: environments.find(e => !pool.runners.some(r => r.profile === e)) ?? environments[0], capacity: 1, weight: 1 }] })}>
                  <Plus size={14} className="lucide-inline" /> {t('sessionEnvironments.runners.addRunner')}
                </Btn>
              )}
          </div>
        )
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Btn onClick={() => setDraft(pools => [...pools, { id: '', name: '', description: '', runners: [], max_per_person: 0, members: [], isNew: true }])}>
          <Plus size={14} className="lucide-inline" /> {t('sessionEnvironments.runners.addPool')}
        </Btn>
        <label className="flex items-center gap-2 text-sm">
          {t('sessionEnvironments.runners.defaultProfile')}
          <SimpleSelect
            aria-label={t('sessionEnvironments.runners.defaultProfile')}
            options={['', ...shared.map(p => p.id)]}
            optionLabels={[t('sessionEnvironments.runners.none'), ...shared.map(p => p.name)]}
            value={defaultProfile}
            onChange={setDefaultProfile}
          />
        </label>
        {dirty && <Badge variant="warn" className="ml-auto">{t('sessionEnvironments.runners.unsaved')}</Badge>}
        <Btn primary className={dirty ? undefined : 'ml-auto'} disabled={!dirty} busy={save.isPending} onClick={() => save.mutate()}>{t('sessionEnvironments.runners.savePools')}</Btn>
      </div>
      {/* No hand-off: the unsaved pool draft above would be lost. */}
      {save.error && <ErrorNotice message={errorText(save.error)} />}
    </section>
  )
}

function toDraft(profile: RunnerProfile): ProfileDraft {
  return {
    id: profile.id, name: profile.name, description: profile.description, rules: profile.rules,
    when_full: profile.when_full, wait_secs: profile.wait_secs, shared: !profile.owner, isNew: false,
  }
}

function ProfileEditor({ draft, saved, pools, onChange, onSaved, onDiscard }: {
  draft: ProfileDraft
  /** The profile as last saved; none for a new one. */
  saved?: RunnerProfile
  pools: RunnerPool[]
  onChange: (d: ProfileDraft) => void
  onSaved: (o: RunnersOverview) => void
  /** Drops a new, unsaved profile. */
  onDiscard?: () => void
}) {
  const { t } = useTranslation()
  const [plan, setPlan] = useState<RunnerPlan | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const poolIds = pools.map(p => p.id)
  const poolLabels = pools.map(p => p.name || p.id)
  const dirty = !saved || JSON.stringify(toDraft(saved)) !== JSON.stringify(draft)
  // An edit makes an earlier preview stale: it described the saved profile.
  const change = (d: ProfileDraft) => { setPlan(null); onChange(d) }
  const save = useMutation({
    mutationFn: () => api.saveRunnerProfile(
      { id: draft.id, name: draft.name, description: draft.description, rules: draft.rules, when_full: draft.when_full, wait_secs: draft.wait_secs },
      draft.shared,
    ),
    onSuccess: onSaved,
  })
  const remove = useMutation({ mutationFn: () => api.deleteRunnerProfile(draft.id), onSuccess: onSaved })
  const preview = useMutation({ mutationFn: () => api.runnerPlan(draft.id), onSuccess: setPlan })
  const setRule = (index: number, ruleChange: Partial<RunnerRule>) =>
    change({ ...draft, rules: draft.rules.map((r, i) => (i === index ? { ...r, ...ruleChange } : r)) })
  return (
    <div className="space-y-2 rounded border border-border p-3" data-testid="runner-profile">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('sessionEnvironments.runners.name')}>
          <Input
            value={draft.name}
            onChange={e => change({
              ...draft,
              name: e.target.value,
              // A new profile's ID follows its name until the ID is typed by hand.
              ...(draft.isNew && draft.id === idFromName(draft.name) ? { id: idFromName(e.target.value) } : {}),
            })}
          />
        </Field>
        <Field label={t('sessionEnvironments.runners.profileId')}>
          <Input value={draft.id} disabled={!draft.isNew} onChange={e => change({ ...draft, id: e.target.value })} />
        </Field>
        <label className="flex items-center gap-1 pb-2 text-sm">
          <Checkbox checked={draft.shared} onChange={e => change({ ...draft, shared: e.target.checked })} />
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
            // A rule naming a removed pool still shows its saved ID.
            options={poolIds.includes(rule.pool) ? poolIds : [rule.pool, ...poolIds]}
            optionLabels={poolIds.includes(rule.pool) ? poolLabels : [rule.pool, ...poolLabels]}
            value={rule.pool}
            onChange={pool => setRule(index, { pool })}
          />
          <SimpleSelect
            aria-label={t('sessionEnvironments.runners.balancing')}
            options={STRATEGIES}
            optionLabels={STRATEGIES.map(s => strategyLabel(t, s))}
            value={rule.strategy}
            onChange={strategy => setRule(index, { strategy: strategy as RunnerStrategy })}
          />
          <label className="flex items-center gap-1 text-sm">
            {t('sessionEnvironments.runners.spillAt')}
            <Input type="number" min={1} max={100} className="w-16" value={rule.spill_at} onChange={e => setRule(index, { spill_at: Math.min(100, Math.max(1, Number(e.target.value) || 100)) })} />
          </label>
          <Btn className="ml-auto" aria-label={t('sessionEnvironments.runners.removeRule')} title={t('sessionEnvironments.runners.removeRule')} onClick={() => change({ ...draft, rules: draft.rules.filter((_, i) => i !== index) })}>
            <Trash2 size={14} />
          </Btn>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {poolIds.length === 0
          ? <p className="text-sm text-muted">{t('sessionEnvironments.runners.noPools')}</p>
          : (
            <Btn onClick={() => change({ ...draft, rules: [...draft.rules, { pool: poolIds.find(id => !draft.rules.some(r => r.pool === id)) ?? poolIds[0], strategy: 'least_loaded', spill_at: 100 }] })}>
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
            onChange={v => change({ ...draft, when_full: v === 'wait' ? 'wait' : 'fail', wait_secs: v === 'wait' ? draft.wait_secs || 120 : 0 })}
          />
        </label>
        {draft.when_full === 'wait' && (
          <label className="flex items-center gap-1 text-sm">
            {t('sessionEnvironments.runners.waitSecs')}
            <Input type="number" min={1} max={1800} className="w-20" value={draft.wait_secs} onChange={e => change({ ...draft, wait_secs: Math.min(1800, Math.max(1, Number(e.target.value) || 1)) })} />
          </label>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Btn primary disabled={!dirty || !draft.id || draft.rules.length === 0} busy={save.isPending} onClick={() => save.mutate()}>{t('sessionEnvironments.runners.saveProfile')}</Btn>
        {dirty && !draft.isNew && <Badge variant="warn">{t('sessionEnvironments.runners.unsaved')}</Badge>}
        {/* The preview plans the SAVED profile, so it waits for unsaved edits. */}
        {!draft.isNew && (
          <Btn disabled={dirty} title={dirty ? t('sessionEnvironments.runners.previewNeedsSave') : undefined} busy={preview.isPending} onClick={() => preview.mutate()}>
            {t('sessionEnvironments.runners.preview')}
          </Btn>
        )}
        {draft.isNew && onDiscard && <Btn onClick={onDiscard}>{t('sessionEnvironments.runners.discard')}</Btn>}
        {!draft.isNew && !confirmDelete && <Btn danger className="ml-auto" onClick={() => setConfirmDelete(true)}>{t('sessionEnvironments.runners.deleteProfile')}</Btn>}
        {!draft.isNew && confirmDelete && (
          <span className="ml-auto flex items-center gap-2 text-sm">
            {t('sessionEnvironments.runners.deleteConfirm', { name: draft.name || draft.id })}
            <Btn danger busy={remove.isPending} onClick={() => remove.mutate()}>{t('sessionEnvironments.runners.deleteProfile')}</Btn>
            <Btn onClick={() => setConfirmDelete(false)}>{t('sessionEnvironments.runners.cancel')}</Btn>
          </span>
        )}
      </div>
      {plan && <PlanSteps plan={plan} />}
      {/* No hand-off: the unsaved profile draft above would be lost. */}
      {save.error && <ErrorNotice message={errorText(save.error)} />}
      {remove.error && <ErrorNotice message={errorText(remove.error)} />}
      {preview.error && <ErrorNotice message={errorText(preview.error)} />}
    </div>
  )
}

/** Settings > Session Environments > Runner pools: shared pools of environments,
 *  the runner profiles that balance and fall back across them, and live leases. */
export function RunnerPoolsCard() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data, error, isLoading } = useQuery({ queryKey: RUNNERS_QUERY_KEY, queryFn: api.runners, refetchInterval: RUNNERS_POLL_MS })
  const [drafts, setDrafts] = useState<Record<string, ProfileDraft>>({})
  const [added, setAdded] = useState<ProfileDraft[]>([])
  const names = usePeopleNames()
  const onSaved = (overview: RunnersOverview) => queryClient.setQueryData(RUNNERS_QUERY_KEY, overview)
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
  const poolName = new Map(pools.map(p => [p.id, p.name || p.id]))
  return (
    <div className="space-y-6" data-testid="runner-pools-card">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <Layers size={16} aria-hidden="true" /> {t('sessionEnvironments.runners.title')}
      </h3>
      <PoolsEditor key={JSON.stringify(pools.map(p => p.id))} overview={data} names={names} onSaved={onSaved} />
      <section className="space-y-3">
        <PanelSectionHeader label={t('sessionEnvironments.runners.profiles')} count={profiles.length} />
        {profiles.map(profile => (
          <ProfileEditor
            key={profile.id}
            draft={drafts[profile.id] ?? toDraft(profile)}
            saved={profile}
            pools={pools}
            onChange={d => setDrafts(all => ({ ...all, [profile.id]: d }))}
            onSaved={overview => {
              // Saved (or deleted): the server's copy is the draft from now on.
              setDrafts(({ [profile.id]: _done, ...rest }) => rest)
              onSaved(overview)
            }}
          />
        ))}
        {added.map((draft, index) => (
          <ProfileEditor
            key={`new-${index}`}
            draft={draft}
            pools={pools}
            onChange={d => setAdded(all => all.map((x, i) => (i === index ? d : x)))}
            onSaved={overview => {
              setAdded(all => all.filter((_, i) => i !== index))
              onSaved(overview)
            }}
            onDiscard={() => setAdded(all => all.filter((_, i) => i !== index))}
          />
        ))}
        <Btn onClick={() => setAdded(all => [...all, { id: '', name: '', description: '', rules: [], when_full: 'fail', wait_secs: 0, shared: false, isNew: true }])}>
          <Plus size={14} className="lucide-inline" /> {t('sessionEnvironments.runners.addProfile')}
        </Btn>
      </section>
      <section className="space-y-2">
        <PanelSectionHeader label={t('sessionEnvironments.runners.leases')} count={leases.length} />
        {leases.length === 0
          ? <p className="text-sm text-muted">{t('sessionEnvironments.runners.leasesNone')}</p>
          : (
            <ul className="space-y-1 text-sm" data-testid="runner-leases">
              {leases.map(lease => (
                <li key={lease.session_key}>
                  {t('sessionEnvironments.runners.leaseRow', { runner: lease.runner, pool: poolName.get(lease.pool) ?? lease.pool, person: lease.person === data.person ? t('sessionEnvironments.runners.you') : names.get(lease.person) ?? (lease.person || t('sessionEnvironments.runners.nobody')) })}
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  )
}
