/**
 * Audit log (administrators only): every sign-in, Crew change, share and
 * settings change the server recorded, newest first, a page at a time, read
 * as sentences: who did what, to which Crew or person, by name. The raw
 * action and ids stay one hover away for whoever needs to match them.
 */
import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { Download } from 'lucide-react'
import ErrorNotice from '../../components/ErrorNotice'
import SimpleSelect from '../../components/SimpleSelect'
import { Btn } from '../../components/ui'
import { i18nT } from '../../i18n/t'
import { portalApi } from '../api'
import { QK, errorText, useServerInfo } from '../queries'
import { ago, when } from '../time'
import type { AuditEntry, ProviderInfo } from '../types'
import { downloadBlob } from '../../utils/download'
import { auditCsv, detailPhrases, groupRuns, type AuditGroup } from './auditDetail'
import { ART, CardSkeletons, PortalEmpty, PortalPageHeader } from '../art'

const PAGE = 50

/** Every action the server writes to the log, and the catalog sentence it
 *  reads as (test_private_crews_audit_labels.py pins these against the
 *  server's audit calls). An action a newer server writes shows as recorded. */
export const ACTION_KEYS: Readonly<Record<string, string>> = {
  'account.create': 'privateCrews.auditAction.account_create',
  'account.reset': 'privateCrews.auditAction.account_reset',
  'auth.password_changed': 'privateCrews.auditAction.auth_password_changed',
  'auth.password_set': 'privateCrews.auditAction.auth_password_set',
  'auth.refused': 'privateCrews.auditAction.auth_refused',
  'auth.sign_in': 'privateCrews.auditAction.auth_sign_in',
  'auth.sign_out': 'privateCrews.auditAction.auth_sign_out',
  'connect.approve': 'privateCrews.auditAction.connect_approve',
  'connect.deny': 'privateCrews.auditAction.connect_deny',
  'connect.refused': 'privateCrews.auditAction.connect_refused',
  'crew.create': 'privateCrews.auditAction.crew_create',
  'crew.delete': 'privateCrews.auditAction.crew_delete',
  'crew.delete_failed': 'privateCrews.auditAction.crew_delete_failed',
  'crew.drained': 'privateCrews.auditAction.crew_drained',
  'crew.draining': 'privateCrews.auditAction.crew_draining',
  'crew.failed': 'privateCrews.auditAction.crew_failed',
  'crew.idle_stop': 'privateCrews.auditAction.crew_idle_stop',
  'crew.key_delivered': 'privateCrews.auditAction.crew_key_delivered',
  'crew.launch': 'privateCrews.auditAction.crew_launch',
  'crew.lease.release': 'privateCrews.auditAction.crew_lease_release',
  'crew.lease.start': 'privateCrews.auditAction.crew_lease_start',
  'crew.member_key': 'privateCrews.auditAction.crew_member_key',
  'crew.move': 'privateCrews.auditAction.crew_move',
  'crew.open': 'privateCrews.auditAction.crew_open',
  'crew.rename': 'privateCrews.auditAction.crew_rename',
  'crew.restart': 'privateCrews.auditAction.crew_restart',
  'crew.restarting': 'privateCrews.auditAction.crew_restarting',
  'crew.run_as': 'privateCrews.auditAction.crew_run_as',
  'crew.start': 'privateCrews.auditAction.crew_start',
  'crew.start_failed': 'privateCrews.auditAction.crew_start_failed',
  'crew.stop': 'privateCrews.auditAction.crew_stop',
  'crew.stopped': 'privateCrews.auditAction.crew_stopped',
  'crew.stopping': 'privateCrews.auditAction.crew_stopping',
  'crew.viewer.open': 'privateCrews.auditAction.crew_viewer_open',
  'folder.create': 'privateCrews.auditAction.folder_create',
  'folder.rename': 'privateCrews.auditAction.folder_rename',
  'folder.delete': 'privateCrews.auditAction.folder_delete',
  'folder.share': 'privateCrews.auditAction.folder_share',
  'folder.unshare': 'privateCrews.auditAction.folder_unshare',
  'folder.lease': 'privateCrews.auditAction.folder_lease',
  'folder.session_start': 'privateCrews.auditAction.folder_session_start',
  'folder.turn': 'privateCrews.auditAction.folder_turn',
  'harness_profile.remove': 'privateCrews.auditAction.harness_profile_remove',
  'harness_profile.set': 'privateCrews.auditAction.harness_profile_set',
  'lease.end': 'privateCrews.auditAction.lease_end',
  'lease.exec': 'privateCrews.auditAction.lease_exec',
  'lease.failed': 'privateCrews.auditAction.lease_failed',
  'lease.fork': 'privateCrews.auditAction.lease_fork',
  'lease.hold': 'privateCrews.auditAction.lease_hold',
  'lease.hold_set': 'privateCrews.auditAction.lease_hold_set',
  'lease.placed': 'privateCrews.auditAction.lease_placed',
  'lease.request': 'privateCrews.auditAction.lease_request',
  'lease.resume': 'privateCrews.auditAction.lease_resume',
  'lease.stop': 'privateCrews.auditAction.lease_stop',
  'lease.suspend': 'privateCrews.auditAction.lease_suspend',
  'lease.session_attach': 'privateCrews.auditAction.lease_session_attach',
  'lease.stream': 'privateCrews.auditAction.lease_stream',
  'lease.upload': 'privateCrews.auditAction.lease_upload',
  'member.kiro_key_removed': 'privateCrews.auditAction.member_kiro_key_removed',
  'member.kiro_key_set': 'privateCrews.auditAction.member_kiro_key_set',
  'member_group.create': 'privateCrews.auditAction.member_group_create',
  'member_group.delete': 'privateCrews.auditAction.member_group_delete',
  'member_group.update': 'privateCrews.auditAction.member_group_update',
  'member.role': 'privateCrews.auditAction.member_role',
  'member.secrets_deleted': 'privateCrews.auditAction.member_secrets_deleted',
  'member.status': 'privateCrews.auditAction.member_status',
  'metrics_token.create': 'privateCrews.auditAction.metrics_token_create',
  'metrics_token.revoke': 'privateCrews.auditAction.metrics_token_revoke',
  'compute_group.create': 'privateCrews.auditAction.compute_group_create',
  'compute_group.delete': 'privateCrews.auditAction.compute_group_delete',
  'compute_group.update': 'privateCrews.auditAction.compute_group_update',
  'pool.cloud_remove': 'privateCrews.auditAction.pool_cloud_remove',
  'pool.cloud_sandbox_fork': 'privateCrews.auditAction.pool_cloud_sandbox_fork',
  'pool.cloud_sandbox_start': 'privateCrews.auditAction.pool_cloud_sandbox_start',
  'pool.cloud_sandbox_stop': 'privateCrews.auditAction.pool_cloud_sandbox_stop',
  'pool.cloud_set': 'privateCrews.auditAction.pool_cloud_set',
  'pool.create': 'privateCrews.auditAction.pool_create',
  'pool.delete': 'privateCrews.auditAction.pool_delete',
  'pool.token_create': 'privateCrews.auditAction.pool_token_create',
  'pool.token_revoke': 'privateCrews.auditAction.pool_token_revoke',
  'pool.update': 'privateCrews.auditAction.pool_update',
  'runner.cloud_revoke': 'privateCrews.auditAction.runner_cloud_revoke',
  'runner.delete': 'privateCrews.auditAction.runner_delete',
  'runner.desktop_register': 'privateCrews.auditAction.runner_desktop_register',
  'runner.desktop_remove': 'privateCrews.auditAction.runner_desktop_remove',
  'runner.drain': 'privateCrews.auditAction.runner_drain',
  'runner.retire': 'privateCrews.auditAction.runner_retire',
  'runner.retired': 'privateCrews.auditAction.runner_retired',
  'runner.enroll': 'privateCrews.auditAction.runner_enroll',
  'runner.register': 'privateCrews.auditAction.runner_register',
  'runner.register_refused': 'privateCrews.auditAction.runner_register_refused',
  'runner.registration_token': 'privateCrews.auditAction.runner_registration_token',
  'runner.rotate': 'privateCrews.auditAction.runner_rotate',
  'runner.undrain': 'privateCrews.auditAction.runner_undrain',
  'runner.update': 'privateCrews.auditAction.runner_update',
  'runner.work_failed': 'privateCrews.auditAction.runner_work_failed',
  'runner.work_lost': 'privateCrews.auditAction.runner_work_lost',
  'secret.create': 'privateCrews.auditAction.secret_create',
  'secret.delete': 'privateCrews.auditAction.secret_delete',
  'secret.mount': 'privateCrews.auditAction.secret_mount',
  'secret.update': 'privateCrews.auditAction.secret_update',
  'shared_session.create': 'privateCrews.auditAction.shared_session_create',
  'shared_session.rename': 'privateCrews.auditAction.shared_session_rename',
  'shared_session.delete': 'privateCrews.auditAction.shared_session_delete',
  'shared_session.share': 'privateCrews.auditAction.shared_session_share',
  'shared_session.unshare': 'privateCrews.auditAction.shared_session_unshare',
  'shared_session.lease': 'privateCrews.auditAction.shared_session_lease',
  'shared_session.turn': 'privateCrews.auditAction.shared_session_turn',
  'settings.revert': 'privateCrews.auditAction.settings_revert',
  'settings.save': 'privateCrews.auditAction.settings_save',
  'settings.test': 'privateCrews.auditAction.settings_test',
  'setup.complete': 'privateCrews.auditAction.setup_complete',
  'setup.refused': 'privateCrews.auditAction.setup_refused',
  'share.add': 'privateCrews.auditAction.share_add',
  'share.claim': 'privateCrews.auditAction.share_claim',
  'share.remove': 'privateCrews.auditAction.share_remove',
  'token.create': 'privateCrews.auditAction.token_create',
  'token.delete': 'privateCrews.auditAction.token_delete',
}

/** The filter's categories: an action prefix the server matches. */
const CATEGORIES: { prefix: string; key: string }[] = [
  { prefix: '', key: 'privateCrews.audit.cat_all' },
  { prefix: 'auth.', key: 'privateCrews.audit.cat_auth' },
  { prefix: 'member.', key: 'privateCrews.audit.cat_member' },
  { prefix: 'pool.', key: 'privateCrews.audit.cat_pool' },
  { prefix: 'lease.', key: 'privateCrews.audit.cat_lease' },
  { prefix: 'runner.', key: 'privateCrews.audit.cat_runner' },
  { prefix: 'settings.', key: 'privateCrews.audit.cat_settings' },
  { prefix: 'token.', key: 'privateCrews.audit.cat_token' },
]

export function actionLabel(action: string): string {
  const key = ACTION_KEYS[action]
  return key ? i18nT(key) : action
}

type Tone = 'danger' | 'quiet' | 'accent'

function toneOf(action: string): Tone {
  if (action.endsWith('refused') || action.endsWith('failed') || action.endsWith('_lost') || action.includes('delete') || action.includes('remove')) return 'danger'
  if (action.startsWith('auth.')) return 'quiet'
  return 'accent'
}

const DOT: Record<Tone, string> = { danger: 'bg-danger', quiet: 'bg-muted', accent: 'bg-accent' }

/** The time windows the log can be cut to, in seconds back from now (0: all of it). */
const WINDOWS: { seconds: number; key: string }[] = [
  { seconds: 0, key: 'privateCrews.audit.window_all' },
  { seconds: 86_400, key: 'privateCrews.audit.window_day' },
  { seconds: 7 * 86_400, key: 'privateCrews.audit.window_week' },
  { seconds: 30 * 86_400, key: 'privateCrews.audit.window_month' },
]

/** The most rows one export reads, a page at a time. */
const EXPORT_MAX = 5000

function AuditRow({ group, labels, providers, index }: { group: AuditGroup; labels: Record<string, string>; providers: readonly ProviderInfo[]; index: number }) {
  const { entry, count } = group
  const detail = detailPhrases(entry, labels, providers)
  // A sign-in names its own actor as its target: said once.
  const target = entry.target && entry.target !== entry.actor ? labels[entry.target] ?? entry.target : ''
  const tone = toneOf(entry.action)
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, delay: Math.min(index, 12) * 0.02 }}
      className="flex items-start gap-3"
      data-testid="audit-row"
    >
      <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[tone]}`} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-text">
          <span className="font-semibold text-text-strong" title={entry.actor ?? undefined}>{entry.actor_label || entry.actor || i18nT('privateCrews.audit.system')}</span>
          {' '}
          <span className={tone === 'danger' ? 'text-danger-ink' : ''} title={entry.action} data-testid="audit-action">{actionLabel(entry.action)}</span>
          {target && (
            <>
              {' · '}
              <span className="font-medium text-text-strong" title={entry.target ?? undefined}>{target}</span>
            </>
          )}
          {count > 1 && (
            <span className="ml-1.5 text-muted" data-testid="audit-repeat">{i18nT('privateCrews.audit.repeated', { n: count })}</span>
          )}
        </div>
        {detail.length > 0 && (
          <div className="mt-0.5 text-[12px] text-muted" data-testid="audit-detail">{detail.join(' · ')}</div>
        )}
      </div>
      <div className="shrink-0 text-right text-[12px] text-muted" title={count > 1 ? `${when(group.oldest)} – ${when(entry.at)}` : when(entry.at)}>{ago(entry.at)}</div>
    </motion.div>
  )
}

export function AuditPage() {
  const [actor, setActor] = useState('')
  const [category, setCategory] = useState('')
  const [span, setSpan] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  // The window's start, fixed when it is picked, so the query key holds still.
  const [since, setSince] = useState(0)
  const members = useQuery({ queryKey: QK.members, queryFn: portalApi.listMembers, staleTime: 60_000 })
  const audit = useInfiniteQuery({
    queryKey: QK.audit(actor, category, since),
    queryFn: ({ pageParam }) => portalApi.audit(pageParam, PAGE, { actor, action: category, since }),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor ?? undefined,
  })
  const entries = audit.data?.pages.flatMap(p => p.entries) ?? []
  const labels = Object.assign({}, ...(audit.data?.pages.map(p => p.labels) ?? [])) as Record<string, string>
  const people = members.data ?? []
  const providers = useServerInfo().data?.providers ?? []
  const filtered = actor !== '' || category !== '' || span !== 0
  const groups = groupRuns(entries, labels, providers)
  const pickWindow = (value: string) => {
    const seconds = Number(value)
    setSpan(seconds)
    setSince(seconds ? Math.floor(Date.now() / 1000) - seconds : 0)
  }
  const exportCsv = async () => {
    setExporting(true)
    setExportError('')
    try {
      const rows: AuditEntry[] = []
      const names: Record<string, string> = {}
      let cursor: string | null = null
      do {
        const page = await portalApi.audit(cursor, 500, { actor, action: category, since })
        rows.push(...page.entries)
        Object.assign(names, page.labels)
        cursor = page.nextCursor
      } while (cursor !== null && rows.length < EXPORT_MAX)
      const stamp = new Date().toISOString().slice(0, 10)
      downloadBlob(new Blob([auditCsv(rows, names, actionLabel, providers)], { type: 'text/csv;charset=utf-8' }), `audit-log-${stamp}.csv`)
    } catch (err) {
      setExportError(errorText(err, i18nT('privateCrews.audit.export_failed')))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8" data-testid="audit-page">
      <PortalPageHeader art={ART.audit} title={i18nT('privateCrews.audit.title')} subtitle={i18nT('privateCrews.audit.subtitle')} />
      <div className="px-4 md:px-6">
        <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="audit-filters">
          <div className="min-w-0 flex-1 sm:max-w-[240px]">
            <SimpleSelect
              aria-label={i18nT('privateCrews.audit.filter_actor')}
              options={['', ...people.map(m => m.id)]}
              optionLabels={[i18nT('privateCrews.audit.anyone'), ...people.map(m => m.name || m.email)]}
              value={actor}
              onChange={setActor}
            />
          </div>
          <div className="min-w-0 flex-1 sm:max-w-[200px]">
            <SimpleSelect
              aria-label={i18nT('privateCrews.audit.filter_category')}
              options={CATEGORIES.map(c => c.prefix)}
              optionLabels={CATEGORIES.map(c => i18nT(c.key))}
              value={category}
              onChange={setCategory}
            />
          </div>
          <div className="min-w-0 flex-1 sm:max-w-[200px]">
            <SimpleSelect
              aria-label={i18nT('privateCrews.audit.filter_window')}
              options={WINDOWS.map(w => String(w.seconds))}
              optionLabels={WINDOWS.map(w => i18nT(w.key))}
              value={String(span)}
              onChange={pickWindow}
            />
          </div>
          <Btn className="sm:ml-auto" busy={exporting} disabled={exporting || entries.length === 0} onClick={() => { void exportCsv() }} data-testid="audit-export">
            <Download className="lucide-inline" aria-hidden="true" />
            {i18nT('privateCrews.audit.export')}
          </Btn>
        </div>
        <ErrorNotice message={exportError || null} onDismiss={() => setExportError('')} className="mb-3" noHandoffReason="the portal runs no agent" />
        {audit.isPending ? <CardSkeletons count={4} /> : audit.isError && entries.length === 0 ? (
          <ErrorNotice message={errorText(audit.error, i18nT('privateCrews.audit.load_failed'))} noHandoffReason="the portal runs no agent" />
        ) : entries.length === 0 ? (
          <PortalEmpty
            art={ART.audit}
            title={filtered ? i18nT('privateCrews.audit.empty_filtered') : i18nT('privateCrews.audit.empty')}
            action={filtered ? <Btn onClick={() => { setActor(''); setCategory(''); pickWindow('0') }}>{i18nT('privateCrews.audit.clear_filters')}</Btn> : undefined}
          />
        ) : (
          <>
            <div data-settings-box="" className="overflow-hidden rounded-xl border border-border bg-card [&>*]:px-4 [&>*]:py-2.5 [&>*:not(:first-child)]:border-t [&>*:not(:first-child)]:border-border">
              {groups.map((g, i) => <AuditRow key={g.entry.id} group={g} labels={labels} providers={providers} index={i} />)}
            </div>
            {audit.isFetchNextPageError && <ErrorNotice message={errorText(audit.error, i18nT('privateCrews.audit.load_failed'))} className="mt-3" noHandoffReason="the portal runs no agent" />}
            {audit.hasNextPage && (
              <div className="mt-3 flex justify-center">
                <Btn busy={audit.isFetchingNextPage} onClick={() => { void audit.fetchNextPage() }} data-testid="audit-more">{i18nT('privateCrews.audit.more')}</Btn>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
