/**
 * A chat that stopped because its harness is signed out (the token expired or
 * was revoked, or it was never signed in), on a harness whose sign-in is its
 * own: Claude Code, Codex, OpenCode, or any harness on a server's runner. Kiro's
 * own sign-ins keep their cards (`KiroSignInStrip`, `KiroCliSignInRow`).
 *
 * The row's `meta` (`chat_turn/sign_in_row.py`) says which harness, and, for a
 * chat on a connected Private Shared Crews server's runner, which server. Inline,
 * never a modal:
 *
 * - On a server's runner the harness runs on the sign-in this computer shared with
 *   the server, if it ever shared one, so the card signs in here (Claude Code's account sign-in
 *   for remote servers, `RemoteSignInCard`, when the harness has one) and shares
 *   the new sign-in with that server as soon as it lands. *Share* sends what
 *   this computer has now, for a key that was changed in Agent Harness.
 * - On this machine it runs the harness's own sign-in command in the Terminal
 *   panel, or copies it where no terminal here can run it.
 *
 * Resume sits beside it either way: once signed in (and shared), the same turn
 * runs again.
 */
import { useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { QueryClientContext, useMutation, useQuery } from '@tanstack/react-query'
import { RefreshCw, SquareTerminal } from 'lucide-react'

import { api } from '../../api/client'
import { acpBackendName } from '../../api/acpBackend'
import ErrorNotice from '../../components/ErrorNotice'
import { useKiroCliCanRunHere } from '../../components/KiroCliSignInInTerminal'
import { harnessProfileKey } from '../../components/PrivateServerHarnessSignIns'
import { useRunInTerminal } from '../../components/RunInTerminalBtn'
import { SettingsLink } from '../../components/SettingsLink'
import { CopyCommandButton } from '../../components/settingRef/CopyCommandButton'
import { useSlotRunsHere } from '../../components/sessionEnvironmentHooks'
import { Btn } from '../../components/ui'
import { privateServerErrorCode, privateServerRefusalText } from '../../hooks/usePrivateServers'
import { withOriginLink } from '../../components/withOriginLink'
import { AGENT_HARNESS_SETTINGS_TAB } from '../developer/kiroSignInLink'
import { REMOTE_LOGINS_KEY, RemoteSignInCard } from '../developer/RemoteSignInCard'

/** What a `sign_in_required` row says about its sign-in. */
export interface HarnessSignIn {
  harness: string
  /** The server whose runner the chat ran on, with its name. */
  server?: string
  serverName?: string
  /** The terminal command that signs the harness in on this machine. */
  command?: string
}

/** The row's sign-in, or null for any other row (or one from an older gateway,
 *  which names no harness and keeps its plain card). */
export function harnessSignInOf(meta: unknown): HarnessSignIn | null {
  if (!meta || typeof meta !== 'object') return null
  const m = meta as Record<string, unknown>
  if (m.kind !== 'sign_in_required' || typeof m.harness !== 'string' || !m.harness) return null
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const server = str(m.server)
  return {
    harness: m.harness,
    server,
    serverName: server ? str(m.serverName) ?? server : undefined,
    command: str(m.signInCommand),
  }
}

export default function HarnessSignInAgain({
  signIn,
  text,
  slot,
  resume,
}: {
  signIn: HarnessSignIn
  /** The row's own prose. */
  text: string
  slot?: string
  resume?: ReactNode
}) {
  return (
    <div
      className="bg-danger-subtle ring-1 ring-inset forced-colors:border ring-danger/20 rounded-md self-center w-full max-w-full min-w-0 px-3 py-2 flex flex-col gap-2 animate-scale-in"
      data-testid="error-card"
      data-harness-sign-in={signIn.server ? 'server' : 'local'}
    >
      {signIn.server
        ? <ServerSignIn signIn={signIn as HarnessSignIn & { server: string }} resume={resume} />
        : <LocalSignIn signIn={signIn} text={text} slot={slot} resume={resume} />}
    </div>
  )
}

function ServerSignIn({ signIn, resume }: { signIn: HarnessSignIn & { server: string }; resume?: ReactNode }) {
  const { t } = useTranslation()
  const queryClient = useContext(QueryClientContext)
  const { harness, server } = signIn
  const serverName = signIn.serverName ?? server
  const name = acpBackendName({ id: harness })
  const remote = useQuery({
    queryKey: REMOTE_LOGINS_KEY,
    queryFn: () => api.harnessRemoteLogins(),
    retry: false,
  })
  const share = useMutation({
    mutationFn: () => api.privateServerSetHarnessSignIn(server, harness, { fromThisComputer: true }),
    onSettled: () => void queryClient?.invalidateQueries({ queryKey: harnessProfileKey(server) }),
  })
  const accountSignIn = !!remote.data?.harnesses[harness]
  const shareCode = share.error ? privateServerErrorCode(share.error) : ''
  return (
    <>
      <div className="text-danger text-[13px] leading-5 min-w-0" style={{ overflowWrap: 'anywhere' }}>
        <div className="font-semibold">{t('pages.chat.harnessSignIn.server_title', { harness: name, server: serverName })}</div>
        <div>{t('pages.chat.harnessSignIn.server_body', { harness: name, server: serverName })}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {accountSignIn && (
          <div className="min-w-0 has-[form]:basis-full" data-testid="harness-sign-in-account">
            <RemoteSignInCard harness={harness} onSignedIn={() => share.mutate()} reauth />
          </div>
        )}
        <Btn onClick={() => share.mutate()} busy={share.isPending} data-testid="harness-sign-in-share">
          <RefreshCw className="lucide-inline" aria-hidden="true" /> {t('pages.chat.harnessSignIn.share', { server: serverName })}
        </Btn>
        {!accountSignIn && (
          <SettingsLink tab={AGENT_HARNESS_SETTINGS_TAB} className="rounded text-[13px] font-medium text-accent hover:underline focus-ring-accent">
            {t('pages.chat.harnessSignIn.update_in_settings')}
          </SettingsLink>
        )}
        <span className="ml-auto">{resume}</span>
      </div>
      {share.isSuccess && (
        <div className="text-[13px] leading-5 text-text" role="status" data-testid="harness-sign-in-shared">
          {t('pages.chat.harnessSignIn.shared', { server: serverName })}
        </div>
      )}
      {share.error != null && (
        // No hand-off: the composer under this card may hold an unsent draft.
        <ErrorNotice
          variant="inline"
          message={shareCode === 'NOTHING_LOCAL'
            ? t('pages.chat.harnessSignIn.nothing_here', { harness: name })
            : privateServerRefusalText(shareCode)}
          testId="harness-sign-in-share-failed"
        />
      )}
    </>
  )
}

function LocalSignIn({ signIn, text, slot, resume }: { signIn: HarnessSignIn; text: string; slot?: string; resume?: ReactNode }) {
  const { t } = useTranslation()
  const queryClient = useContext(QueryClientContext)
  const config = queryClient?.getQueryData<{ dashboard?: { terminal?: { reuse_current?: boolean } } }>(['kirocrewConfig'])
  const command = signIn.command ?? ''
  const { askToRun, dialog } = useRunInTerminal({ code: command, willCopy: config?.dashboard?.terminal?.reuse_current === true })
  const canRun = useKiroCliCanRunHere(useSlotRunsHere(slot ?? null))
  return (
    <>
      <div className="text-danger text-[13px] leading-5 min-w-0" style={{ overflowWrap: 'anywhere' }}>
        {withOriginLink(text)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {command && (canRun ? (
          <Btn onClick={askToRun} data-testid="harness-sign-in-terminal">
            <SquareTerminal className="lucide-inline" aria-hidden="true" /> {t('pages.chat.harnessSignIn.sign_in_terminal')}
          </Btn>
        ) : (
          <span className="inline-flex min-w-0 items-center gap-1" data-testid="harness-sign-in-command">
            <code className="select-all rounded-md border border-border bg-bg px-1.5 py-0.5 font-mono text-[12px] text-text [overflow-wrap:anywhere]">{command}</code>
            <CopyCommandButton text={command} label={t('pages.chat.harnessSignIn.copy_sign_in')} />
          </span>
        ))}
        <span className="ml-auto">{resume}</span>
      </div>
      {dialog}
    </>
  )
}
