/**
 * Machines, the portal's home: the runner pools this person may use, what kinds
 * of machine each has free right now, and the runners they (or their threads)
 * hold, with release, resume and end. An administrator on a new server also
 * sees the setup checklist at the top.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'framer-motion'
import { Boxes, Cpu, LogOut, Play, X } from 'lucide-react'
import ErrorNotice from '../../components/ErrorNotice'
import { useConfirm } from '../../components/ConfirmDialog'
import { Btn, PanelSectionHeader } from '../../components/ui'
import { Badge } from '../Badge'
import { fmtDuration, fmtNumber } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { ART, CardSkeletons, PortalEmpty, PortalPageHeader, StatRow } from '../art'
import { portalApi } from '../api'
import { notify } from '../notify'
import { QK, errorText } from '../queries'
import { ago, until } from '../time'
import { LeaseStateBadge, factsLabel, seconds, waitingReason } from '../pools/poolModel'
import { safeGetItem, safeRemoveItem, safeSetItem } from '../../utils/safeStorage'
import { FIRST_RUN_KEY } from './SetupPage'
import { SETUP_DISMISSED_KEY, SetupChecklist, useSetupSteps } from './SetupChecklist'
import type { Member, Pool, RunnerLease } from '../types'

const TAP = 'mc-touch-hit'

function minutes(n: number): string {
  return n >= 60 && n % 60 === 0 ? fmtDuration([[n / 60, 'hour']]) : fmtDuration([[n, 'minute']])
}

function SectionTitle({ children, count, first = false }: { children: string; count?: number; first?: boolean }) {
  return <PanelSectionHeader label={children} count={count === undefined ? undefined : fmtNumber(count)} className={first ? 'mb-2' : 'mb-2 mt-6'} />
}

function Fact({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className="truncate text-[13px] text-text-strong" title={title}>{value}</div>
    </div>
  )
}

function PoolCard({ pool }: { pool: Pool }) {
  return (
    <article aria-label={pool.name} data-testid="pool-card" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5">
      <div className="flex items-center gap-3">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-subtle text-accent">
          <Boxes size={16} aria-hidden="true" />
        </span>
        <h3 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-text-strong" title={pool.name}>{pool.name}</h3>
        <Badge variant={pool.free > 0 ? 'ok' : 'warn'} data-testid="pool-free">{i18nT('privateCrews.pools.free', { n: fmtNumber(pool.free) })}</Badge>
      </div>
      <div className="grid grid-cols-3 gap-3 border-t border-border pt-3">
        <Fact label={i18nT('privateCrews.machines.typical_wait')} value={seconds(pool.typical_wait_seconds)} />
        <Fact label={i18nT('privateCrews.pools.waiting')} value={fmtNumber(pool.waiting)} />
        <Fact label={i18nT('privateCrews.machines.kept_for')} value={pool.hold.minutes ? minutes(pool.hold.minutes) : i18nT('privateCrews.machines.not_kept')} />
      </div>
      {pool.targets.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5 border-t border-border pt-3" aria-label={i18nT('privateCrews.machines.kinds')}>
          {pool.targets.map(t => (
            <li key={t.label} data-testid="pool-target" className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] ${t.free > 0 ? 'border-border text-text-strong' : 'border-border text-muted'}`}>
              <Cpu className="lucide-inline" aria-hidden="true" />
              <span>{t.label === 'unknown' ? i18nT('privateCrews.pools.unknown_kind') : t.label}</span>
              <span className="text-muted">{i18nT('privateCrews.pools.free', { n: fmtNumber(t.free) })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 border-t border-border pt-3 text-[12px] text-muted">{i18nT('privateCrews.machines.none_online')}</p>
      )}
    </article>
  )
}

function leaseTitle(lease: RunnerLease): string {
  if (lease.label) return lease.label
  if (lease.kind === 'aux') return i18nT('privateCrews.machines.kind_aux')
  if (lease.kind === 'crew') return i18nT('privateCrews.machines.kind_crew')
  return i18nT('privateCrews.machines.kind_workspace')
}

function leaseLine(lease: RunnerLease): string {
  if (lease.state === 'held' && lease.hold_until) return i18nT('privateCrews.machines.kept_until', { when: until(lease.hold_until) })
  if (lease.state === 'waiting') return i18nT('privateCrews.machines.waiting_since', { when: ago(lease.requested_at) })
  if (lease.state === 'parked' && lease.parked_until) return i18nT('privateCrews.machines.saved_until', { when: until(lease.parked_until) })
  if (lease.started_at) return i18nT('privateCrews.machines.since', { when: ago(lease.started_at) })
  return ''
}

type LeaseAction = 'release' | 'resume' | 'end'

function LeaseRow({ lease, poolNames, busy, onAction }: { lease: RunnerLease; poolNames: ReadonlyMap<string, string>; busy: LeaseAction | null; onAction: (a: LeaseAction) => void }) {
  const where = [lease.runner_name, factsLabel(lease.runner_facts), lease.pool_name].filter(Boolean).join(' · ')
  const line = leaseLine(lease)
  const live = lease.state === 'active' || lease.state === 'held' || lease.state === 'waiting' || lease.state === 'starting' || lease.state === 'parked'
  return (
    <motion.div layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex flex-wrap items-start gap-3 sm:items-center" data-testid="lease-row" data-state={lease.state}>
      <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${lease.state === 'active' ? 'bg-accent-subtle text-accent' : 'bg-bg-elevated text-muted'}`}>
        <Cpu size={16} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 basis-[14rem]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-semibold text-text-strong" title={leaseTitle(lease)}>{leaseTitle(lease)}</span>
          <LeaseStateBadge state={lease.state} />
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap gap-x-2 text-[12px] text-muted">
          {where && <span className="truncate">{where}</span>}
          {line && <span>{line}</span>}
        </div>
        {lease.detail && <p className={`m-0 mt-0.5 text-[12px] ${lease.state === 'failed' ? 'text-danger-ink' : 'text-muted'}`} data-testid="lease-detail">{lease.state === 'waiting' ? waitingReason(lease.detail, poolNames) : lease.detail}</p>}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5 [&_button]:whitespace-nowrap">
        {lease.state === 'active' && lease.hold_minutes > 0 && (
          <Btn onClick={() => onAction('release')} busy={busy === 'release'} disabled={busy !== null} className={TAP} data-testid="lease-release">
            <LogOut className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.machines.release')}
          </Btn>
        )}
        {(lease.state === 'held' || lease.state === 'parked') && (
          <Btn primary onClick={() => onAction('resume')} busy={busy === 'resume'} disabled={busy !== null} className={TAP} data-testid="lease-resume">
            <Play className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.machines.resume')}
          </Btn>
        )}
        {live && (
          <Btn aria-label={i18nT('privateCrews.machines.end_named', { name: leaseTitle(lease) })} onClick={() => onAction('end')} busy={busy === 'end'} disabled={busy !== null} className={TAP} data-testid="lease-end">
            <X className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.machines.end')}
          </Btn>
        )}
      </div>
    </motion.div>
  )
}

/** The setup checklist an administrator sees until every step is done or they dismiss it. */
function AdminSetup({ member }: { member: Member }) {
  const admin = member.role === 'admin'
  const [welcome, setWelcome] = useState(() => safeGetItem(FIRST_RUN_KEY) === '1')
  const [dismissed, setDismissed] = useState(() => safeGetItem(SETUP_DISMISSED_KEY) === '1')
  const steps = useSetupSteps(admin && !dismissed)
  const show = admin && !dismissed && steps !== null && steps.some(s => !s.done)
  const dismiss = () => {
    safeRemoveItem(FIRST_RUN_KEY)
    safeSetItem(SETUP_DISMISSED_KEY, '1')
    setWelcome(false)
    setDismissed(true)
  }
  return (
    <AnimatePresence>
      {show && steps && <SetupChecklist key="setup" steps={steps} celebrate={welcome} onDismiss={dismiss} />}
    </AnimatePresence>
  )
}

export function MachinesPage({ member }: { member: Member }) {
  const client = useQueryClient()
  const pools = useQuery({ queryKey: QK.myPools, queryFn: portalApi.listPools, refetchInterval: 15_000 })
  const leases = useQuery({ queryKey: QK.leases, queryFn: portalApi.listLeases, refetchInterval: 5_000 })
  const { confirm, confirmDialog } = useConfirm()
  const change = useMutation({
    mutationFn: ({ lease, action }: { lease: RunnerLease; action: LeaseAction }) =>
      action === 'release' ? portalApi.releaseLease(lease.id) : action === 'resume' ? portalApi.resumeLease(lease.id) : portalApi.endLease(lease.id),
    onSuccess: (_v, { lease, action }) => {
      void client.invalidateQueries({ queryKey: QK.leases })
      void client.invalidateQueries({ queryKey: QK.myPools })
      const name = leaseTitle(lease)
      notify(action === 'release'
        ? i18nT('privateCrews.machines.released', { name })
        : action === 'resume' ? i18nT('privateCrews.machines.resumed', { name }) : i18nT('privateCrews.machines.ended', { name }))
    },
  })
  const act = async (lease: RunnerLease, action: LeaseAction) => {
    if (action === 'end') {
      const ok = await confirm({
        title: i18nT('privateCrews.machines.end_title', { name: leaseTitle(lease) }),
        body: i18nT('privateCrews.machines.end_body'),
        confirmLabel: i18nT('privateCrews.machines.end'),
      })
      if (!ok) return
    }
    change.mutate({ lease, action })
  }
  const busyFor = (lease: RunnerLease): LeaseAction | null =>
    change.isPending && change.variables?.lease.id === lease.id ? change.variables.action : null

  const allPools = pools.data ?? []
  const poolNames = new Map(allPools.map(p => [p.id, p.name]))
  const mine = leases.data ?? []
  const free = allPools.reduce((n, p) => n + p.free, 0)
  const held = mine.filter(l => l.state === 'held').length
  const kinds = new Set(allPools.flatMap(p => p.targets.filter(t => t.free > 0).map(t => t.label))).size

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8" data-testid="machines-page">
      <PortalPageHeader art={ART.machines} icon={<Cpu />} title={i18nT('privateCrews.machines.title')} subtitle={i18nT('privateCrews.machines.subtitle')} />
      <div className="px-4 md:px-6">
        <AdminSetup member={member} />
        {allPools.length > 0 && (
          <StatRow
            stats={[
              { label: i18nT('privateCrews.machines.stat_free'), value: free, tone: free ? undefined : 'warn' },
              { label: i18nT('privateCrews.machines.stat_kinds'), value: kinds },
              { label: i18nT('privateCrews.machines.stat_yours'), value: mine.length },
              { label: i18nT('privateCrews.machines.stat_held'), value: held },
            ]}
          />
        )}
        <ErrorNotice message={change.isError ? errorText(change.error, i18nT('privateCrews.machines.change_failed')) : null} className="mb-3" noHandoffReason="the portal runs no agent" />

        <SectionTitle first count={leases.data ? mine.length : undefined}>{i18nT('privateCrews.machines.yours')}</SectionTitle>
        {leases.isPending ? <CardSkeletons count={1} /> : leases.isError ? (
          <ErrorNotice message={errorText(leases.error, i18nT('privateCrews.machines.leases_failed'))} noHandoffReason="the portal runs no agent" />
        ) : mine.length === 0 ? (
          <p className="m-0 rounded-lg border border-dashed border-border px-4 py-3 text-[13px] text-muted" data-testid="no-leases">{i18nT('privateCrews.machines.none_yours')}</p>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-card [&>*]:px-4 [&>*]:py-3 [&>*:not(:first-child)]:border-t [&>*:not(:first-child)]:border-border">
            <AnimatePresence initial={false}>
              {mine.map(l => <LeaseRow key={l.id} lease={l} poolNames={poolNames} busy={busyFor(l)} onAction={a => { void act(l, a) }} />)}
            </AnimatePresence>
          </div>
        )}

        <SectionTitle count={pools.data ? allPools.length : undefined}>{i18nT('privateCrews.machines.pools')}</SectionTitle>
        {pools.isPending ? <CardSkeletons count={2} grid /> : pools.isError ? (
          <ErrorNotice message={errorText(pools.error, i18nT('privateCrews.machines.pools_failed'))} noHandoffReason="the portal runs no agent" />
        ) : allPools.length === 0 ? (
          <PortalEmpty art={ART.machines} icon={<Boxes size={28} />} title={i18nT('privateCrews.machines.empty_title')} body={i18nT('privateCrews.machines.empty_body')} />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {allPools.map(p => <PoolCard key={p.id} pool={p} />)}
          </div>
        )}
      </div>
      {confirmDialog}
    </div>
  )
}
