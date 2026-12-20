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
import { factsLabel, waitingReason } from './pools/poolModel'
import type { MetricsSnapshot, Pool, RunnerLease, ServerInfo } from './types'

const NOW = 1_800_000_000
const INFO: ServerInfo = {
  api_version: 1, product_name: 'Acme Crews', accent_color: null, logo_url: null, short_name: null,
  lock_theme: false, hidden_surfaces: [], support_url: null, show_powered_by: true, mascot: true,
  public_url: 'https://crews.example.com', providers: [], dev_login: false, local_login: true,
  setup_required: false, hosted_ui: true,
}
const ADA = { id: 'm1', email: 'ada@example.com', name: 'Ada Lovelace', role: 'admin', status: 'active', provider: 'local', groups: [] }
const BOB = { ...ADA, id: 'm2', name: 'Bob', email: 'bob@example.com', role: 'member' }

const MAC = { arch: 'arm64', os: 'macos', os_version: '15' }

function pool(overrides: Partial<Pool> = {}): Pool {
  return {
    id: 'p-mac', name: 'Mac builders', runners_online: 1, capacity: 2, in_use: 1, free: 1, waiting: 0, held: 1,
    typical_wait_seconds: 12, targets: [{ label: 'arm64 · macOS 15', facts: MAC, runners: 1, free: 1 }],
    hold: { minutes: 60, max_minutes: 480, per_person: 3 }, requires: {}, aux: { enabled: true, per_person: 2 },
    ...overrides,
  }
}

function lease(overrides: Partial<RunnerLease> = {}): RunnerLease {
  return {
    id: 'l-1', kind: 'aux', label: 'Borrowed by a chat 1a2b', pool_id: 'p-mac', pool_name: 'Mac builders',
    runner_id: 'r-1', runner_name: 'mini-1', runner_facts: MAC, state: 'held', detail: '', hold_minutes: 60,
    hold_until: NOW + 1800, requested_at: NOW - 600, started_at: NOW - 590, ended_at: null, end_reason: null,
    parked_until: null, ...overrides,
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

describe('runner pools in the portal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW * 1000)
    portalApi.rememberCsrf('')
    server.use(http.get('*/api/v1/info', () => HttpResponse.json(INFO)))
  })
  afterEach(() => { vi.useRealTimers() })

  it('reads facts the way the server labels a pool target', () => {
    expect(factsLabel(MAC)).toBe('arm64 · macOS 15')
    expect(factsLabel({ arch: 'x86_64', os: 'linux', gpu: 2 })).toBe('x86_64 · Linux · GPU: 2')
    expect(factsLabel(null)).toBe('')
  })

  it('says why a lease waits, by pool name, and keeps any other detail as it came', () => {
    const names = new Map([['p-mac', 'Mac minis'], ['p-linux', 'Linux builders']])
    expect(waitingReason('p-mac: full, p-linux: person_cap', names))
      .toBe("Mac minis is full. You're using your share of Linux builders.")
    expect(waitingReason('p-gone: spill', names)).toBe('p-gone is busy.')
    expect(waitingReason('the runner went away', names)).toBe('the runner went away')
  })

  it('shows a member the machines they can borrow and resumes a kept runner', async () => {
    let resumed = ''
    server.use(
      http.get('*/api/v1/me', () => HttpResponse.json({ member: BOB, csrf: 'c' })),
      http.get('*/api/v1/pools', () => HttpResponse.json({ pools: [pool()] })),
      http.get('*/api/v1/leases', () => HttpResponse.json({ leases: [lease()] })),
      http.post('*/api/v1/leases/:id/resume', ({ params }) => {
        resumed = String(params.id)
        return HttpResponse.json({ lease: lease({ state: 'active' }) })
      }),
    )
    const view = renderPortal('/machines')
    expect(await screen.findByTestId('pool-card')).toHaveTextContent('Mac builders')
    expect(screen.getByTestId('pool-target')).toHaveTextContent('arm64 · macOS 15')
    const row = await screen.findByTestId('lease-row')
    expect(row).toHaveTextContent('Borrowed by a chat 1a2b')
    expect(within(row).getByTestId('lease-state')).toHaveTextContent('Kept')
    expect(row).toHaveTextContent('mini-1 · arm64 · macOS 15 · Mac builders')
    // Members see Machines in the rail, never the admin pages.
    expect(document.querySelector('[data-onboarding-nav="machines"]')).not.toBeNull()
    expect(document.querySelector('[data-onboarding-nav="pools"]')).toBeNull()
    fireEvent.click(within(row).getByTestId('lease-resume'))
    await waitFor(() => expect(resumed).toBe('l-1'))
    view.unmount()
  })

  it('says so when a member holds no runner', async () => {
    server.use(
      http.get('*/api/v1/me', () => HttpResponse.json({ member: BOB, csrf: 'c' })),
      http.get('*/api/v1/pools', () => HttpResponse.json({ pools: [pool({ targets: [], free: 0, runners_online: 0 })] })),
      http.get('*/api/v1/leases', () => HttpResponse.json({ leases: [] })),
    )
    const view = renderPortal('/machines')
    expect(await screen.findByTestId('no-leases')).toBeVisible()
    expect(await screen.findByText('No runners online.')).toBeVisible()
    view.unmount()
  })

  it('lists pools for an administrator with runners, demand and tokens, and drains a runner', async () => {
    let drained: unknown = null
    const admin = pool({
      settings: {
        isolation: 'container', strategy: 'least_loaded', spill_at: 100, requires: {},
        hold: { minutes: 60, max_minutes: 480, per_person: 3 }, idle_minutes: 30, per_person: 0,
        autoscale: { min: 1, max: 8, spare: 1, slots_per_runner: 2 }, snapshots: { enabled: false, retention_days: 14 },
        aux: { enabled: true, per_person: 2 }, everyone: true,
      },
      runners: [{
        id: 'r-1', name: 'mini-1', labels: [], capacity: 2, status: 'active', info: {}, created_at: NOW - 9000,
        last_seen_at: NOW - 5, load: 1, online: true, pool_id: 'p-mac', facts: MAC, draining: false,
        ephemeral: false, rotated_at: null,
      }],
      demand: { active: 0, held: 1, waiting: 0, online_runners: 1, desired_slots: 2, desired_runners: 1, protected_runners: ['r-1'] },
    })
    server.use(
      http.get('*/api/v1/me', () => HttpResponse.json({ member: ADA, csrf: 'c' })),
      http.get('*/api/v1/admin/pools', () => HttpResponse.json({ pools: [admin] })),
      http.get('*/api/v1/admin/runners', () => HttpResponse.json({ runners: [] })),
      http.get('*/api/v1/admin/pools/:id/tokens', () => HttpResponse.json({ tokens: [{
        id: 'pt-1', pool_id: 'p-mac', kind: 'enroll', name: 'Mac minis', labels: [], created_at: NOW - 100,
        expires_at: NOW + 86400, revoked_at: null, last_used_at: null, uses: 1, live: true,
      }] })),
      http.post('*/api/v1/admin/runners/:id/drain', async ({ request }) => {
        drained = await request.json()
        return HttpResponse.json({ draining: true })
      }),
    )
    const view = renderPortal('/admin/pools')
    // The old Pools address lands on the Runners page, whose pools sit below its static runners.
    expect(await screen.findByTestId('runners-page')).toBeVisible()
    const panel = await screen.findByTestId('pool-panel')
    expect(panel).toHaveTextContent('Autoscaled 1–8')
    expect(within(panel).getByTestId('pool-runner')).toHaveTextContent('mini-1')
    expect(await within(panel).findByTestId('pool-token')).toHaveTextContent('Mac minis')
    fireEvent.click(within(panel).getByTestId('pool-runner-drain'))
    await waitFor(() => expect(drained).toEqual({ draining: true }))
    view.unmount()
  })

  it('creates a pool and goes straight to adding its runners', async () => {
    let body: unknown = null
    server.use(
      http.get('*/api/v1/me', () => HttpResponse.json({ member: ADA, csrf: 'c' })),
      http.get('*/api/v1/admin/pools', () => HttpResponse.json({ pools: [] })),
      http.get('*/api/v1/admin/runners', () => HttpResponse.json({ runners: [] })),
      http.post('*/api/v1/admin/pools', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ pool: pool({ id: 'p-new', name: 'Linux' }) }, { status: 201 })
      }),
    )
    const view = renderPortal('/admin/runners')
    fireEvent.click(await screen.findByTestId('add-pool'))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Linux' } })
    fireEvent.click(screen.getByTestId('pool-save'))
    await waitFor(() => expect(body).toMatchObject({ name: 'Linux', settings: { everyone: true, hold: { minutes: 60 } } }))
    const title = await screen.findByText('Add runners to Linux')
    await waitFor(() => expect(title).toBeVisible())
    view.unmount()
  })

  it('shows waits per pool and the failure counters on Monitoring', async () => {
    const metrics: MetricsSnapshot = {
      pools: [{
        id: 'p-mac', name: 'Mac builders', leases: { waiting: 2 }, waiting: 2, oldest_wait_seconds: 95,
        runners: { online: 1, busy: 1, draining: 0, offline: 1 }, capacity_slots: 2, used_slots: 2,
        desired_runners: 2, wait_p50_seconds: 4, wait_p95_seconds: 40, waits_last_hour: 9,
      }],
      snapshot_stored_bytes: 2048,
      counters: [
        { name: 'pcs_runners_lost_total', pool_id: 'p-mac', label: '', value: 3 },
        { name: 'pcs_lease_wait_seconds_bucket', pool_id: 'p-mac', label: '1', value: 7 },
      ],
      at: NOW,
    }
    server.use(
      http.get('*/api/v1/me', () => HttpResponse.json({ member: ADA, csrf: 'c' })),
      http.get('*/api/v1/metrics', () => HttpResponse.json(metrics)),
      http.get('*/api/v1/admin/metrics-tokens', () => HttpResponse.json({ tokens: [] })),
    )
    const view = renderPortal('/admin/monitoring')
    const row = await screen.findByTestId('metrics-pool')
    expect(row).toHaveTextContent('Mac builders')
    expect(row).toHaveTextContent('1 of 2 online')
    const counters = screen.getByTestId('metrics-counters')
    expect(counters).toHaveTextContent('Runners lost3')
    // Histogram rows are for scrapers, not a counter tile.
    expect(counters).not.toHaveTextContent('bucket')
    expect(await screen.findByText(/\/metrics refuses every request/)).toBeVisible()
    view.unmount()
  })

  it('sends the shared folder when a Crew is created with one', async () => {
    let body: unknown = null
    server.use(
      http.get('*/api/v1/me', () => HttpResponse.json({ member: ADA, csrf: 'c' })),
      http.get('*/api/v1/crews', () => HttpResponse.json({ crews: [] })),
      http.get('*/api/v1/profiles', () => HttpResponse.json({ profiles: [{ id: 'default', name: 'Default', backend: 'runner' }], default_profile: 'default' })),
      http.get('*/api/v1/run-as', () => HttpResponse.json({ default: 'owner', choices: [{ value: 'owner', label: 'You', mode: 'owner' }], kiro_key: { set: true, hint: 'abcd', updated_at: null } })),
      http.post('*/api/v1/crews', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ error: { code: 'invalid_folder', message: 'nope' } }, { status: 400 })
      }),
    )
    const view = renderPortal('/crews')
    fireEvent.click((await screen.findAllByRole('button', { name: /New Crew/ }))[0])
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Pairing' } })
    fireEvent.change(screen.getByTestId('create-crew-folder'), { target: { value: 'web-app' } })
    fireEvent.click(screen.getByTestId('create-crew-submit'))
    await waitFor(() => expect(body).toMatchObject({ name: 'Pairing', folder: 'web-app' }))
    view.unmount()
  })
})
