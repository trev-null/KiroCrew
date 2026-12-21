import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../integration/mocks/server'
import { renderWithProviders } from '../test/helpers'
import PrivateServersSection from './PrivateServersSection'
import type { PrivateServer } from '../api/client'

const URL_A = 'https://crews.example.com'

const serverA: PrivateServer = {
  id: 'ps-aaaaaaaaaaaa', url: URL_A, name: 'Example Crews', signedIn: true,
  member: { name: 'Ada', email: 'ada@example.com' },
}

function fakeTab() {
  return { opener: {} as unknown, close: vi.fn(), location: { replace: vi.fn() } }
}

afterEach(() => {
  vi.restoreAllMocks()
})

function listServers(servers: PrivateServer[]) {
  server.use(http.get('*/api/private-servers', () => HttpResponse.json({ servers })))
}

function probeAnswer() {
  return http.post('*/api/private-servers/probe', async ({ request }) => {
    expect(await request.json()).toEqual({ url: URL_A })
    return HttpResponse.json({
      id: serverA.id,
      server: { url: URL_A, productName: 'Example Crews', accentColor: null, logoUrl: null, providers: ['dev'] },
    })
  })
}

async function typeAddressAndContinue() {
  fireEvent.change(await screen.findByTestId('private-server-url'), { target: { value: URL_A } })
  fireEvent.click(screen.getByTestId('private-server-continue'))
  expect(await screen.findByTestId('private-server-identity')).toHaveTextContent('Example Crews')
}

describe('PrivateServersSection: connect', () => {
  it('signs in on the server in a new tab and finishes when the gateway says so', async () => {
    let connected = false
    server.use(
      http.get('*/api/private-servers', () => HttpResponse.json({ servers: connected ? [serverA] : [] })),
      probeAnswer(),
      http.post('*/api/private-servers/connect', async ({ request }) => {
        // Only this page's origin is sent; the gateway picks its own callback path.
        expect(await request.json()).toEqual({ url: URL_A, origin: window.location.origin })
        return HttpResponse.json({
          state: 'st-1', authorizeUrl: `${URL_A}/connect?state=st-1`, pasteCode: false,
          server: { url: URL_A, productName: 'Example Crews', accentColor: null, logoUrl: null, providers: [] },
        })
      }),
      http.get('*/api/private-servers/connect/status', ({ request }) => {
        expect(new URL(request.url).searchParams.get('state')).toBe('st-1')
        connected = true
        return HttpResponse.json({ status: 'connected', server: serverA })
      }),
    )
    const tab = fakeTab()
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    renderWithProviders(<PrivateServersSection />)
    expect(await screen.findByTestId('private-servers-empty')).toBeVisible()
    fireEvent.click(screen.getByTestId('private-server-add'))
    await typeAddressAndContinue()
    fireEvent.click(screen.getByTestId('private-server-sign-in'))
    // The tab opens inside the click, cut from this page, then goes to the server.
    expect(open).toHaveBeenCalledWith('about:blank', '_blank')
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(`${URL_A}/connect?state=st-1`))
    expect(tab.opener).toBeNull()
    expect(await screen.findByTestId('private-server-connected')).toHaveTextContent('Connected to Example Crews')
    // The list reads again and shows the server.
    expect(await screen.findByTestId('private-server-card')).toHaveTextContent('Ada on crews.example.com')
  })

  it('takes a pasted code where the server shows one', async () => {
    listServers([])
    server.use(
      probeAnswer(),
      http.post('*/api/private-servers/connect', () => HttpResponse.json({
        state: 'st-2', authorizeUrl: `${URL_A}/connect?state=st-2`, pasteCode: true,
        server: { url: URL_A, productName: 'Example Crews', accentColor: null, logoUrl: null, providers: [] },
      })),
      http.post('*/api/private-servers/connect/finish', async ({ request }) => {
        expect(await request.json()).toEqual({ state: 'st-2', code: 'ABCD-EFGH-JKLM' })
        return HttpResponse.json({ server: serverA })
      }),
    )
    vi.spyOn(window, 'open').mockReturnValue(fakeTab() as unknown as Window)
    renderWithProviders(<PrivateServersSection />)
    fireEvent.click(await screen.findByTestId('private-server-add'))
    await typeAddressAndContinue()
    fireEvent.click(screen.getByTestId('private-server-sign-in'))
    fireEvent.change(await screen.findByTestId('private-server-code'), { target: { value: ' ABCD-EFGH-JKLM ' } })
    fireEvent.click(screen.getByTestId('private-server-finish'))
    expect(await screen.findByTestId('private-server-connected')).toHaveTextContent('Connected to Example Crews')
  })

  it('says a wrong code did not work and goes back to sign in again', async () => {
    listServers([])
    server.use(
      probeAnswer(),
      http.post('*/api/private-servers/connect', () => HttpResponse.json({
        state: 'st-3', authorizeUrl: `${URL_A}/connect`, pasteCode: true,
        server: { url: URL_A, productName: 'Example Crews', accentColor: null, logoUrl: null, providers: [] },
      })),
      http.post('*/api/private-servers/connect/finish', () =>
        HttpResponse.json({ error: 'invalid code', code: 'INVALID_CODE' }, { status: 400 })),
    )
    vi.spyOn(window, 'open').mockReturnValue(fakeTab() as unknown as Window)
    renderWithProviders(<PrivateServersSection />)
    fireEvent.click(await screen.findByTestId('private-server-add'))
    await typeAddressAndContinue()
    fireEvent.click(screen.getByTestId('private-server-sign-in'))
    fireEvent.change(await screen.findByTestId('private-server-code'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByTestId('private-server-finish'))
    expect(await screen.findByTestId('private-server-connect-error')).toHaveTextContent("That code didn't work")
    expect(screen.getByTestId('private-server-sign-in')).toBeVisible()
  })

  it('says an address is not a server', async () => {
    listServers([])
    server.use(http.post('*/api/private-servers/probe', () =>
      HttpResponse.json({ error: 'no', code: 'NOT_A_SERVER' }, { status: 502 })))
    renderWithProviders(<PrivateServersSection />)
    fireEvent.click(await screen.findByTestId('private-server-add'))
    fireEvent.change(await screen.findByTestId('private-server-url'), { target: { value: URL_A } })
    fireEvent.click(screen.getByTestId('private-server-continue'))
    expect(await screen.findByTestId('private-server-connect-error')).toHaveTextContent("isn't a Crew server")
  })
})

describe('PrivateServersSection: the connect dialog', () => {
  it('opens on the address field, with its primary action in the footer', async () => {
    listServers([])
    renderWithProviders(<PrivateServersSection />)
    fireEvent.click(await screen.findByTestId('private-server-add'))
    const field = await screen.findByTestId('private-server-url')
    await waitFor(() => expect(field).toHaveFocus())
    const footer = screen.getByTestId('private-server-continue').closest('.border-t')
    expect(footer).not.toBeNull()
    expect(footer).not.toContainElement(field)
  })
})

describe('PrivateServersSection: a connected server', () => {
  const signedOut: PrivateServer = { id: 'ps-bbbbbbbbbbbb', url: 'https://b.example.com', name: 'B Crews', signedIn: false, member: null }

  it('shows the server and the account it signed in as, and lists no Crews', async () => {
    let crewsRead = false
    server.use(http.get('*/api/private-servers/crews', () => {
      crewsRead = true
      return HttpResponse.json({ servers: [] })
    }))
    listServers([serverA, signedOut])
    renderWithProviders(<PrivateServersSection />)
    const cards = await screen.findAllByTestId('private-server-card')
    expect(cards[0]).toHaveTextContent('Ada on crews.example.com')
    // A server hosts no Kiro: nothing to open, and nothing reads a Crew list.
    expect(within(cards[0]).queryByRole('list')).toBeNull()
    expect(within(cards[0]).queryByTestId('private-server-signed-out')).toBeNull()
    expect(within(cards[1]).getByTestId('private-server-signed-out')).toHaveTextContent('B Crews no longer accepts this sign-in. Connect again to use its runners.')
    expect(within(cards[1]).getByTestId('private-server-reconnect')).toBeVisible()
    expect(within(cards[0]).queryByTestId('private-server-reconnect')).toBeNull()
    expect(crewsRead).toBe(false)
  })

  it('opens Connect again on the server step for a signed-out server', async () => {
    listServers([signedOut])
    server.use(http.post('*/api/private-servers/probe', async ({ request }) => {
      expect(await request.json()).toEqual({ url: signedOut.url })
      return HttpResponse.json({ id: signedOut.id, server: { url: signedOut.url, productName: 'B Crews', accentColor: null, logoUrl: null, providers: [] } })
    }))
    renderWithProviders(<PrivateServersSection />)
    fireEvent.click(await screen.findByTestId('private-server-reconnect'))
    expect(await screen.findByTestId('private-server-identity')).toHaveTextContent('B Crews')
    expect(screen.getByTestId('private-server-sign-in')).toBeVisible()
    // A phone's dialog has no room for Back, Cancel and Sign in in words: Back
    // shows only its arrow there and keeps its name, and the row may wrap.
    const footer = screen.getByTestId('private-server-connect-footer')
    expect(footer).toHaveClass('flex-wrap')
    const back = within(footer).getByRole('button', { name: 'Back' })
    expect(within(back).getByText('Back')).toHaveClass('sr-only', 'sm:not-sr-only')
  })

  it('keeps the server name whole and the account line readable beside the buttons', async () => {
    listServers([signedOut])
    renderWithProviders(<PrivateServersSection />)
    await screen.findByTestId('private-server-reconnect')
    const who = screen.getByTestId('private-server-who')
    // A flex floor under the name block wraps the buttons below it on a phone;
    // with none it shrank to one truncated letter.
    expect(who.className).toMatch(/\bbasis-\[12rem\]/)
    const [name, account] = Array.from(who.children) as HTMLElement[]
    expect(name).toHaveTextContent(signedOut.name)
    expect(name.className).not.toMatch(/\btruncate\b/)
    expect(account).toHaveAttribute('title', account.textContent ?? '')
  })

  it('disconnects after a confirm and reads the list again', async () => {
    let servers = [serverA]
    server.use(
      http.get('*/api/private-servers', () => HttpResponse.json({ servers })),
      http.delete('*/api/private-servers/:id', ({ params }) => {
        expect(params.id).toBe(serverA.id)
        servers = []
        return HttpResponse.json({ ok: true, revoked: true })
      }),
    )
    renderWithProviders(<PrivateServersSection />)
    fireEvent.click(await screen.findByTestId('private-server-disconnect'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByTestId('private-servers-empty')).toBeVisible()
  })

  it('renders nothing in a build that keeps private servers off', async () => {
    let read = false
    server.use(http.get('*/api/private-servers', () => {
      read = true
      return HttpResponse.json({ error: 'off', code: 'PRIVATE_SERVERS_OFF' }, { status: 404 })
    }))
    const view = renderWithProviders(<PrivateServersSection />)
    await waitFor(() => expect(read).toBe(true))
    await waitFor(() => expect(view.container).toBeEmptyDOMElement())
  })
})
