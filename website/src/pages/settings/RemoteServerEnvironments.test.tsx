import { fireEvent, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../../integration/mocks/server'
import { renderWithProviders } from '../../test/helpers'
import RemoteServerEnvironments from './RemoteServerEnvironments'
import type { PrivateServer } from '../../api/client'

const SID = 'ps-aaaaaaaaaaaa'
const serverA: PrivateServer = {
  id: SID, url: 'https://crews.example.com', name: 'Example Crews', signedIn: true,
  member: { name: 'Ada', email: 'ada@example.com' },
}

function answers(servers: PrivateServer[]) {
  server.use(
    http.get('*/api/private-servers', () => HttpResponse.json({ servers })),
    http.get(`*/api/private-servers/${SID}/pools`, () => HttpResponse.json({
      off: false,
      pools: [{ id: `${SID}_p-build`, name: 'Build', provider: 'private_server_pool', workdir: '', server: 'Example Crews', free: 3, machines: 'x86_64 · Linux' }],
    })),
    http.get(`*/api/private-servers/${SID}/harness-profile`, () => HttpResponse.json({
      harnesses: [], suggested: { claude: ['ANTHROPIC_API_KEY'] }, onThisComputer: { claude: [] },
    })),
  )
}

describe('RemoteServerEnvironments', () => {
  it("shows a connected server's runner pools and its harness sign-ins", async () => {
    answers([serverA])
    renderWithProviders(<RemoteServerEnvironments />)
    const pool = await screen.findByTestId('remote-server-pool')
    expect(pool).toHaveTextContent('Build')
    expect(pool).toHaveTextContent('x86_64 · Linux · 3 free')
    expect(await screen.findByTestId('harness-sign-in-row')).toHaveAttribute('data-harness', 'claude')
    const row = screen.getByTestId('remote-server')
    expect(within(row).getByTestId('remote-server-address')).toHaveTextContent('crews.example.com')
    expect(row).toHaveTextContent('Signed in as Ada')
    expect(row).not.toHaveTextContent('Example Crews')
  })

  it('starts on a Default profile with the sign-in in place, nothing to add first', async () => {
    answers([])
    renderWithProviders(<RemoteServerEnvironments />)
    const empty = await screen.findByTestId('remote-profile-empty')
    expect(empty).toHaveTextContent('Default')
    expect(within(empty).getByTestId('private-server-url')).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('remote-server-add')).toBeNull()
    expect(within(empty).queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('opens New profile in place, marks the first profile Default, and cancels back', async () => {
    answers([serverA])
    renderWithProviders(<RemoteServerEnvironments />)
    expect(await screen.findByTestId('remote-profile-default')).toBeVisible()
    fireEvent.click(await screen.findByTestId('remote-server-add'))
    const added = await screen.findByTestId('remote-profile-new')
    expect(within(added).getByTestId('private-server-url')).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(added).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('remote-profile-new')).toBeNull()
  })

  it('asks to connect again instead of listing pools when the sign-in is gone', async () => {
    answers([{ ...serverA, signedIn: false }])
    renderWithProviders(<RemoteServerEnvironments />)
    const row = await screen.findByTestId('remote-server')
    expect(within(row).getByTestId('remote-server-reconnect')).toBeVisible()
    expect(within(row).queryByTestId('remote-server-pools')).toBeNull()
    fireEvent.click(within(row).getByTestId('remote-server-reconnect'))
    expect(await within(row).findByTestId('private-server-connect-inline')).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
