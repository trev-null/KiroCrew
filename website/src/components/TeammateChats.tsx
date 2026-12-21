/**
 * The chats other people started in a sidebar folder you share, drawn in that
 * folder (`folderBlocks`). Each names who started it; a click opens it as a chat
 * of yours in the same folder, continuing where they left off, and from then on
 * that chat's own row stands for it.
 *
 * The gateway answers for every shared folder at once
 * (`private_servers/sharing.py`, `teammate_chats`) and leaves out the chats you
 * started and the ones already open here.
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import type { TeammateChats } from '../api/client/instances'
import { privateServerErrorCode, privateServerRefusalText } from '../hooks/usePrivateServers'
import { fmtRelative } from '../i18n/format'
import Clickable from './Clickable'
import ErrorNotice from './ErrorNotice'
import { useSharing } from './ShareDialog'
import { TEAMMATE_CHATS_KEY, useOpenInChat } from './SharedWithYou'

/** As often as the gateway reads teammates' turns (`incoming.POLL_SECONDS`). */
const REFRESH_MS = 15_000

/** Teammates' chats by sidebar folder id; empty while no folder is shared. */
export function useTeammateChats(): ReadonlyMap<string, TeammateChats> {
  const sharing = useSharing()
  const enabled = sharing.available && sharing.folders.size > 0
  const { data } = useQuery({
    queryKey: TEAMMATE_CHATS_KEY,
    queryFn: () => api.privateServerTeammateChats(),
    enabled,
    retry: false,
    refetchInterval: REFRESH_MS,
  })
  return useMemo(() => new Map(enabled ? Object.entries(data?.folders ?? {}) : []), [enabled, data])
}

export function TeammateChatRows({ folderId, chats }: { folderId: string; chats: TeammateChats }) {
  const { t } = useTranslation()
  const open = useOpenInChat(chats.serverId)
  return (
    <>
      <ul data-testid={`teammate-chats-${folderId}`}>
        {chats.sessions.map(s => {
          const starter = s.created_by.name || s.created_by.email
          const busy = open.isPending && open.variables?.session === s.id
          return (
            <li key={s.id}>
              <Clickable
                className="flex flex-col min-w-0 rounded-md pl-3.5 pr-3 py-1.5 hover:bg-bg-hover cursor-pointer"
                onClick={() => {
                  if (!open.isPending) open.mutate({ folderId: chats.folderId, session: s.id, title: s.title, localFolderId: folderId })
                }}
                aria-busy={busy}
                data-testid="teammate-chat-open"
              >
                <span className="text-[13px] text-text-strong truncate">{s.title || starter || s.id}</span>
                <span className="flex min-w-0 gap-2 text-[12px] text-muted">
                  <span className="truncate">{t('components.privateServers.folders_session_started', { name: starter })}</span>
                  <span className="ml-auto shrink-0">{fmtRelative(s.last_active_at * 1000)}</span>
                </span>
              </Clickable>
            </li>
          )
        })}
      </ul>
      {open.error && <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(open.error))} testId="teammate-chat-error" askAgent />}
    </>
  )
}
