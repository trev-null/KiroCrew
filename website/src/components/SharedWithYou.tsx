/**
 * The sidebar's "Shared with you": the sessions and folders people shared with
 * you on the Private Shared Crews servers signed in here. A session is one chat
 * shared on its own, and opens with a click; a folder unfolds to its chats.
 *
 * A folder someone shared from their own sidebar keeps running on their
 * computer; its chats' turns are posted to the server (`private_servers/mirror.py`),
 * so here they read as the folder's sessions, with who spoke last. Opening one
 * makes a chat in that session on the folder's runner, copies in what was said
 * so far (`.../catch-up`), and the agent there is handed the turns it did not
 * run, so you continue where they left off. New chat starts a fresh session.
 *
 * Shows nothing when nothing is shared with you. What you share yourself is not
 * listed: it is already in your sidebar, where a folder you share also shows the
 * chats other people started in it (`TeammateChats.tsx`).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Folder, MessageSquare, MessageSquarePlus } from 'lucide-react'
import { api, type PrivateServer, type PrivateServerFolder, type PrivateServerFolderSession } from '../api/client'
import { useAppDispatch, useAppStore } from '../store'
import { refreshSlot } from '../store/chat/slotRefresh'
import { createChatForView, showCreatedChat } from '../lib/createdChatView'
import { privateServerErrorCode, privateServerRefusalText, usePrivateServers } from '../hooks/usePrivateServers'
import { fmtRelative } from '../i18n/format'
import Clickable from './Clickable'
import ErrorNotice from './ErrorNotice'
import { Btn, PanelSectionHeader } from './ui'
import { expectSlotEnvironment, publishSlotEnvironment, slotEnvironmentQueryKey } from './sessionEnvironmentHooks'
import { SHARES_KEY, useSharing } from './ShareDialog'

export const foldersKey = (serverId: string) => ['private-servers', serverId, 'folders'] as const

/** The chats other people started in the folders you share (`TeammateChats.tsx`). */
export const TEAMMATE_CHATS_KEY = [...SHARES_KEY, 'chats'] as const

/** The folder's picker id, as the server's environment rows name it. */
const choiceId = (serverId: string, folderId: string) => `${serverId}_${folderId}`

/** A folder's lease is on its runner in these states (`folder_choices.PLACED_LEASE_STATES`). */
const PLACED = ['active', 'held']

/** Bind the new chat, already on screen, to the folder. Its chip names the folder's
 *  pool and runner as the sidebar lists them until the gateway answers. */
async function placeChat(queryClient: QueryClient, slot: string, serverId: string, folderId: string, session?: string) {
  const profile = choiceId(serverId, folderId)
  const folder = queryClient.getQueryData<{ folders: PrivateServerFolder[] }>(foldersKey(serverId))?.folders.find(f => f.id === folderId)
  if (folder?.pool_name) {
    const runner = PLACED.includes(folder.lease_state ?? '') ? folder.runner_name ?? '' : ''
    await expectSlotEnvironment(queryClient, slot, { profile, provider: 'private_server_folder', runs_on: { pool: folder.pool_name, runner, server: '' } })
  }
  try {
    await publishSlotEnvironment(queryClient, slot, await api.setChatSlotEnvironment(slot, profile, session))
  } catch (error) {
    // Not bound: the chat stays on this machine, so read that back.
    void queryClient.resetQueries({ queryKey: slotEnvironmentQueryKey(slot) })
    throw error
  }
}

/** Start a chat in a shared folder, or continue one of its sessions; `localFolderId` is the sidebar folder to file it in. */
export function useOpenInChat(serverId: string) {
  const queryClient = useQueryClient()
  const dispatch = useAppDispatch()
  const store = useAppStore()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: async ({ folderId, session, title, localFolderId }: { folderId: string; session?: string; title?: string; localFolderId?: string }) => {
      const view = await createChatForView(dispatch, store.getState, { defaultFolder: false, folder_id: localFolderId })
      await placeChat(queryClient, view.slot.key, serverId, folderId, session)
      if (session) {
        // The chat carries the shared session's name, as the sidebar lists it.
        if (title) await api.renameSlot(view.slot.key, title)
        const { added } = await api.privateServerCatchUp(serverId, folderId, session, view.slot.key)
        if (added || title) void dispatch(refreshSlot(view.slot.key))
      }
      showCreatedChat(view, route => { navigate(route); return true })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: TEAMMATE_CHATS_KEY }),
  })
}

/** Who last spoke in the chat and when, or who started it. */
function SessionLine({ session: s }: { session: PrivateServerFolderSession }) {
  const { t } = useTranslation()
  return (
    <span className="text-[12px] text-muted truncate">
      {s.last_sender
        ? t('components.privateServers.folders_session_last', { name: s.last_sender.name || s.last_sender.email, when: fmtRelative(s.last_active_at * 1000) })
        : t('components.privateServers.folders_session_started', { name: s.created_by.name || s.created_by.email })}
    </span>
  )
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
                <SessionLine session={s} />
              </Clickable>
            </li>
          ))}
        </ul>
      )}
      {open.error && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(open.error))} testId="folder-open-error" askAgent />}
    </div>
  )
}

/** One chat shared on its own: a click continues it. */
function SessionRow({ serverId, shared, session }: { serverId: string; shared: PrivateServerFolder; session: PrivateServerFolderSession }) {
  const open = useOpenInChat(serverId)
  return (
    <li data-testid="shared-session-row">
      <Clickable
        className="flex min-w-0 items-start gap-1.5 rounded px-1.5 py-1 hover:bg-bg-hover cursor-pointer"
        onClick={() => { if (!open.isPending) open.mutate({ folderId: shared.id, session: session.id, title: shared.name }) }}
        aria-busy={open.isPending}
        data-testid="shared-session-open"
      >
        <MessageSquare size={13} className="mt-[3px] shrink-0 text-muted" aria-hidden />
        <span className="flex min-w-0 flex-col">
          <span className="text-[13px] font-medium text-text-strong truncate">{shared.name}</span>
          <SessionLine session={session} />
        </span>
      </Clickable>
      {open.error && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(open.error))} testId="shared-session-error" askAgent />}
    </li>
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
          <Folder size={13} className="shrink-0 text-muted" aria-hidden />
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
    .sort((a, b) => Number(b.folder.kind === 'session') - Number(a.folder.kind === 'session'))
  if (rows.length === 0) return null
  const heading = t('components.share.shared_with_you')
  return (
    <section aria-label={heading} className="mx-2 mb-1" data-testid="shared-with-you">
      <Clickable className="block cursor-pointer" onClick={() => setOpen(v => !v)} aria-expanded={open} data-testid="shared-with-you-toggle">
        <PanelSectionHeader label={heading} count={rows.length} />
      </Clickable>
      {open && (
        <ul className="max-h-[40vh] overflow-y-auto">
          {rows.map(({ server, folder }) => folder.session
            ? <SessionRow key={`${server.id}:${folder.id}`} serverId={server.id} shared={folder} session={folder.session} />
            : <FolderRow key={`${server.id}:${folder.id}`} serverId={server.id} folder={folder} />)}
        </ul>
      )}
    </section>
  )
}
