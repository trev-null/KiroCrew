/**
 * Settings → Session Environments → Remote server: run chats on a Private Shared
 * Crews server's runner pools.
 *
 * Sign in to a server here (`ConnectPrivateServerDialog`), set the harness
 * sign-ins its runners use for your chats (`PrivateServerHarnessSignIns`), and
 * see the runner pools it lends you, which the composer's run-location picker
 * then offers beside "This machine", and the shared folders on those pools
 * (`PrivateServerFolders`). Runner pools are part of Session
 * Environments, so this shows wherever that tab does.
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
import PrivateServerFolders from '../../components/PrivateServerFolders'
import { useConfirm } from '../../components/ConfirmDialog'
import ErrorNotice from '../../components/ErrorNotice'
import StatusNotice from '../../components/StatusNotice'
import { Btn, PanelSectionHeader } from '../../components/ui'

const poolsKey = (serverId: string) => ['private-servers', serverId, 'pools'] as const

function ServerPools({ server }: { server: PrivateServer }) {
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
        ? <p className="text-[13px] text-muted py-1">{t('sessionEnvironments.remoteServer.noPools', { name: server.name })}</p>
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

function ServerRow({ server, onReconnect }: { server: PrivateServer; onReconnect: (url: string) => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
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
  const host = (() => {
    try { return new URL(server.url).host } catch { return server.url }
  })()
  const who = server.member ? (server.member.name || server.member.email) : ''
  return (
    <div className="space-y-3 rounded-lg border border-border p-3" data-testid="remote-server" data-server={server.id}>
      <div className="flex flex-wrap items-center gap-3">
        <ServerMark name={server.name} />
        <div className="min-w-0 flex-1 basis-[12rem]">
          <div className="text-sm font-medium text-text-strong break-words">{server.name}</div>
          <div className="text-[12px] text-muted truncate">{who ? t('components.privateServers.signed_in_as', { who, host }) : host}</div>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          {!server.signedIn && (
            <Btn primary onClick={() => onReconnect(server.url)} data-testid="remote-server-reconnect">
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
      {server.signedIn
        ? (
          <>
            <ServerPools server={server} />
            <PrivateServerHarnessSignIns serverId={server.id} serverName={server.name} />
            <PrivateServerFolders serverId={server.id} serverName={server.name} />
          </>
        )
        : <StatusNotice tone="info" message={t('components.privateServers.signed_out', { name: server.name })} />}
      {confirmDialog}
    </div>
  )
}

export default function RemoteServerEnvironments() {
  const { t } = useTranslation()
  const { hidden, loading, servers, error } = usePrivateServers(true)
  const [connecting, setConnecting] = useState<{ url: string } | null>(null)
  if (hidden || loading) return null
  const connectButton = (
    <Btn onClick={() => setConnecting({ url: '' })} data-testid="remote-server-add">
      <Plus className="lucide-inline" /> {t('components.privateServers.connect_button')}
    </Btn>
  )
  return (
    <section aria-label={t('sessionEnvironments.remoteServer.title')} className="space-y-3" data-testid="remote-server-environments">
      <PanelSectionHeader label={t('sessionEnvironments.remoteServer.title')} count={servers.length} trailing={connectButton} />
      {error ? <ErrorNotice variant="inline" message={t('components.privateServers.list_failed')} askAgent /> : null}
      {servers.map(s => <ServerRow key={s.id} server={s} onReconnect={url => setConnecting({ url })} />)}
      {connecting && <ConnectPrivateServerDialog initialUrl={connecting.url} onClose={() => setConnecting(null)} />}
    </section>
  )
}
