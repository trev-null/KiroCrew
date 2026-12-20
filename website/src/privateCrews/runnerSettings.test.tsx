import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { Provider } from 'react-redux'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../integration/mocks/server'
import { ThemeProvider } from '../hooks/useTheme'
import { createTestStore } from '../test/helpers'
import { portalApi } from './api'
import { PortalApp } from './PortalApp'
import { seedGatewayReads } from './queryClient'
import type { Pool, Runner, ServerInfo } from './types'

const NOW = 1_800_000_000
const INFO: ServerInfo = {
  api_version: 1, product_name: 'Acme Crews', accent_color: null, logo_url: null, short_name: null,
  lock_theme: false, hidden_surfaces: [], support_url: null, show_powered_by: true, mascot: true,
  public_url: 'https://crews.example.com', providers: [], dev_login: false, local_login: true,
  setup_required: false, hosted_ui: true,
}
const ADA = { id: 'm1', email: 'ada@example.com', name: 'Ada Lovelace', role: 'admin', status: 'active', provider: 'local', groups: [] }

function runner(overrides: Partial<Runner> = {}): Runner {
  return {
    id: 'r-1', name: 'this-pc', labels: [], capacity: 2, status: 'active', info: {}, created_at: NOW - 9000,
    last_seen_at: NOW - 5, load: 1, online: true, pool_id: 'p-static', pool_name: 'Static runners',
    facts: { arch: 'x86_64', os: 'linux', cpu: 8, memory_gb: 32 }, draining: false, ephemeral: false, settings: {},
    isolations: { supported: ['container', 'container_nested'], offered: ['container'], chosen: false, nested: 'podman' },
    recommended_capacity: 7, leases: [], ...overrides,
  }
}

function pool(overrides: Partial<Pool> = {}): Pool {
  return {
    id: 'p-mac', name: 'Mac builders', runners_online: 0, capacity: 0, in_use: 0, free: 0, waiting: 0, held: 0,
    typical_wait_seconds: null, targets: [], hold: { minutes: 60, max_minutes: 480, per_person: 3 }, requires: {},
    aux: { enabled: true, per_person: 2 }, runners: [], ...overrides,
  }
}

function renderPortal(route: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  seedGatewayReads(client)
  return render(
    <QueryClientProvider client={client}>
      <Provider store={createTestStore()}>
        <ThemeProvider>
          <MemoryRouter initialEntries={[route]}>
            <PortalApp />
          </MemoryRouter>
        </ThemeProvider>
      </Provider>
    </QueryClientProvider>,
  )
}

describe('runner settings in the portal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW * 1000)
    portalApi.rememberCsrf('')
    server.use(
      http.get('*/api/v1/info', () => HttpResponse.json(INFO)),
      http.get('*/api/v1/me', () => HttpResponse.json({ member: ADA, csrf: 'c' })),
    )
  })
  afterEach(() => { vi.useRealTimers() })

  it('lists static runners above the pools, without the static pool as a pool', async () => {
    server.use(
      http.get('*/api/v1/admin/runners', () => HttpResponse.json({ runners: [runner(), runner({ id: 'r-2', name: 'mini-1', pool_id: 'p-mac' })] })),
      http.get('*/api/v1/admin/pools', () => HttpResponse.json({ pools: [pool({ id: 'p-static', name: 'Static runners', static: true }), pool()] })),
      http.get('*/api/v1/admin/pools/:id/tokens', () => HttpResponse.json({ tokens: [] })),
    )
    const view = renderPortal('/admin/runners')
    const statics = await screen.findByTestId('static-runners')
    expect(within(statics).getAllByTestId('runner-row')).toHaveLength(1)
    expect(statics).toHaveTextContent('this-pc')
    expect(statics).toHaveTextContent('Container')
    const panels = await screen.findAllByTestId('pool-panel')
    expect(panels).toHaveLength(1)
    expect(panels[0]).toHaveTextContent('Mac builders')
    expect(screen.getByTestId('autoscale-guide')).toHaveTextContent('deploy/private-crews/runner-pools/ecs')
    // Pools live on this page now: the rail has no Pools entry.
    expect(document.querySelector('[data-onboarding-nav="pools"]')).toBeNull()
    view.unmount()
  })

  it('gives a Docker command and a CLI command to register a static runner', async () => {
    let body: unknown = null
    server.use(
      http.get('*/api/v1/admin/runners', () => HttpResponse.json({ runners: [] })),
      http.get('*/api/v1/admin/pools', () => HttpResponse.json({ pools: [] })),
      http.post('*/api/v1/admin/runners/registration-tokens', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({
          token: 'pcreg_x', command: 'kirocrew private-crews runner --server https://crews.example.com --token pcreg_x',
          docker_command: 'docker run -d --name kirocrew-runner kirocrew-runner --token pcreg_x', expires_at: NOW + 3600,
        }, { status: 201 })
      }),
    )
    const view = renderPortal('/admin/runners')
    fireEvent.click(await screen.findByTestId('add-runner'))
    fireEvent.change(screen.getByLabelText('Labels'), { target: { value: 'linux, gpu' } })
    fireEvent.click(screen.getByTestId('create-registration'))
    expect(await screen.findByTestId('runner-docker-command')).toHaveTextContent('docker run -d')
    expect(screen.getByTestId('runner-cli-command')).toHaveTextContent('kirocrew private-crews runner')
    expect(body).toEqual({ labels: ['linux', 'gpu'] })
    view.unmount()
  })

  it('opens a runner, takes the recommended slots and offers it for nested containers', async () => {
    let change: unknown = null
    server.use(
      http.get('*/api/v1/admin/runners/:id', () => HttpResponse.json({ runner: runner() })),
      http.patch('*/api/v1/admin/runners/:id', async ({ request }) => {
        change = await request.json()
        return HttpResponse.json({ runner: runner({ capacity: 7, isolations: { supported: ['container', 'container_nested'], offered: ['container', 'container_nested'], chosen: true, nested: 'podman' } }) })
      }),
    )
    const view = renderPortal('/admin/runners/r-1')
    const settings = await screen.findByTestId('runner-settings')
    expect(screen.getByTestId('runner-page')).toHaveTextContent('this-pc')
    fireEvent.click(within(settings).getByTestId('runner-use-recommended'))
    expect(screen.getByLabelText('Slots')).toHaveValue(7)
    const isolations = within(settings).getByTestId('runner-isolations')
    // Process is not something this runner's agent can run.
    expect(within(isolations).getByRole('switch', { name: /Process/ })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(isolations).getByRole('switch', { name: /Container with Docker/ }))
    fireEvent.click(within(settings).getByTestId('runner-save'))
    await waitFor(() => expect(change).toEqual({ capacity: 7, isolations: ['container', 'container_nested'] }))
    view.unmount()
  })
})
