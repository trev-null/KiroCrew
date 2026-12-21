/** A folder you share lists the chats other people started in it, and opens one in that folder. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../integration/mocks/server'
import ChatSidebar from '../pages/ChatSidebar'
import type { ChatSlot } from '../types'
import { renderWithProviders } from './helpers'

const SID = 'ps-aaaaaaaaaaaa'
const REMOTE = 'f-aaaaaaaaaaaaaaaa'
const session = {
  id: 'fs-aaaaaaaaaaaaaaaa', folder_id: REMOTE, title: 'Chat 070bdb',
  created_by: { id: 'm-bea', name: 'Bea', email: 'bea@corp.example' }, last_sender: { id: 'm-cy', name: 'Cy', email: '' }, last_active_at: 1, turns: 1,
}
const own: ChatSlot = { key: 'chat-1', title: 'Header', messages: 3, running: false, folder_id: 'local-1' }

function renderSidebar(slots: ChatSlot[], folders: Record<string, unknown> = { 'local-1': { serverId: SID, folderId: REMOTE, sessions: [session] } }) {
  server.use(
    http.get('*/api/chat/folders', () => HttpResponse.json([{ id: 'local-1', name: 'Site', order: 0 }, { id: 'local-2', name: 'Other', order: 1 }])),
    http.get('*/api/private-servers', () => HttpResponse.json({ servers: [] })),
    http.get('*/api/private-servers/shares', () => HttpResponse.json({ enabled: true, folders: ['local-1'], sessions: [] })),
    http.get('*/api/private-servers/shares/chats', () => HttpResponse.json({ folders })),
  )
  return renderWithProviders(
    <ChatSidebar slots={slots} activeSlot={null} unreadSlots={[]} history={[]} historyHasMore={false} defaultAgent="" installedAgents={[]} />,
  )
}

const block = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-folder-drop="${id}"]`)!

describe("teammates' chats in a folder you share", () => {
  beforeEach(() => { localStorage.clear() })

  it('lists them in the folder with who started them, counted with your own', async () => {
    const { container } = renderSidebar([own])
    const row = await screen.findByTestId('teammate-chat-open')
    expect(row).toHaveTextContent('Chat 070bdb')
    expect(row).toHaveTextContent('Started by Bea')
    expect(block(container, 'local-1')).toContainElement(row)
    expect(container.querySelector('[data-folder-row="local-1"]')).toHaveTextContent('Site2')
    expect(within(block(container, 'local-2')).queryByTestId('teammate-chat-open')).toBeNull()
  })

  it('opens one as a chat filed in the same folder, in that session', async () => {
    let created: unknown = null
    let bound: unknown = null
    renderSidebar([])
    server.use(
      http.post('*/api/chat/slots', async ({ request }) => {
        created = await request.json()
        return HttpResponse.json({ ok: true, key: 'dashboard:n', slot: { key: 'dashboard:n' } })
      }),
      http.put('*/api/chat/slots/:slot/environment', async ({ request }) => {
        bound = await request.json()
        return HttpResponse.json({ error: 'stop here' }, { status: 500 })
      }),
    )
    fireEvent.click(await screen.findByTestId('teammate-chat-open'))
    await waitFor(() => expect(bound).toEqual({ profile: `${SID}_${REMOTE}`, folderSession: session.id }))
    expect(created).toMatchObject({ folder_id: 'local-1' })
    expect(await screen.findByTestId('teammate-chat-error')).toBeInTheDocument()
  })
})
