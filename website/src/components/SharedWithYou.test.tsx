import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../integration/mocks/server'
import { renderWithProviders } from '../test/helpers'
import SharedWithYou from './SharedWithYou'
import type { PrivateServer, PrivateServerFolder } from '../api/client'

const SID = 'ps-aaaaaaaaaaaa'
const A: PrivateServer = { id: SID, url: 'https://a.example.com', name: 'A', signedIn: true, member: { name: 'Bea', email: 'bea@example.com' } }

function folder(over: Partial<PrivateServerFolder> = {}): PrivateServerFolder {
  return {
    id: 'f-aaaaaaaaaaaaaaaa', name: 'Website', owner: { id: 'm-ada', name: 'Ada', email: 'ada@corp.example' },
    mine: false, can_manage: false, can_open: true, pool_id: 'p-x', pool_name: 'Build',
    lease_id: null, lease_state: null, runner_name: null, ...over,
  }
}

function answers(folders: PrivateServerFolder[], enabled = true) {
  server.use(
    http.get('*/api/private-servers', () => HttpResponse.json({ servers: [A] })),
    http.get('*/api/private-servers/shares', () => HttpResponse.json({ enabled, folders: [], sessions: [] })),
    http.get(`*/api/private-servers/${SID}/folders`, () => HttpResponse.json({ folders, pools: [] })),
    http.get(`*/api/private-servers/${SID}/folders/f-aaaaaaaaaaaaaaaa/sessions`, () => HttpResponse.json({
      sessions: [{
        id: 'fs-aaaaaaaaaaaaaaaa', folder_id: 'f-aaaaaaaaaaaaaaaa', title: 'Fix the header',
        created_by: { id: 'm-ada', name: 'Ada', email: '' }, last_sender: null, last_active_at: 1, turns: 0,
      }],
    })),
  )
}

describe('SharedWithYou', () => {
  it("lists a folder someone shared with you, with its owner and chats", async () => {
    answers([folder(), folder({ id: 'f-bbbbbbbbbbbbbbbb', name: 'Mine', mine: true })])
    renderWithProviders(<SharedWithYou />)
    const row = await screen.findByTestId('folder-row')
    expect(screen.getAllByTestId('folder-row')).toHaveLength(1)
    expect(row).toHaveTextContent('Website')
    expect(row).toHaveTextContent('Ada')
    fireEvent.click(within(row).getByTestId('folder-name'))
    const session = await screen.findByTestId('folder-session-row')
    expect(session).toHaveTextContent('Fix the header')
    expect(session).toHaveTextContent('Started by Ada')
  })

  it('lists a session shared on its own first, as a chat to open and not a folder', async () => {
    let bound: unknown = null
    const session = {
      id: 'fs-bbbbbbbbbbbbbbbb', folder_id: 'f-bbbbbbbbbbbbbbbb', title: 'Plan the launch',
      created_by: { id: 'm-ada', name: 'Ada', email: '' }, created_at: 1, last_sender: null, last_active_at: 1, turns: 0,
    }
    answers([folder(), folder({ id: 'f-bbbbbbbbbbbbbbbb', name: 'Plan the launch', kind: 'session', session })])
    server.use(
      http.post('*/api/chat/slots', () => HttpResponse.json({ ok: true, key: 'dashboard:n', slot: { key: 'dashboard:n' } })),
      http.put('*/api/chat/slots/:slot/environment', async ({ request }) => {
        bound = await request.json()
        return HttpResponse.json({ error: 'stop here' }, { status: 500 })
      }),
    )
    renderWithProviders(<SharedWithYou />)
    const row = await screen.findByTestId('shared-session-row')
    expect(row).toHaveTextContent('Plan the launchStarted by Ada')
    expect(within(row).queryByTestId('folder-new-chat')).toBeNull()
    const folderRow = screen.getByTestId('folder-row')
    expect(row.compareDocumentPosition(folderRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(within(row).getByTestId('shared-session-open'))
    await waitFor(() => expect(bound).toEqual({ profile: `${SID}_f-bbbbbbbbbbbbbbbb`, folderSession: session.id }))
  })

  it('shows nothing when only your own folders are shared', async () => {
    answers([folder({ mine: true })])
    const { container } = renderWithProviders(<SharedWithYou />)
    await new Promise(r => setTimeout(r, 50))
    expect(container).toBeEmptyDOMElement()
  })
})
