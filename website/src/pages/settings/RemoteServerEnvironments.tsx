/**
 * Settings → Session Environments → Remote profiles: run chats on a Private
 * Shared Crews server.
 *
 * A remote profile is one server you signed in to, shown by its address with who
 * you are signed in as under it, and the harness sign-ins its
 * runners use for your chats (`PrivateServerHarnessSignIns`), so a chat on that
 * server needs nothing else from you. There is always a Default profile: with no
 * server yet it opens on the sign-in steps, in place, so there is nothing to add
 * first. Sign-in, Connect again and New profile all open in the page
 * (`ConnectPrivateServerDialog` inline), never over it. Which people and shared
 * folders may use a server's runners is decided with the shared folder, not here:
 * the profile lists the server's shared folders (`PrivateServerFolders`).
 */
import { useState, type ReactNode } from 'react'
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
import { Badge, Btn, PanelSectionHeader } from '../../components/ui'

/** A profile is named by its server's address (`localhost:8443`), not by what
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

function ProfileTitle({ isDefault, children }: { isDefault: boolean; children?: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      {isDefault && <Badge variant="muted" className="!font-body" data-testid="remote-profile-default">{t('sessionEnvironments.remoteServer.default')}</Badge>}
    </div>
  )
}

function ServerProfile({ server, isDefault }: { server: PrivateServer; isDefault: boolean }) {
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
          <ProfileTitle isDefault={isDefault}>
            <span className="text-sm font-medium text-text-strong break-words" data-testid="remote-server-address">{host}</span>
          </ProfileTitle>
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
          <PrivateServerHarnessSignIns serverId={server.id} serverName={host} />
          <ServerRunners server={server} />
          <PrivateServerFolders serverId={server.id} serverName={host} />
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
      <Plus className="lucide-inline" /> {t('sessionEnvironments.remoteServer.newProfile')}
    </Btn>
  )
  return (
    <section aria-label={t('sessionEnvironments.remoteServer.title')} className="space-y-3" data-testid="remote-server-environments">
      <PanelSectionHeader label={t('sessionEnvironments.remoteServer.title')} count={Math.max(servers.length, 1)} trailing={newButton || undefined} />
      {error ? <ErrorNotice variant="inline" message={t('components.privateServers.list_failed')} askAgent /> : null}
      {empty && (
        <div className="space-y-3 rounded-lg border border-border p-3" data-testid="remote-profile-empty">
          <span className="text-sm font-medium text-text-strong">{t('sessionEnvironments.remoteServer.default')}</span>
          <ConnectPrivateServerDialog inline hideCancel onClose={() => {}} />
        </div>
      )}
      {servers.map((s, i) => <ServerProfile key={s.id} server={s} isDefault={i === 0} />)}
      {adding && (
        <div className="space-y-3 rounded-lg border border-border p-3" data-testid="remote-profile-new">
          <ConnectPrivateServerDialog inline onClose={() => setAdding(false)} />
        </div>
      )}
    </section>
  )
}
