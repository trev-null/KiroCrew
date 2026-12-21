/**
 * The shared folders on a connected private server, managed from this computer.
 *
 * A shared folder lives on one of the server's runner pools: its files, and the
 * agents of every chat in it, run on the folder's runner, so a chat keeps going
 * while this computer sleeps. Everyone it is shared with opens the same folder
 * and the same conversations. Here a person makes a folder on a pool, shares it
 * by email, opens one of its sessions or starts a new chat in it, and deletes a
 * folder they own.
 *
 * Opening a session makes a chat and binds it to the folder and that session
 * (`PUT /api/chat/slots/{slot}/environment` with `folderSession`), then shows it.
 * Routes: `handlers/private_server_folders.py`.
 */
import { useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FolderPlus, MessageSquarePlus, Share2, Trash2, Users } from 'lucide-react'
import { api, type PrivateServerFolder, type PrivateServerFolderShare } from '../api/client'
import { useAppDispatch, useAppStore } from '../store'
import { createChatForView, showCreatedChat } from '../lib/createdChatView'
import { privateServerErrorCode, privateServerRefusalText } from '../hooks/usePrivateServers'
import { fmtRelative } from '../i18n/format'
import { useConfirm } from './ConfirmDialog'
import Clickable from './Clickable'
import ErrorNotice from './ErrorNotice'
import { Badge, Btn, Input, PanelSectionHeader } from './ui'
import { NativeSelect } from './ui/native-select'

export const foldersKey = (serverId: string) => ['private-servers', serverId, 'folders'] as const

/** The folder's picker id, as the server's environment rows name it. */
const choiceId = (serverId: string, folderId: string) => `${serverId}_${folderId}`

/** Emails typed into one box, split on commas, spaces or new lines. */
function emailsOf(text: string): PrivateServerFolderShare[] {
  return text.split(/[\s,;]+/).map(e => e.trim()).filter(e => e.includes('@')).map(id => ({ type: 'email' as const, id }))
}

function useOpenInChat(serverId: string) {
  const dispatch = useAppDispatch()
  const store = useAppStore()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: async ({ folderId, session }: { folderId: string; session?: string }) => {
      const view = await createChatForView(dispatch, store.getState, { defaultFolder: false })
      await api.setChatSlotEnvironment(view.slot.key, choiceId(serverId, folderId), session)
      showCreatedChat(view, route => { navigate(route); return true })
    },
  })
}

function Sessions({ serverId, folder }: { serverId: string; folder: PrivateServerFolder }) {
  const { t } = useTranslation()
  const sessions = useQuery({
    queryKey: [...foldersKey(serverId), folder.id, 'sessions'],
    queryFn: () => api.privateServerFolderSessions(serverId, folder.id),
  })
  const open = useOpenInChat(serverId)
  if (sessions.isLoading) return null
  if (sessions.isError || !sessions.data) {
    return <ErrorNotice variant="inline" impact="partial" message={privateServerRefusalText(privateServerErrorCode(sessions.error))} testId="folder-sessions-failed" askAgent />
  }
  const rows = sessions.data.sessions
  return (
    <div className="mt-2" data-testid="folder-sessions">
      {rows.length === 0 ? (
        <p className="text-[12px] text-muted">{t('components.privateServers.folders_no_sessions')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map(s => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 py-1.5" data-testid="folder-session-row">
              <span className="text-[13px] text-text-strong min-w-0 flex-1 truncate">{s.title || s.created_by.name || s.id}</span>
              <span className="text-[12px] text-muted">
                {s.last_sender
                  ? t('components.privateServers.folders_session_last', { name: s.last_sender.name || s.last_sender.email, when: fmtRelative(s.last_active_at * 1000) })
                  : t('components.privateServers.folders_session_started', { name: s.created_by.name || s.created_by.email })}
              </span>
              <Btn onClick={() => open.mutate({ folderId: folder.id, session: s.id })} busy={open.isPending} disabled={open.isPending} data-testid="folder-session-open">
                {t('components.privateServers.folders_open')}
              </Btn>
            </li>
          ))}
        </ul>
      )}
      {open.error && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(open.error))} testId="folder-open-error" askAgent />}
    </div>
  )
}

function FolderRow({ serverId, folder }: { serverId: string; folder: PrivateServerFolder }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
  const shareId = useId()
  const [expanded, setExpanded] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [emails, setEmails] = useState('')
  const refresh = () => void queryClient.invalidateQueries({ queryKey: foldersKey(serverId) })
  const open = useOpenInChat(serverId)
  const share = useMutation({
    mutationFn: (shares: PrivateServerFolderShare[]) => api.privateServerShareFolder(serverId, folder.id, shares),
    onSuccess: () => { setSharing(false); setEmails(''); refresh() },
  })
  const remove = useMutation({ mutationFn: () => api.privateServerDeleteFolder(serverId, folder.id), onSuccess: refresh })
  const kept: PrivateServerFolderShare[] = (folder.shares ?? []).map(s => ({ type: s.type, id: s.id }))
  const submitShare = (e: FormEvent) => {
    e.preventDefault()
    const added = emailsOf(emails)
    if (added.length) share.mutate([...kept, ...added])
  }
  const askDelete = async () => {
    const ok = await confirm({
      title: t('components.privateServers.folders_delete_title', { name: folder.name }),
      body: t('components.privateServers.folders_delete_body'),
      confirmLabel: t('components.privateServers.folders_delete'),
      danger: true,
    })
    if (ok) remove.mutate()
  }
  const sharedWith = (folder.shares ?? []).map(s => s.name || s.email || s.id)
  const failed = share.error ?? remove.error ?? open.error
  return (
    <li className="py-2" data-testid="folder-row" data-folder={folder.id}>
      <div className="flex flex-wrap items-center gap-2">
        <Clickable className="text-[13px] font-medium text-text-strong min-w-0 flex-1 basis-[8rem] truncate cursor-pointer" onClick={() => setExpanded(v => !v)} aria-expanded={expanded} data-testid="folder-name">
          {folder.name}
        </Clickable>
        {folder.pool_name && <Badge variant="muted" className="text-[12px] px-1.5 py-0">{folder.pool_name}</Badge>}
        {!folder.mine && (
          <span className="text-[12px] text-muted">{t('components.privateServers.folders_owner', { name: folder.owner.name || folder.owner.email })}</span>
        )}
        <div className="flex items-center gap-2 ml-auto">
          <Btn onClick={() => open.mutate({ folderId: folder.id })} busy={open.isPending} disabled={open.isPending || !folder.can_open} data-testid="folder-new-chat">
            <MessageSquarePlus className="lucide-inline" /> {t('components.privateServers.folders_new_chat')}
          </Btn>
          {folder.can_manage && !sharing && (
            <Btn onClick={() => setSharing(true)} data-testid="folder-share">
              <Share2 className="lucide-inline" /> {t('components.privateServers.folders_share')}
            </Btn>
          )}
          {folder.can_manage && (
            <Btn onClick={() => void askDelete()} busy={remove.isPending} aria-label={t('components.privateServers.folders_delete_label', { name: folder.name })} data-testid="folder-delete">
              <Trash2 className="lucide-inline" />
            </Btn>
          )}
        </div>
      </div>
      {sharedWith.length > 0 && (
        <p className="mt-1 text-[12px] text-muted flex items-center gap-1" data-testid="folder-shared-with">
          <Users className="lucide-inline" /> {sharedWith.join(', ')}
        </p>
      )}
      {sharing && (
        <form onSubmit={submitShare} className="mt-2 flex flex-wrap items-end gap-2" data-testid="folder-share-form">
          <label htmlFor={shareId} className="block text-[12px] text-muted flex-1 basis-[14rem]">
            {t('components.privateServers.folders_share_with')}
            <Input id={shareId} type="text" autoComplete="off" spellCheck={false} value={emails} onChange={e => setEmails(e.target.value)} className="mt-1 block w-full" placeholder={t('components.privateServers.folders_email_placeholder')} data-testid="folder-share-emails" />
          </label>
          <Btn type="button" onClick={() => { setSharing(false); setEmails('') }}>{t('components.privateServers.cancel')}</Btn>
          <Btn primary type="submit" busy={share.isPending} disabled={share.isPending || emailsOf(emails).length === 0} data-testid="folder-share-save">
            {t('components.privateServers.folders_share')}
          </Btn>
        </form>
      )}
      {expanded && <Sessions serverId={serverId} folder={folder} />}
      {failed && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(failed))} testId="folder-error" askAgent />}
      {confirmDialog}
    </li>
  )
}

function NewFolder({ serverId, pools, onDone }: { serverId: string; pools: { id: string; name: string }[]; onDone: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const nameId = useId()
  const poolId = useId()
  const shareId = useId()
  const [name, setName] = useState('')
  const [pool, setPool] = useState(pools[0]?.id ?? '')
  const [emails, setEmails] = useState('')
  const create = useMutation({
    mutationFn: () => api.privateServerCreateFolder(serverId, { name: name.trim(), poolId: pool, shareWith: emailsOf(emails) }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: foldersKey(serverId) }); onDone() },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim() && pool) create.mutate()
  }
  return (
    <form onSubmit={submit} className="mt-2 space-y-2" data-testid="folder-create-form">
      <label htmlFor={nameId} className="block text-[12px] text-muted">
        {t('components.privateServers.folders_name')}
        <Input id={nameId} type="text" autoComplete="off" maxLength={64} value={name} onChange={e => setName(e.target.value)} className="mt-1 block w-full max-w-md" data-testid="folder-create-name" />
      </label>
      <label htmlFor={poolId} className="block text-[12px] text-muted">
        {t('components.privateServers.folders_pool')}
        <NativeSelect id={poolId} value={pool} onChange={e => setPool(e.target.value)} wrapperStyle={{ maxWidth: '28rem', marginTop: 4 }} data-testid="folder-create-pool">
          {pools.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
      </label>
      <label htmlFor={shareId} className="block text-[12px] text-muted">
        {t('components.privateServers.folders_share_with')}
        <Input id={shareId} type="text" autoComplete="off" spellCheck={false} value={emails} onChange={e => setEmails(e.target.value)} className="mt-1 block w-full max-w-md" placeholder={t('components.privateServers.folders_email_placeholder')} data-testid="folder-create-emails" />
      </label>
      <div className="flex justify-end gap-2">
        <Btn type="button" onClick={onDone}>{t('components.privateServers.cancel')}</Btn>
        <Btn primary type="submit" busy={create.isPending} disabled={create.isPending || !name.trim() || !pool} data-testid="folder-create-save">
          {t('components.privateServers.folders_create')}
        </Btn>
      </div>
      {create.error && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(create.error))} testId="folder-create-error" />}
    </form>
  )
}

export default function PrivateServerFolders({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation()
  const [making, setMaking] = useState(false)
  const folders = useQuery({ queryKey: foldersKey(serverId), queryFn: () => api.privateServerFolders(serverId) })
  if (folders.isLoading) return null
  if (folders.isError || !folders.data) {
    return <ErrorNotice variant="inline" impact="partial" message={privateServerRefusalText(privateServerErrorCode(folders.error))} testId="folders-failed" askAgent />
  }
  const { folders: rows, pools } = folders.data
  if (rows.length === 0 && pools.length === 0) return null
  const heading = t('components.privateServers.folders_heading', { name: serverName })
  return (
    <section aria-label={heading} data-testid="private-server-folders">
      <PanelSectionHeader
        label={heading}
        count={rows.length}
        trailing={!making && pools.length > 0 ? (
          <Btn onClick={() => setMaking(true)} data-testid="folder-create">
            <FolderPlus className="lucide-inline" /> {t('components.privateServers.folders_new')}
          </Btn>
        ) : undefined}
      />
      {making && <NewFolder serverId={serverId} pools={pools} onDone={() => setMaking(false)} />}
      {rows.length === 0 && !making ? (
        <p className="text-[12px] text-muted">{t('components.privateServers.folders_empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map(f => <FolderRow key={f.id} serverId={serverId} folder={f} />)}
        </ul>
      )}
    </section>
  )
}
