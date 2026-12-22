import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { Provider } from 'react-redux'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../../integration/mocks/server'
import { ThemeProvider } from '../../hooks/useTheme'
import { createTestStore } from '../../test/helpers'
import { portalApi } from '../api'
import { CloudSandboxes } from './CloudSandboxes'
import type { Pool, PoolCloud, PoolCloudAnswer } from '../types'

const NOW = 1_800_000_000
const ADMIN = { id: 'm1', email: 'ada@example.com', name: 'Ada', role: 'admin', status: 'active', provider: 'local', groups: [] }
const POOL = {
  id: 'p-1', name: 'Sandboxes', runners_online: 0, capacity: 0, in_use: 0, free: 0, waiting: 0, held: 0,
  typical_wait_seconds: null, targets: [], hold: { minutes: 60, max_minutes: 480, per_person: 3 }, requires: {},
  aux: { enabled: true, per_person: 2 },
  settings: { autoscale: { min: 0, max: 4, spare: 0, slots_per_runner: 1 } },
} as unknown as Pool

const SAVED: PoolCloud = {
  provider: 'e2b', template: 'kirocrew-runner', api_url: 'https://api.e2b.app', sandbox_domain: '', connect_to: '',
  cpu_count: 0, memory_mb: 0, max_lifetime_minutes: 60, suspend_days: 3, suspend_per_person: 3, snapshot_days: 14, enabled: true, key_set: true, key_hint: '…1234',
  updated_at: NOW,
  status: {
    checked_at: NOW, error: null, running: 1, booting: 0, wanted: 1, suspended: 2, started: 2, stopped: 1,
    recent_stops: [{ sandbox: 'sbx1', reason: 'lease_ended', at: NOW - 60 }],
  },
}

function answer(cloud: PoolCloud | null): PoolCloudAnswer {
  return { cloud, template_file: 'FROM ghcr.io/kirodotdev/kirocrew:stable\n', template_command: 'e2b template create kirocrew-runner' }
}

function renderCloud() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Provider store={createTestStore()}>
        <ThemeProvider>
          <MemoryRouter>
            <CloudSandboxes pool={POOL} />
          </MemoryRouter>
        </ThemeProvider>
      </Provider>
    </QueryClientProvider>,
  )
}

describe('a pool\'s cloud sandboxes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW * 1000)
    portalApi.rememberCsrf('')
    server.use(http.get('*/api/v1/me', () => HttpResponse.json({ ...ADMIN, csrf: 'c1' })))
  })
  afterEach(() => { vi.useRealTimers() })

  it('sets E2B up inline and sends the key once', async () => {
    let sent: Record<string, unknown> | null = null
    server.use(
      http.get('*/api/v1/admin/pools/p-1/cloud', () => HttpResponse.json(answer(sent ? SAVED : null))),
      http.put('*/api/v1/admin/pools/p-1/cloud', async ({ request }) => {
        sent = await request.json() as Record<string, unknown>
        return HttpResponse.json(answer(SAVED))
      }),
    )
    renderCloud()
    fireEvent.click(await screen.findByTestId('pool-cloud-setup'))
    expect(screen.getByTestId('pool-cloud-save')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'kirocrew-runner' } })
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'e2b_secret_1234' } })
    fireEvent.click(screen.getByTestId('pool-cloud-save'))
    await waitFor(() => expect(sent).not.toBeNull())
    expect(sent).toMatchObject({ provider: 'e2b', template: 'kirocrew-runner', api_key: 'e2b_secret_1234', enabled: true })
    const summary = await screen.findByTestId('pool-cloud-summary')
    expect(summary.textContent).toContain('Key …1234')
    expect(summary.textContent).not.toContain('e2b_secret_1234')
    expect(screen.getByTestId('pool-cloud-stops').textContent).toContain('lease ended')
  })

  it('keeps the saved key when an edit leaves it empty, and confirms a removal in place', async () => {
    let sent: Record<string, unknown> | null = null
    let removed = false
    server.use(
      http.get('*/api/v1/admin/pools/p-1/cloud', () => HttpResponse.json(answer(removed ? null : SAVED))),
      http.put('*/api/v1/admin/pools/p-1/cloud', async ({ request }) => {
        sent = await request.json() as Record<string, unknown>
        return HttpResponse.json(answer(SAVED))
      }),
      http.delete('*/api/v1/admin/pools/p-1/cloud', () => { removed = true; return new HttpResponse(null, { status: 204 }) }),
    )
    renderCloud()
    fireEvent.click(await screen.findByTestId('pool-cloud-edit'))
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'other' } })
    fireEvent.click(screen.getByTestId('pool-cloud-save'))
    await waitFor(() => expect(sent).not.toBeNull())
    expect(sent).not.toHaveProperty('api_key')
    expect(sent).toMatchObject({ template: 'other' })

    fireEvent.click(await screen.findByTestId('pool-cloud-remove'))
    fireEvent.click(screen.getByTestId('pool-cloud-remove-yes'))
    await waitFor(() => expect(removed).toBe(true))
    expect(await screen.findByTestId('pool-cloud-setup')).toBeInTheDocument()
  })

  it('shows what is suspended, and sends how long idle chats are kept', async () => {
    let sent: Record<string, unknown> | null = null
    server.use(
      http.get('*/api/v1/admin/pools/p-1/cloud', () => HttpResponse.json(answer(SAVED))),
      http.put('*/api/v1/admin/pools/p-1/cloud', async ({ request }) => {
        sent = await request.json() as Record<string, unknown>
        return HttpResponse.json(answer(SAVED))
      }),
    )
    renderCloud()
    expect((await screen.findByTestId('pool-cloud-summary')).textContent).toContain('2 suspended')
    fireEvent.click(screen.getByTestId('pool-cloud-edit'))
    fireEvent.change(screen.getByLabelText('Keep idle chats (days)'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Kept chats per person'), { target: { value: '5' } })
    expect(screen.getByLabelText('Then keep their files (days)')).toHaveValue(14)
    fireEvent.change(screen.getByLabelText('Then keep their files (days)'), { target: { value: '30' } })
    fireEvent.click(screen.getByTestId('pool-cloud-save'))
    await waitFor(() => expect(sent).not.toBeNull())
    expect(sent).toMatchObject({ suspend_days: 0, suspend_per_person: 5, snapshot_days: 30 })
  })

  it('sends a self-hosted service\'s domain and loopback pin', async () => {
    let sent: Record<string, unknown> | null = null
    server.use(
      http.get('*/api/v1/admin/pools/p-1/cloud', () => HttpResponse.json(answer(SAVED))),
      http.put('*/api/v1/admin/pools/p-1/cloud', async ({ request }) => {
        sent = await request.json() as Record<string, unknown>
        return HttpResponse.json(answer(SAVED))
      }),
    )
    renderCloud()
    fireEvent.click(await screen.findByTestId('pool-cloud-edit'))
    fireEvent.change(screen.getByLabelText('API address'), { target: { value: 'http://api.local.e2b.test:28080' } })
    fireEvent.change(screen.getByLabelText('Sandbox domain'), { target: { value: 'local.e2b.test:28090' } })
    fireEvent.change(screen.getByLabelText('Connect to'), { target: { value: '127.0.0.1' } })
    fireEvent.click(screen.getByTestId('pool-cloud-save'))
    await waitFor(() => expect(sent).not.toBeNull())
    expect(sent).toMatchObject({
      api_url: 'http://api.local.e2b.test:28080',
      sandbox_domain: 'local.e2b.test:28090',
      connect_to: '127.0.0.1',
    })
  })
})
