/**
 * Runners (administrators only): the runner pools threads and Crews borrow
 * machines from, then the runners outside any pool. Each pool shows what it has
 * online, what waits, how far its autoscaler wants it to grow, its runners
 * (drain or take back) and the tokens that enroll runners or let an autoscaler
 * read its demand. One page, so a machine is never explained on two.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { Boxes, Cpu, KeyRound, Pause, Pencil, Play, Plus, Server, Trash2 } from 'lucide-react'
import ErrorNotice from '../../components/ErrorNotice'
import { useConfirm } from '../../components/ConfirmDialog'
import { Btn, IconButton, PanelSectionHeader } from '../../components/ui'
import { Badge } from '../Badge'
import { fmtNumber } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { ART, CardSkeletons, PortalEmpty, PortalPageHeader, StatRow } from '../art'
import { portalApi } from '../api'
import { notify } from '../notify'
import { QK, errorText } from '../queries'
import { ago, when } from '../time'
import { PoolDialog, TokenDialog } from '../pools/PoolDialogs'
import { UnpooledRunners } from '../pools/UnpooledRunners'
import { factsLabel, seconds } from '../pools/poolModel'
import type { Pool, PoolRunner, PoolToken } from '../types'

const TAP = 'mc-touch-hit'
const LIST = 'overflow-hidden rounded-lg border border-border [&>*]:px-3 [&>*]:py-2.5 [&>*:not(:first-child)]:border-t [&>*:not(:first-child)]:border-border'

function scaleLabel(pool: Pool): string {
  const scale = pool.settings?.autoscale
  if (!scale || !scale.max) return i18nT('privateCrews.pools.fixed')
  return i18nT('privateCrews.pools.autoscaled', { min: fmtNumber(scale.min), max: fmtNumber(scale.max) })
}

function RunnerLine({ runner, busy, onDrain }: { runner: PoolRunner; busy: boolean; onDrain: () => void }) {
  const kind = factsLabel(runner.facts)
  return (
    <div className="flex items-center gap-3" data-testid="pool-runner">
      <span
        role="status"
        aria-label={runner.online ? i18nT('privateCrews.runners.online') : i18nT('privateCrews.runners.offline')}
        className={`h-2 w-2 shrink-0 rounded-full ${runner.online ? (runner.draining ? 'bg-warn' : 'bg-ok') : 'bg-muted'}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-text-strong">{runner.name}</span>
          {runner.draining && <Badge variant="warn">{i18nT('privateCrews.pools.draining')}</Badge>}
          {runner.ephemeral && <Badge variant="muted">{i18nT('privateCrews.pools.ephemeral')}</Badge>}
        </div>
        <div className="truncate text-[12px] text-muted" title={when(runner.last_seen_at)}>
          {[kind, i18nT('privateCrews.runners.load', { used: fmtNumber(runner.load), capacity: fmtNumber(runner.capacity) }),
            runner.last_seen_at ? i18nT('privateCrews.runners.seen', { when: ago(runner.last_seen_at) }) : i18nT('privateCrews.runners.never_seen'),
          ].filter(Boolean).join(' · ')}
        </div>
      </div>
      <Btn
        aria-label={runner.draining ? i18nT('privateCrews.pools.undrain_named', { name: runner.name }) : i18nT('privateCrews.pools.drain_named', { name: runner.name })}
        onClick={onDrain}
        busy={busy}
        className={`${TAP} whitespace-nowrap`}
        data-testid="pool-runner-drain"
      >
        {runner.draining ? <Play className="lucide-inline" aria-hidden="true" /> : <Pause className="lucide-inline" aria-hidden="true" />}
        {runner.draining ? i18nT('privateCrews.pools.undrain') : i18nT('privateCrews.pools.drain')}
      </Btn>
    </div>
  )
}

function TokenLine({ token, onRevoke }: { token: PoolToken; onRevoke: () => void }) {
  return (
    <div className="flex items-center gap-3" data-testid="pool-token">
      <KeyRound size={14} className={token.live ? 'text-accent' : 'text-muted'} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-[13px] text-text-strong">{token.name || token.id}</span>
          <Badge variant="muted">{token.kind === 'enroll' ? i18nT('privateCrews.pools.kind_enroll') : i18nT('privateCrews.pools.kind_scale')}</Badge>
          {!token.live && <Badge variant="muted">{token.revoked_at ? i18nT('privateCrews.pools.revoked') : i18nT('privateCrews.pools.expired')}</Badge>}
        </div>
        <div className="truncate text-[12px] text-muted">
          {[
            i18nT('privateCrews.pools.uses', { n: fmtNumber(token.uses) }),
            token.last_used_at ? i18nT('privateCrews.pools.used', { when: ago(token.last_used_at) }) : '',
            token.live ? i18nT('privateCrews.pools.expires', { when: when(token.expires_at) }) : '',
          ].filter(Boolean).join(' · ')}
        </div>
      </div>
      {token.live && (
        <IconButton aria-label={i18nT('privateCrews.pools.revoke_named', { name: token.name || token.id })} onClick={onRevoke} className={TAP} data-testid="pool-token-revoke">
          <Trash2 size={14} />
        </IconButton>
      )}
    </div>
  )
}

function PoolPanel({ pool, index, onEdit, onAddRunners, onDelete }: {
  pool: Pool; index: number; onEdit: () => void; onAddRunners: () => void; onDelete: () => void
}) {
  const client = useQueryClient()
  const tokens = useQuery({ queryKey: QK.poolTokens(pool.id), queryFn: () => portalApi.listPoolTokens(pool.id) })
  const { confirm, confirmDialog } = useConfirm()
  const drain = useMutation({
    mutationFn: (runner: PoolRunner) => portalApi.drainRunner(runner.id, !runner.draining),
    onSuccess: (answer, runner) => {
      void client.invalidateQueries({ queryKey: QK.pools })
      notify(answer.draining ? i18nT('privateCrews.pools.drained', { name: runner.name }) : i18nT('privateCrews.pools.undrained', { name: runner.name }))
    },
  })
  const revoke = useMutation({
    mutationFn: (token: PoolToken) => portalApi.revokePoolToken(pool.id, token.id),
    onSuccess: (_v, token) => {
      void client.invalidateQueries({ queryKey: QK.poolTokens(pool.id) })
      notify(i18nT('privateCrews.pools.token_revoked', { name: token.name || token.id }))
    },
  })
  const askRevoke = async (token: PoolToken) => {
    const ok = await confirm({
      title: i18nT('privateCrews.pools.revoke_title', { name: token.name || token.id }),
      body: token.kind === 'enroll' ? i18nT('privateCrews.pools.revoke_enroll_body') : i18nT('privateCrews.pools.revoke_scale_body'),
      confirmLabel: i18nT('privateCrews.pools.revoke'),
    })
    if (ok) revoke.mutate(token)
  }
  const runners = pool.runners ?? []
  const desired = pool.demand?.desired_runners
  const failed = drain.isError ? errorText(drain.error, i18nT('privateCrews.pools.drain_failed'))
    : revoke.isError ? errorText(revoke.error, i18nT('privateCrews.pools.revoke_failed')) : null

  return (
    <motion.section
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.05 }}
      aria-label={pool.name}
      data-testid="pool-panel"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start gap-3 sm:items-center">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-subtle text-accent"><Boxes size={16} aria-hidden="true" /></span>
        <div className="min-w-0 flex-1 basis-[14rem]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="truncate text-[14px] font-semibold text-text-strong">{pool.name}</h3>
            <Badge variant="aim">{scaleLabel(pool)}</Badge>
            {pool.settings && !pool.settings.everyone && <Badge variant="muted">{i18nT('privateCrews.pools.restricted')}</Badge>}
          </div>
          <div className="text-[12px] text-muted">
            {i18nT('privateCrews.pools.summary', {
              online: fmtNumber(pool.runners_online),
              free: fmtNumber(pool.free),
              capacity: fmtNumber(pool.capacity),
            })}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 [&_button]:whitespace-nowrap">
          <Btn onClick={onAddRunners} className={TAP} data-testid="pool-add-runners"><Plus className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.pools.add_runners')}</Btn>
          <IconButton aria-label={i18nT('privateCrews.pools.edit_named', { name: pool.name })} onClick={onEdit} className={TAP} data-testid="pool-edit"><Pencil size={14} /></IconButton>
          <IconButton aria-label={i18nT('privateCrews.pools.delete_named', { name: pool.name })} onClick={onDelete} className={TAP} data-testid="pool-delete"><Trash2 size={14} /></IconButton>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 border-t border-border pt-3 sm:grid-cols-4">
        {[
          [i18nT('privateCrews.pools.waiting'), fmtNumber(pool.waiting)],
          [i18nT('privateCrews.pools.held'), fmtNumber(pool.held)],
          [i18nT('privateCrews.machines.typical_wait'), seconds(pool.typical_wait_seconds)],
          [i18nT('privateCrews.pools.desired'), desired === undefined ? '—' : fmtNumber(desired)],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
            <div className="text-[15px] font-semibold tabular-nums text-text-strong">{value}</div>
          </div>
        ))}
      </div>
      <ErrorNotice message={failed} noHandoffReason="the portal runs no agent" />
      <PanelSectionHeader label={i18nT('privateCrews.pools.runners')} count={fmtNumber(runners.length)} />
      {runners.length === 0 ? (
        <p className="m-0 text-[12px] text-muted">{i18nT('privateCrews.pools.no_runners')}</p>
      ) : (
        <div className={LIST}>
          {runners.map(r => <RunnerLine key={r.id} runner={r} busy={drain.isPending && drain.variables?.id === r.id} onDrain={() => drain.mutate(r)} />)}
        </div>
      )}
      <PanelSectionHeader label={i18nT('privateCrews.pools.tokens')} count={tokens.data ? fmtNumber(tokens.data.length) : undefined} />
      {tokens.isPending ? <CardSkeletons count={1} /> : tokens.isError ? (
        <ErrorNotice message={errorText(tokens.error, i18nT('privateCrews.pools.tokens_failed'))} noHandoffReason="the portal runs no agent" />
      ) : tokens.data.length === 0 ? (
        <p className="m-0 text-[12px] text-muted">{i18nT('privateCrews.pools.no_tokens')}</p>
      ) : (
        <div className={LIST}>
          {tokens.data.map(t => <TokenLine key={t.id} token={t} onRevoke={() => { void askRevoke(t) }} />)}
        </div>
      )}
      {confirmDialog}
    </motion.section>
  )
}

export function PoolsPage() {
  const client = useQueryClient()
  const pools = useQuery({ queryKey: QK.pools, queryFn: portalApi.listPoolsAdmin, refetchInterval: 15_000 })
  const { confirm, confirmDialog } = useConfirm()
  const [editing, setEditing] = useState<Pool | null>(null)
  const [creating, setCreating] = useState(false)
  const [enrolling, setEnrolling] = useState<Pool | null>(null)
  const [addingRunner, setAddingRunner] = useState(false)
  const remove = useMutation({
    mutationFn: (pool: Pool) => portalApi.deletePool(pool.id),
    onSuccess: (_v, pool) => {
      void client.invalidateQueries({ queryKey: QK.pools })
      notify(i18nT('privateCrews.pools.deleted', { name: pool.name }))
    },
  })
  const askDelete = async (pool: Pool) => {
    const ok = await confirm({
      title: i18nT('privateCrews.pools.delete_title', { name: pool.name }),
      body: i18nT('privateCrews.pools.delete_body'),
      confirmLabel: i18nT('privateCrews.pools.delete'),
    })
    if (ok) remove.mutate(pool)
  }
  const saved = (pool: Pool) => {
    const created = creating
    setCreating(false)
    setEditing(null)
    void client.invalidateQueries({ queryKey: QK.pools })
    notify(created ? i18nT('privateCrews.pools.created', { name: pool.name }) : i18nT('privateCrews.pools.saved', { name: pool.name }))
    if (created) setEnrolling(pool)
  }
  const all = pools.data ?? []
  const online = all.reduce((n, p) => n + p.runners_online, 0)
  const free = all.reduce((n, p) => n + p.free, 0)
  const waiting = all.reduce((n, p) => n + p.waiting, 0)
  const addButton = <Btn primary onClick={() => setCreating(true)} data-testid="add-pool"><Plus className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.pools.add')}</Btn>
  const actions = all.length > 0 ? (
    <>
      <Btn onClick={() => setAddingRunner(true)} data-testid="header-add-runner"><Server className="lucide-inline" aria-hidden="true" />{i18nT('privateCrews.runners.add')}</Btn>
      {addButton}
    </>
  ) : undefined

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8" data-testid="pools-page">
      <PortalPageHeader art={ART.pools} icon={<Server />} title={i18nT('privateCrews.runners.title')} subtitle={i18nT('privateCrews.pools.subtitle')} actions={actions} />
      <div className="flex flex-col gap-3 px-4 md:px-6">
        {all.length > 0 && (
          <StatRow
            stats={[
              { label: i18nT('privateCrews.pools.stat_pools'), value: all.length },
              { label: i18nT('privateCrews.pools.stat_online'), value: online, tone: online ? 'ok' : 'warn' },
              { label: i18nT('privateCrews.pools.stat_free'), value: free },
              { label: i18nT('privateCrews.pools.waiting'), value: waiting, tone: waiting ? 'warn' : undefined },
            ]}
          />
        )}
        <ErrorNotice message={remove.isError ? errorText(remove.error, i18nT('privateCrews.pools.delete_failed')) : null} noHandoffReason="the portal runs no agent" />
        {pools.isPending ? <CardSkeletons count={2} /> : pools.isError ? (
          <ErrorNotice message={errorText(pools.error, i18nT('privateCrews.pools.load_failed'))} noHandoffReason="the portal runs no agent" />
        ) : all.length === 0 ? (
          <PortalEmpty art={ART.pools} icon={<Cpu size={28} />} title={i18nT('privateCrews.pools.empty_title')} body={i18nT('privateCrews.pools.empty_body')} action={addButton} />
        ) : (
          all.map((p, i) => (
            <PoolPanel key={p.id} pool={p} index={i} onEdit={() => setEditing(p)} onAddRunners={() => setEnrolling(p)} onDelete={() => { void askDelete(p) }} />
          ))
        )}
        <UnpooledRunners adding={addingRunner} onOpen={() => setAddingRunner(true)} onClose={() => setAddingRunner(false)} />
      </div>
      <PoolDialog open={creating || editing !== null} pool={editing} onClose={() => { setCreating(false); setEditing(null) }} onSaved={saved} />
      <TokenDialog pool={enrolling} onClose={() => setEnrolling(null)} onCreated={() => { if (enrolling) void client.invalidateQueries({ queryKey: QK.poolTokens(enrolling.id) }) }} />
      {confirmDialog}
    </div>
  )
}
