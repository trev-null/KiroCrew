/**
 * The sidebar's "Shared with you": the folders people shared with you on the
 * Private Shared Crews servers signed in here, and each folder's chats.
 *
 * A folder someone shared from their own sidebar keeps running on their
 * computer; its chats' turns are posted to the server (`private_servers/mirror.py`),
 * so here they read as the folder's sessions, with who spoke last. Opening one
 * makes a chat in that session on the folder's runner, copies in what was said
 * so far (`.../catch-up`), and the agent there is handed the turns it did not
 * run, so you continue where they left off. New chat starts a fresh session.
 *
 * Shows nothing when no folder is shared with you. Your own shared folders are
 * not listed: they are the folders in your sidebar.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueries, useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { MessageSquarePlus, Users } from 'lucide-react'
import { api, type PrivateServer, type PrivateServerFolder } from '../api/client'
import { useAppDispatch, useAppStore } from '../store'
import { refreshSlot } from '../store/chat/slotRefresh'
import { createChatForView, showCreatedChat } from '../lib/createdChatView'
import { privateServerErrorCode, privateServerRefusalText, usePrivateServers } from '../hooks/usePrivateServers'
import { fmtRelative } from '../i18n/format'
import Clickable from './Clickable'
import ErrorNotice from './ErrorNotice'
import { Btn, PanelSectionHeader } from './ui'
import { useSharing } from './ShareDialog'

export const foldersKey = (serverId: string) => ['private-servers', serverId, 'folders'] as const

/** The folder's picker id, as the server's environment rows name it. */
const choiceId = (serverId: string, folderId: string) => `${serverId}_${folderId}`

function useOpenInChat(serverId: string) {
  const dispatch = useAppDispatch()
  const store = useAppStore()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: async ({ folderId, session, title }: { folderId: string; session?: string; title?: string }) => {
      const view = await createChatForView(dispatch, store.getState, { defaultFolder: false })
      await api.setChatSlotEnvironment(view.slot.key, choiceId(serverId, folderId), session)
      if (session) {
        // The chat carries the shared session's name, as the sidebar lists it.
        if (title) await api.renameSlot(view.slot.key, title)
        const { added } = await api.privateServerCatchUp(serverId, folderId, session, view.slot.key)
        if (added || title) void dispatch(refreshSlot(view.slot.key))
      }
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
    <div className="pl-5" data-testid="folder-sessions">
      {rows.length === 0 ? (
        <p className="text-[12px] text-muted py-1">{t('components.privateServers.folders_no_sessions')}</p>
      ) : (
        <ul>
          {rows.map(s => (
            <li key={s.id} data-testid="folder-session-row">
              <Clickable
                className="flex flex-col min-w-0 rounded px-1.5 py-1 hover:bg-bg-hover cursor-pointer"
                onClick={() => { if (!open.isPending) open.mutate({ folderId: folder.id, session: s.id, title: s.title }) }}
                aria-busy={open.isPending}
                data-testid="folder-session-open"
              >
                <span className="text-[13px] text-text-strong truncate">{s.title || s.created_by.name || s.id}</span>
                <span className="text-[12px] text-muted truncate">
                  {s.last_sender
                    ? t('components.privateServers.folders_session_last', { name: s.last_sender.name || s.last_sender.email, when: fmtRelative(s.last_active_at * 1000) })
                    : t('components.privateServers.folders_session_started', { name: s.created_by.name || s.created_by.email })}
                </span>
              </Clickable>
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
  const [expanded, setExpanded] = useState(false)
  const open = useOpenInChat(serverId)
  return (
    <li data-testid="folder-row" data-folder={folder.id}>
      <div className="flex items-center gap-1">
        <Clickable
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 hover:bg-bg-hover cursor-pointer"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
          data-testid="folder-name"
        >
          <Users size={13} className="shrink-0 text-muted" aria-hidden />
          <span className="text-[13px] font-medium text-text-strong truncate">{folder.name}</span>
          <span className="text-[12px] text-muted truncate">{folder.owner.name || folder.owner.email}</span>
        </Clickable>
        <Btn
          className="!px-1.5"
          onClick={() => open.mutate({ folderId: folder.id })}
          busy={open.isPending}
          disabled={open.isPending || !folder.can_open}
          aria-label={t('components.privateServers.folders_new_chat_in', { name: folder.name })}
          data-testid="folder-new-chat"
        >
          <MessageSquarePlus className="lucide-inline" />
        </Btn>
      </div>
      {expanded && <Sessions serverId={serverId} folder={folder} />}
      {open.error && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(open.error))} testId="folder-error" askAgent />}
    </li>
  )
}

export default function SharedWithYou() {
  const { t } = useTranslation()
  const sharing = useSharing()
  const { servers } = usePrivateServers(sharing.available)
  const signedIn: PrivateServer[] = sharing.available ? servers.filter(s => s.signedIn) : []
  const lists = useQueries({
    queries: signedIn.map(s => ({
      queryKey: foldersKey(s.id),
      queryFn: () => api.privateServerFolders(s.id),
      staleTime: 30_000,
    })),
  })
  const [open, setOpen] = useState(true)
  const rows = signedIn.flatMap((server, i) => (lists[i]?.data?.folders ?? [])
    .filter(f => !f.mine)
    .map(folder => ({ server, folder })))
  if (rows.length === 0) return null
  const heading = t('components.share.shared_with_you')
  return (
    <section aria-label={heading} className="mx-2 mb-1" data-testid="shared-with-you">
      <Clickable className="block cursor-pointer" onClick={() => setOpen(v => !v)} aria-expanded={open} data-testid="shared-with-you-toggle">
        <PanelSectionHeader label={heading} count={rows.length} />
      </Clickable>
      {open && (
        <ul className="max-h-[40vh] overflow-y-auto">
          {rows.map(({ server, folder }) => <FolderRow key={`${server.id}:${folder.id}`} serverId={server.id} folder={folder} />)}
        </ul>
      )}
    </section>
  )
}
