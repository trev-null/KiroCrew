/**
 * Settings → Session Environments → Kiro Crew Server: the Private Shared Crews
 * servers this gateway connected to, and the one place they are managed.
 * Rendered by the Provider choice of `SessionEnvironmentsCard`, so only while
 * the Session Environments preview is on.
 *
 * One card per server you signed in to, shown by its address with who you are
 * signed in as under it, with whether that server may run your own work on
 * this computer (`PrivateServerDesktopRunner`). There is no profile to build: the card shows whether
 * your own setup (the agent sign-ins in Settings → Agent Harness) is shared with
 * that server, one switch, and which harnesses that covers
 * (`PrivateServerHarnessSignIns`), then the secrets its chats start with
 * (`PrivateServerSecrets`). With no server yet the section opens on the
 * sign-in steps, in place, so there is nothing to add first. Sign-in, Connect
 * again and Connect a server all open in the page (`ConnectPrivateServerDialog`
 * inline), never over it. Sharing is not here: a folder or a chat is shared from
 * its own right-click Share (`ShareDialog`), and folders others shared show in
 * the sidebar's sessions list (`chat-sidebar/sharedRows`).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw, Server, Unplug } from 'lucide-react'
import { api, type PrivateServer } from '../../api/client'
import {
  PRIVATE_SERVERS_KEY, privateServerErrorCode, privateServerRefusalText, usePrivateServers,
} from '../../hooks/usePrivateServers'
import { fmtNumber } from '../../i18n/format'
import ConnectPrivateServerDialog, { ServerMark } from '../../components/ConnectPrivateServerDialog'
import PrivateServerHarnessSignIns from '../../components/PrivateServerHarnessSignIns'
import PrivateServerDesktopRunner from '../../components/PrivateServerDesktopRunner'
import PrivateServerIdle from '../../components/PrivateServerIdle'
import PrivateServerSecrets from '../../components/PrivateServerSecrets'
import { useConfirm } from '../../components/ConfirmDialog'
import ErrorNotice from '../../components/ErrorNotice'
import { Btn, PanelSectionHeader } from '../../components/ui'

/** A server is named by its address (`localhost:8443`), not by what
 *  the server calls itself: two servers may share a product name. */
function serverHost(server: PrivateServer): string {
  try { return new URL(server.url).host } catch { return server.url }
}

const poolsKey = (serverId: string) => ['private-servers', serverId, 'pools'] as const

/** What the server lends you, read-only: its runners and how many are free. */
function ServerRunners({ server }: { server: PrivateServer }) {
  const { t } = useTranslation()
  const pools = useQuery({ queryKey: poolsKey(server.id), queryFn: () => api.privateServerPools(server.id) })
  if (pools.isLoading) return null
  if (pools.isError || !pools.data) {
    // askAgent on: nothing here is a draft.
    return <ErrorNotice variant="inline" impact="partial" message={privateServerRefusalText(privateServerErrorCode(pools.error))} testId="remote-server-pools-failed" askAgent />
  }
  const list = pools.data.pools
  return (
    <section aria-label={t('sessionEnvironments.remoteServer.pools')} data-testid="remote-server-pools">
      <PanelSectionHeader label={t('sessionEnvironments.remoteServer.pools')} count={list.length} />
      {list.length === 0
        ? <p className="text-[13px] text-muted py-1">{t('sessionEnvironments.remoteServer.noPools', { name: serverHost(server) })}</p>
        : (
          <ul className="divide-y divide-border">
            {list.map(pool => (
              <li key={pool.id} className="flex flex-wrap items-center gap-2 py-2 text-[13px]" data-testid="remote-server-pool">
                <Server size={14} className="shrink-0 opacity-80" aria-hidden />
                <span className="font-medium text-text-strong">{pool.name}</span>
                <span className="text-muted">
                  {[pool.machines, t('sessionEnvironments.remoteServer.free', { free: fmtNumber(pool.free ?? 0) })].filter(Boolean).join(' \u00b7 ')}
                </span>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

function ServerCard({ server }: { server: PrivateServer }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
  const [reconnecting, setReconnecting] = useState(false)
  const disconnect = useMutation({
    mutationFn: () => api.privateServerDisconnect(server.id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PRIVATE_SERVERS_KEY })
    },
  })
  const askDisconnect = async () => {
    const ok = await confirm({
      title: t('components.privateServers.disconnect_title', { name: server.name }),
      body: t('components.privateServers.disconnect_body'),
      confirmLabel: t('components.privateServers.disconnect'),
      danger: true,
    })
    if (ok) disconnect.mutate()
  }
  const host = serverHost(server)
  const who = server.member ? (server.member.name || server.member.email) : ''
  return (
    <div className="space-y-3 rounded-lg border border-border p-3" data-testid="remote-server" data-server={server.id}>
      <div className="flex flex-wrap items-center gap-3">
        <ServerMark name={host} />
        <div className="min-w-0 flex-1 basis-[12rem]">
          <span className="text-sm font-medium text-text-strong break-words" data-testid="remote-server-address">{host}</span>
          {who && <div className="text-[12px] text-muted truncate">{t('components.privateServers.signed_in_as_who', { who })}</div>}
        </div>
        <div className="flex items-center gap-2 ml-auto">
          {!server.signedIn && !reconnecting && (
            <Btn primary onClick={() => setReconnecting(true)} data-testid="remote-server-reconnect">
              <RefreshCw className="lucide-inline" /> {t('components.privateServers.connect_again')}
            </Btn>
          )}
          <Btn onClick={() => void askDisconnect()} busy={disconnect.isPending} disabled={disconnect.isPending} data-testid="remote-server-disconnect">
            <Unplug className="lucide-inline" /> {t('components.privateServers.disconnect')}
          </Btn>
        </div>
      </div>
      {disconnect.isError && (
        <ErrorNotice variant="inline" message={privateServerRefusalText(privateServerErrorCode(disconnect.error))} askAgent />
      )}
      {server.signedIn && (
        <>
          <PrivateServerDesktopRunner serverId={server.id} />
          <PrivateServerIdle serverId={server.id} />
          <PrivateServerHarnessSignIns serverId={server.id} serverName={host} />
          <PrivateServerSecrets serverId={server.id} serverName={host} />
          <ServerRunners server={server} />
        </>
      )}
      {!server.signedIn && !reconnecting && (
        <p className="text-[13px] text-muted" data-testid="remote-server-signed-out">{t('components.privateServers.signed_out', { name: host })}</p>
      )}
      {!server.signedIn && reconnecting && (
        <ConnectPrivateServerDialog inline initialUrl={server.url} onClose={() => setReconnecting(false)} />
      )}
      {confirmDialog}
    </div>
  )
}

export default function RemoteServerEnvironments() {
  const { t } = useTranslation()
  const { hidden, loading, servers, error } = usePrivateServers(true)
  const [adding, setAdding] = useState(false)
  if (hidden || loading) return null
  const empty = servers.length === 0 && !error
  const newButton = !empty && !adding && (
    <Btn onClick={() => setAdding(true)} data-testid="remote-server-add">
      <Plus className="lucide-inline" /> {t('components.privateServers.connect_button')}
    </Btn>
  )
  return (
    <section aria-label={t('sessionEnvironments.remoteServer.title')} className="space-y-3" data-testid="remote-server-environments">
      <PanelSectionHeader label={t('sessionEnvironments.remoteServer.title')} count={servers.length} trailing={newButton || undefined} />
      {error ? <ErrorNotice variant="inline" message={t('components.privateServers.list_failed')} askAgent /> : null}
      {empty && (
        <div className="space-y-3 rounded-lg border border-border p-3" data-testid="remote-profile-empty">
          <ConnectPrivateServerDialog inline hideCancel onClose={() => {}} />
        </div>
      )}
      {servers.map(s => <ServerCard key={s.id} server={s} />)}
      {adding && (
        <div className="space-y-3 rounded-lg border border-border p-3" data-testid="remote-profile-new">
          <ConnectPrivateServerDialog inline onClose={() => setAdding(false)} />
        </div>
      )}
    </section>
  )
}
