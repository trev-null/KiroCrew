/**
 * PrivateServersSection: Settings → Private servers, its own tab, the Private
 * Shared Crews servers this gateway connected to. A server signs the person in
 * and lends this gateway its runner pools (the chat's runner picker); it hosts no
 * Kiro, so a card is the server, the account it signed in as, and the way out.
 *
 * Per server, a sign-in this gateway no longer holds says so with *Connect
 * again*; *Disconnect* revokes the token on the server when it can and forgets
 * the server here. A switch says whether the server may run the person's own
 * work on this computer (`PrivateServerDesktopRunner`, on by default).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw, Unplug } from 'lucide-react'
import { api, type PrivateServer } from '../api/client'
import {
  PRIVATE_SERVERS_KEY, privateServerErrorCode, privateServerRefusalText, usePrivateServers,
} from '../hooks/usePrivateServers'
import { isEmbeddedPane } from '../lib/embedded'
import { useConfirm } from './ConfirmDialog'
import ConnectPrivateServerDialog, { ServerMark } from './ConnectPrivateServerDialog'
import PrivateServerHarnessSignIns from './PrivateServerHarnessSignIns'
import PrivateServerFolders from './PrivateServerFolders'
import PrivateServerDesktopRunner from './PrivateServerDesktopRunner'
import ErrorNotice from './ErrorNotice'
import StatusNotice from './StatusNotice'
import { Btn, Card, PanelSectionHeader } from './ui'
import { SETTINGS_CONTENT_MAX_W } from './settings'
import { UPSTREAM_PRODUCT_NAME } from '../i18n'

function ServerCard({ server, onReconnect, nameIsShared }: {
  server: PrivateServer
  /** Another connected server gave the same name, so the name alone can't tell them apart. */
  nameIsShared: boolean
  onReconnect: (url: string) => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
  const disconnect = useMutation({
    mutationFn: () => api.privateServerDisconnect(server.id),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: PRIVATE_SERVERS_KEY }),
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
  // A server that kept the stock product name, or shares its name with another
  // one here, is titled by its address: two rows both called "Kiro Crew" told
  // the person nothing. The name it gave stays on the line under it.
  const byHost = nameIsShared || server.name === UPSTREAM_PRODUCT_NAME
  const title = byHost ? host : server.name
  const who = server.member ? (server.member.name || server.member.email) : ''
  const account = who
    ? (byHost ? t('components.privateServers.signed_in_as_who', { who }) : t('components.privateServers.signed_in_as', { who, host }))
    : (byHost ? server.name : host)
  return (
    <Card data-testid="private-server-card" data-server={server.id}>
      <div className="flex flex-wrap items-center gap-3">
        <ServerMark name={title} />
        {/* A floor under the name block, so on a phone the buttons wrap below
            it rather than squeezing it to a letter. */}
        <div className="min-w-0 flex-1 basis-[12rem]" data-testid="private-server-who">
          <div className="text-sm font-medium text-text-strong break-words" data-testid="private-server-title">{title}</div>
          <div className="text-[12px] text-muted truncate" title={account}>{account}</div>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          {!server.signedIn && (
            <Btn primary onClick={() => onReconnect(server.url)} data-testid="private-server-reconnect">
              <RefreshCw className="lucide-inline" /> {t('components.privateServers.connect_again')}
            </Btn>
          )}
          <Btn onClick={() => void askDisconnect()} busy={disconnect.isPending} disabled={disconnect.isPending} data-testid="private-server-disconnect">
            <Unplug className="lucide-inline" /> {t('components.privateServers.disconnect')}
          </Btn>
        </div>
      </div>
      {(!server.signedIn || disconnect.isError) && (
        <div className="mt-2">
          {!server.signedIn && (
            <StatusNotice tone="info" testId="private-server-signed-out" message={t('components.privateServers.signed_out', { name: server.name })} />
          )}
          {/* askAgent on: nothing here is a draft. */}
          {disconnect.isError && (
            <ErrorNotice variant="inline" testId="private-server-disconnect-error" message={privateServerRefusalText(privateServerErrorCode(disconnect.error))} askAgent />
          )}
        </div>
      )}
      {server.signedIn && (
        <div className="mt-3">
          <PrivateServerDesktopRunner serverId={server.id} />
        </div>
      )}
      {server.signedIn && (
        <div className="mt-3">
          <PrivateServerHarnessSignIns serverId={server.id} serverName={title} />
        </div>
      )}
      {server.signedIn && (
        <div className="mt-3">
          <PrivateServerFolders serverId={server.id} serverName={title} />
        </div>
      )}
      {confirmDialog}
    </Card>
  )
}

export default function PrivateServersSection() {
  const { t } = useTranslation()
  // An embedded pane shows no list, as the Shared with me card's other mounts.
  const { hidden, loading, servers, error } = usePrivateServers(!isEmbeddedPane())
  const [connecting, setConnecting] = useState<{ url: string } | null>(null)
  if (hidden || loading) return null
  const connectButton = (
    <Btn onClick={() => setConnecting({ url: '' })} data-testid="private-server-add">
      <Plus className="lucide-inline" /> {t('components.privateServers.connect_button')}
    </Btn>
  )
  return (
    <section aria-label={t('components.privateServers.section_title')} className={`space-y-2 ${SETTINGS_CONTENT_MAX_W}`} data-testid="private-servers-section">
      <PanelSectionHeader label={t('components.privateServers.section_title')} count={servers.length} trailing={servers.length > 0 ? connectButton : undefined} />
      {/* askAgent on: this section holds no draft. */}
      {error ? <ErrorNotice variant="inline" message={t('components.privateServers.list_failed')} testId="private-servers-failed" askAgent /> : null}
      {servers.length === 0 ? (
        <Card data-testid="private-servers-empty">
          <p className="text-[13px] text-muted mb-3">{t('components.privateServers.empty')}</p>
          {connectButton}
        </Card>
      ) : servers.map(s => (
        <ServerCard
          key={s.id}
          server={s}
          onReconnect={url => setConnecting({ url })}
          nameIsShared={servers.some(o => o.id !== s.id && o.name === s.name)}
        />
      ))}
      {connecting && <ConnectPrivateServerDialog initialUrl={connecting.url} onClose={() => setConnecting(null)} />}
    </section>
  )
}
