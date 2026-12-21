/**
 * Shared folders: the folders the person owns or that are shared with them
 * (`GET /api/v1/folders`), each with its owner, pool and whether its runner is
 * running, kept, saved or stopped. A server without shared folders answers 404,
 * and the section is not drawn.
 */
import type { UseQueryResult } from '@tanstack/react-query'
import { FolderOpen } from 'lucide-react'
import ErrorNotice from '../../components/ErrorNotice'
import { i18nT } from '../../i18n/t'
import { errorText } from '../queries'
import { leaseStateLabel } from '../pools/poolModel'
import type { SharedFolder } from '../types'
import { EmptyLine, RowCard, RowIcon, SectionTitle } from './parts'

function folderState(folder: SharedFolder): string {
  if (!folder.lease_state || folder.lease_state === 'ended' || folder.lease_state === 'failed') return i18nT('privateCrews.home.folder_stopped')
  return leaseStateLabel(folder.lease_state)
}

function FolderRow({ folder }: { folder: SharedFolder }) {
  const owner = folder.mine ? i18nT('privateCrews.home.folder_yours') : folder.owner.name || folder.owner.email || ''
  const line = [owner, folder.pool_name, folderState(folder)].filter(Boolean).join(' · ')
  return (
    <div className="flex items-center gap-3" data-testid="folder-row">
      <RowIcon live={folder.lease_state === 'active'}><FolderOpen size={16} aria-hidden="true" /></RowIcon>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-text-strong" title={folder.name}>{folder.name}</div>
        <div className="truncate text-[12px] text-muted">{line}</div>
      </div>
    </div>
  )
}

export function FoldersSection({ folders }: { folders: UseQueryResult<SharedFolder[] | null> }) {
  if (folders.isPending || folders.data === null) return null
  const list = folders.data ?? []
  return (
    <section data-testid="home-folders">
      <SectionTitle label={i18nT('privateCrews.home.folders')} count={folders.data ? list.length : undefined} />
      {folders.isError ? (
        <ErrorNotice message={errorText(folders.error, i18nT('privateCrews.home.folders_failed'))} noHandoffReason="the portal runs no agent" />
      ) : list.length === 0 ? (
        <EmptyLine testId="no-folders">{i18nT('privateCrews.home.folders_none')}</EmptyLine>
      ) : (
        <RowCard>{list.map(f => <FolderRow key={f.id} folder={f} />)}</RowCard>
      )}
    </section>
  )
}
