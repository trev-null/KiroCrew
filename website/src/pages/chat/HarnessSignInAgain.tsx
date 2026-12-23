/**
 * A chat that stopped because its harness is signed out (the token expired or
 * was revoked, or it was never signed in), on a harness whose sign-in is its
 * own: Claude Code, Codex, OpenCode. Kiro's own sign-ins keep their cards
 * (`KiroSignInStrip`, `KiroCliSignInRow`).
 *
 * The row's `meta` (`chat_turn/sign_in_row.py`) names the harness and its own sign-in
 * command, which the card runs in the Terminal panel, or offers to copy where no terminal
 * here can run it. Resume sits beside it: once signed in, the same turn runs again.
 */
import { useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { QueryClientContext } from '@tanstack/react-query'
import { SquareTerminal } from 'lucide-react'

import { useKiroCliCanRunHere } from '../../components/KiroCliSignInInTerminal'
import { useRunInTerminal } from '../../components/RunInTerminalBtn'
import { CopyCommandButton } from '../../components/settingRef/CopyCommandButton'
import { useSlotRunsHere } from '../../components/sessionEnvironmentHooks'
import { Btn } from '../../components/ui'
import { withOriginLink } from '../../components/withOriginLink'

/** What a `sign_in_required` row says about its sign-in. */
export interface HarnessSignIn {
  harness: string
  /** The terminal command that signs the harness in on this machine. */
  command?: string
}

/** The row's sign-in, or null for any other row. */
export function harnessSignInOf(meta: unknown): HarnessSignIn | null {
  if (!meta || typeof meta !== 'object') return null
  const { kind, harness, signInCommand } = meta as Record<string, unknown>
  if (kind !== 'sign_in_required' || typeof harness !== 'string' || !harness) return null
  return { harness, command: typeof signInCommand === 'string' && signInCommand ? signInCommand : undefined }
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
  const { t } = useTranslation()
  const queryClient = useContext(QueryClientContext)
  const config = queryClient?.getQueryData<{ dashboard?: { terminal?: { reuse_current?: boolean } } }>(['kirocrewConfig'])
  const command = signIn.command ?? ''
  const { askToRun, dialog } = useRunInTerminal({ code: command, willCopy: config?.dashboard?.terminal?.reuse_current === true })
  const canRun = useKiroCliCanRunHere(useSlotRunsHere(slot ?? null))
  return (
    <div
      className="bg-danger-subtle ring-1 ring-inset forced-colors:border ring-danger/20 rounded-md self-center w-full max-w-full min-w-0 px-3 py-2 flex flex-col gap-2 animate-scale-in"
      data-testid="error-card"
      data-harness-sign-in={signIn.harness}
    >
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
    </div>
  )
}
