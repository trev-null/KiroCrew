import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../integration/mocks/server'
import { renderWithProviders } from '../test/helpers'
import PrivateServerHarnessSignIns from './PrivateServerHarnessSignIns'
import type { PrivateServerHarnessProfile } from '../api/client'

const SID = 'ps-aaaaaaaaaaaa'
const BASE = `*/api/private-servers/${SID}/harness-profile`

function profile(over: Partial<PrivateServerHarnessProfile> = {}): PrivateServerHarnessProfile {
  return {
    harnesses: [],
    suggested: { claude: ['ANTHROPIC_API_KEY'], kiro: ['KIRO_API_KEY'] },
    onThisComputer: { claude: ['ANTHROPIC_API_KEY'], kiro: [] },
    ...over,
  }
}

describe('PrivateServerHarnessSignIns', () => {
  it("sends this computer's sign-in and then shows it by name and hint", async () => {
    let kept = false
    const bodies: unknown[] = []
    server.use(
      http.get(BASE, () => HttpResponse.json(profile(kept ? {
        harnesses: [{ harness: 'claude', variables: [{ name: 'ANTHROPIC_API_KEY', hint: '1234' }], updated_at: 1 }],
      } : {}))),
      http.put(`${BASE}/claude`, async ({ request }) => {
        bodies.push(await request.json())
        kept = true
        return HttpResponse.json({ harness: { harness: 'claude', variables: [], updated_at: 1 } })
      }),
    )
    renderWithProviders(<PrivateServerHarnessSignIns serverId={SID} serverName="Example Crews" />)
    const rows = await screen.findAllByTestId('harness-sign-in-row')
    expect(rows.map(r => r.getAttribute('data-harness'))).toEqual(['claude', 'kiro'])
    // Only a harness this computer has a value for offers to send it.
    expect(within(rows[1]).queryByTestId('harness-sign-in-local')).toBeNull()
    fireEvent.click(within(rows[0]).getByTestId('harness-sign-in-local'))
    await waitFor(() => expect(bodies).toEqual([{ fromThisComputer: true }]))
    expect(await screen.findByTestId('harness-sign-in-kept')).toHaveTextContent('ANTHROPIC_API_KEY …1234')
  })

  it('sends a typed sign-in for the variables the harness names', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(BASE, () => HttpResponse.json(profile())),
      http.put(`${BASE}/kiro`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ harness: { harness: 'kiro', variables: [], updated_at: 1 } })
      }),
    )
    renderWithProviders(<PrivateServerHarnessSignIns serverId={SID} serverName="Example Crews" />)
    const rows = await screen.findAllByTestId('harness-sign-in-row')
    fireEvent.click(within(rows[1]).getByTestId('harness-sign-in-enter'))
    fireEvent.change(within(rows[1]).getByTestId('harness-sign-in-value'), { target: { value: 'ksk_typed' } })
    fireEvent.click(within(rows[1]).getByTestId('harness-sign-in-save'))
    await waitFor(() => expect(bodies).toEqual([{ env: { KIRO_API_KEY: 'ksk_typed' } }]))
  })
})
