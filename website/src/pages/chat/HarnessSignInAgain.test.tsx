/**
 * A chat stopped because its harness is signed out, on a harness that signs in
 * on its own.
 *
 * The claims: only a `sign_in_required` row that names its harness gets the card, which
 * keeps the row's words, offers the harness's own sign-in command and keeps Resume; a
 * harness with no one command gets no button.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderWithProviders } from '../../test/helpers'
import HarnessSignInAgain, { harnessSignInOf } from './HarnessSignInAgain'

afterEach(() => cleanup())

describe('harnessSignInOf', () => {
  it('reads a sign_in_required row that names its harness, and nothing else', () => {
    expect(harnessSignInOf({ kind: 'sign_in_required', harness: 'codex', signInCommand: 'codex login' }))
      .toEqual({ harness: 'codex', command: 'codex login' })
    expect(harnessSignInOf({ kind: 'sign_in_required' })).toBeNull()
    expect(harnessSignInOf({ kind: 'auth_required', harness: 'kas' })).toBeNull()
    expect(harnessSignInOf(undefined)).toBeNull()
  })
})

describe('HarnessSignInAgain', () => {
  it('offers the harness sign-in command', async () => {
    renderWithProviders(
      <HarnessSignInAgain signIn={{ harness: 'claude', command: 'claude auth login' }} text="Claude Code is not signed in." resume={<span>resume-here</span>} />,
    )
    expect(screen.getByText('Claude Code is not signed in.')).toBeInTheDocument()
    expect(screen.getByText('resume-here')).toBeInTheDocument()
    // No terminal answers in a test render, so the command is offered to copy.
    expect(screen.getByTestId('harness-sign-in-command')).toHaveTextContent('claude auth login')
    expect(screen.getByLabelText('Copy the sign-in command')).toBeInTheDocument()
  })

  it('offers nothing to run for a harness with no one command', () => {
    renderWithProviders(<HarnessSignInAgain signIn={{ harness: 'strands' }} text="Signed out." />)
    expect(screen.queryByTestId('harness-sign-in-command')).toBeNull()
    expect(screen.queryByTestId('harness-sign-in-terminal')).toBeNull()
  })
})
