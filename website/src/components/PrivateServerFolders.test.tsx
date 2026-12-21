import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../integration/mocks/server'
import { renderWithProviders } from '../test/helpers'
import PrivateServerFolders from './PrivateServerFolders'
import type { PrivateServerFolder } from '../api/client'

const SID = 'ps-aaaaaaaaaaaa'
const BASE = `*/api/private-servers/${SID}/folders`
const POOLS = [{ id: 'p-aaaaaaaaaaaaaaaa', name: 'Build' }]

function folder(over: Partial<PrivateServerFolder> = {}): PrivateServerFolder {
  return {
    id: 'f-aaaaaaaaaaaaaaaa',
    name: 'Launch site',
    owner: { id: 'm-ada', name: 'Ada', email: 'ada@corp.example' },
    mine: true,
    can_manage: true,
    can_open: true,
    pool_id: POOLS[0].id,
    pool_name: 'Build',
    lease_id: 'l-aaaaaaaaaaaaaaaa',
    lease_state: 'active',
    runner_name: 'linux-1',
    shares: [{ type: 'member', id: 'm-bea', name: 'Bea', email: 'bea@corp.example' }],
    ...over,
  }
}

describe('PrivateServerFolders', () => {
  it('makes a folder on a pool, shared with the emails typed', async () => {
    const bodies: unknown[] = []
    let made = false
    server.use(
      http.get(BASE, () => HttpResponse.json({ folders: made ? [folder()] : [], pools: POOLS })),
      http.post(BASE, async ({ request }) => {
        bodies.push(await request.json())
        made = true
        return HttpResponse.json({ folder: folder() })
      }),
    )
    renderWithProviders(<PrivateServerFolders serverId={SID} serverName="Example Crews" />)
    fireEvent.click(await screen.findByTestId('folder-create'))
    fireEvent.change(screen.getByTestId('folder-create-name'), { target: { value: 'Launch site' } })
    fireEvent.change(screen.getByTestId('folder-create-emails'), { target: { value: 'bea@corp.example, cy@corp.example' } })
    fireEvent.click(screen.getByTestId('folder-create-save'))
    await waitFor(() => expect(bodies).toEqual([{
      name: 'Launch site',
      poolId: POOLS[0].id,
      shareWith: [{ type: 'email', id: 'bea@corp.example' }, { type: 'email', id: 'cy@corp.example' }],
    }]))
    const row = await screen.findByTestId('folder-row')
    expect(within(row).getByTestId('folder-shared-with')).toHaveTextContent('Bea')
  })

  it("keeps a folder's existing shares when more people are added", async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(BASE, () => HttpResponse.json({ folders: [folder()], pools: POOLS })),
      http.put(`${BASE}/f-aaaaaaaaaaaaaaaa/shares`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ folder: folder() })
      }),
    )
    renderWithProviders(<PrivateServerFolders serverId={SID} serverName="Example Crews" />)
    fireEvent.click(await screen.findByTestId('folder-share'))
    fireEvent.change(screen.getByTestId('folder-share-emails'), { target: { value: 'cy@corp.example' } })
    fireEvent.click(screen.getByTestId('folder-share-save'))
    await waitFor(() => expect(bodies).toEqual([{
      shares: [{ type: 'member', id: 'm-bea' }, { type: 'email', id: 'cy@corp.example' }],
    }]))
  })

  it("lists a teammate's folder without the owner's controls, with its sessions", async () => {
    server.use(
      http.get(BASE, () => HttpResponse.json({
        folders: [folder({ mine: false, can_manage: false, shares: undefined })],
        pools: POOLS,
      })),
      http.get(`${BASE}/f-aaaaaaaaaaaaaaaa/sessions`, () => HttpResponse.json({
        sessions: [{
          id: 'fs-aaaaaaaaaaaaaaaa',
          folder_id: 'f-aaaaaaaaaaaaaaaa',
          title: 'Fix the header',
          created_by: { id: 'm-ada', name: 'Ada', email: '' },
          last_sender: null,
          last_active_at: 1,
          turns: 0,
        }],
      })),
    )
    renderWithProviders(<PrivateServerFolders serverId={SID} serverName="Example Crews" />)
    const row = await screen.findByTestId('folder-row')
    expect(within(row).queryByTestId('folder-share')).toBeNull()
    expect(within(row).queryByTestId('folder-delete')).toBeNull()
    fireEvent.click(within(row).getByTestId('folder-name'))
    const session = await screen.findByTestId('folder-session-row')
    expect(session).toHaveTextContent('Fix the header')
    expect(session).toHaveTextContent('Ada')
  })
})
