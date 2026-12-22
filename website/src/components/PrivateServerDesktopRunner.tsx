/**
 * Whether a connected private server may run the person's own work on this computer.
 *
 * The server keeps a desktops' pool: a chat or an agent's step sent to "your
 * desktop" runs on the person's own connected desktop, as them, and only for
 * them. On for every server until switched off here; off also removes this
 * desktop on the server, ending what it ran there. One row on each server's card
 * in Settings → Session Environments → Kiro Crew Server, inline: the switch, and under it what is
 * happening when that is something to act on.
 *
 * Route: `handlers/private_server_desktop_runner.py`.
 */
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type PrivateServerDesktopRunner as DesktopRunner } from '../api/client'
import { privateServerErrorCode, privateServerRefusalText } from '../hooks/usePrivateServers'
import ErrorNotice from './ErrorNotice'
import { SettingsToggle } from './settings'

export const desktopRunnerKey = (serverId: string) => ['private-servers', serverId, 'desktop-runner'] as const

/** The state line under the switch: only what the person needs to know or fix. */
function stateText(t: (key: string, values?: Record<string, string>) => string, runner: DesktopRunner): string {
  if (!runner.on) return ''
  switch (runner.state) {
    case 'ready': return t('components.privateServerDesktopRunner.ready', { name: runner.name })
    case 'feature_off': return t('components.privateServerDesktopRunner.feature_off')
    case 'signed_out': return t('components.privateServerDesktopRunner.signed_out')
    case 'failed': return t('components.privateServerDesktopRunner.failed')
    default: return ''
  }
}

export default function PrivateServerDesktopRunner({ serverId }: { serverId: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: desktopRunnerKey(serverId),
    queryFn: () => api.privateServerDesktopRunner(serverId),
    // A registration settles in the background: look again while it does.
    refetchInterval: data => (data.state.data?.on && data.state.data.state === 'starting' ? 3000 : false),
  })
  const set = useMutation({
    mutationFn: (on: boolean) => api.privateServerSetDesktopRunner(serverId, on),
    onSuccess: data => queryClient.setQueryData(desktopRunnerKey(serverId), data),
  })
  const runner = query.data
  if (!runner && !query.isError) return null
  const checked = set.isPending ? Boolean(set.variables) : Boolean(runner?.on)
  const line = runner ? stateText(t, runner) : ''
  return (
    <div data-testid="private-server-desktop-runner" data-state={runner?.state ?? ''}>
      <SettingsToggle
        label={t('components.privateServerDesktopRunner.label')}
        hint={t('components.privateServerDesktopRunner.hint')}
        description={line || undefined}
        checked={checked}
        onChange={on => set.mutate(on)}
        busy={set.isPending}
        disabled={!runner}
        configKey="private_servers.desktop_runner_off"
        anchor={false}
      />
      {/* askAgent on: a switch holds no draft. */}
      {(set.error ?? query.error) && (
        <ErrorNotice
          variant="inline"
          testId="private-server-desktop-runner-error"
          message={privateServerRefusalText(privateServerErrorCode(set.error ?? query.error))}
          askAgent
        />
      )}
    </div>
  )
}
