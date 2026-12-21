import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { server } from '../../../integration/mocks/server'
import type { RunnersOverview } from '../../api/client'

import { RunnerPoolsCard } from './RunnerPoolsCard'

const overview: RunnersOverview = {
  enabled: true,
  person: 'p_me',
  pools: [{
    id: 'fast', name: 'Fast', description: '', max_per_person: 1, members: [], capacity: 3, load: 2,
    runners: [
      { profile: 'a', capacity: 2, weight: 1, provider: 'coder', available: true, load: 2 },
      { profile: 'b', capacity: 1, weight: 1, provider: 'sprites', available: true, load: 0 },
    ],
  }],
  profiles: [{
    id: 'team', name: 'Team', description: '', owner: '', when_full: 'fail', wait_secs: 0,
    rules: [{ pool: 'fast', strategy: 'least_loaded', spill_at: 100 }],
  }],
  default_profile: '',
  environments: [{ id: 'a', provider: 'coder' }, { id: 'b', provider: 'sprites' }],
  leases: [{ session_key: 'dashboard:x', pool: 'fast', runner: 'a', person: 'p_alice', profile: 'team', holders: 1, acquired_at: 1, host: 'h' }],
}
let qc: QueryClient
let savedPools: unknown

function renderCard(data: RunnersOverview) {
  server.use(
    http.get('*/api/runners', () => HttpResponse.json(data)),
    http.put('*/api/runners/pools', async ({ request }) => {
      savedPools = await request.json()
      return HttpResponse.json(data)
    }),
    http.post('*/api/runners/plan', () => HttpResponse.json({
      placed: true, pool: 'fast', runner: 'b', rule: 0,
      steps: [{ rule: 0, pool: 'fast', outcome: 'placed', runner: 'b', load: 2, capacity: 3 }],
    })),
  )
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={qc}><RunnerPoolsCard /></QueryClientProvider>)
}

beforeEach(() => { savedPools = undefined })
afterEach(() => { cleanup(); qc.clear() })

describe('RunnerPoolsCard', () => {
  it('shows each group read-only with its live load and the active leases', async () => {
    renderCard(overview)
    const pool = await screen.findByTestId('runner-pool')
    expect(within(pool).getAllByTestId('runner-row')).toHaveLength(2)
    expect(within(pool).getByText('2 of 3 in use')).toBeTruthy()
    expect(within(pool).queryByRole('textbox')).toBeNull()
    expect(screen.getByTestId('runner-leases').textContent).toContain('a in Fast, for p_alice')
  })

  it('edits a group in a dialog and saves the groups without the live fields', async () => {
    renderCard(overview)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Fast' }))
    const dialog = await screen.findByTestId('runner-pool-dialog')
    fireEvent.change(within(dialog).getByLabelText('Per-person limit'), { target: { value: '2' } })
    fireEvent.click(screen.getByTestId('runner-pool-save'))
    await waitFor(() => expect(savedPools).toBeDefined())
    const body = savedPools as { pools: Array<{ runners: object[] }>; default_profile: string }
    expect(body.pools[0].runners[0]).toEqual({ profile: 'a', capacity: 2, weight: 1 })
    expect(body.default_profile).toBe('')
    expect((body.pools[0] as unknown as { max_per_person: number }).max_per_person).toBe(2)
  })

  it('keeps the group ID behind Advanced: locked once saved, filled from a new group\'s name', async () => {
    renderCard(overview)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Fast' }))
    expect(screen.queryByLabelText('Group ID')).toBeNull()
    fireEvent.click(screen.getByTestId('runner-advanced'))
    expect((screen.getByLabelText('Group ID') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByTestId('runner-pool-add'))
    const dialog = await screen.findByTestId('runner-pool-dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'GPU Pool 2' } })
    fireEvent.click(within(dialog).getByTestId('runner-advanced'))
    const newId = within(dialog).getByLabelText('Group ID') as HTMLInputElement
    expect(newId.disabled).toBe(false)
    expect(newId.value).toBe('gpu-pool-2')
  })

  it('writes a profile\'s fallback chain as steps and edits it in a dialog', async () => {
    renderCard({ ...overview, profiles: [{ ...overview.profiles![0], when_full: 'wait', wait_secs: 120, rules: [{ pool: 'fast', strategy: 'least_loaded', spill_at: 75 }] }] })
    const chain = await screen.findByTestId('runner-profile-chain')
    expect(chain.textContent).toContain('Fast until 75% full')
    expect(chain.textContent).toContain('Wait up to 2')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Team' }))
    expect(await screen.findByTestId('runner-profile-dialog')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
  })

  it('shows people by name, in the in-use list and as group members', async () => {
    server.use(
      http.get('*/api/shared-crew/capabilities', () => HttpResponse.json({ shared_crew_preview: true })),
      http.get('*/api/shared-crew/people', () => HttpResponse.json({
        schema_version: 1, directory: { state: 'available' },
        people: [
          { principal: { id: 'p_alice', kind: 'person', display: { name: 'Alice Ng' } }, sources: ['observed'] },
          { principal: { id: 'p_bob', kind: 'person', display: { name: 'Bob Ito' } }, sources: ['observed'] },
        ],
      })),
    )
    renderCard({ ...overview, pools: [{ ...overview.pools![0], members: ['p_alice'] }] })
    await waitFor(() => expect(screen.getByTestId('runner-leases').textContent).toContain('a in Fast, for Alice Ng'))
    expect(within(screen.getByTestId('runner-pool')).getByText(/Alice Ng/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Fast' }))
    const dialog = await screen.findByTestId('runner-pool-dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Alice Ng' }))
    expect(within(dialog).getByText('Everyone')).toBeTruthy()
  })

  it('names you in the in-use list', async () => {
    renderCard({ ...overview, leases: [{ ...overview.leases![0], person: 'p_me' }] })
    expect((await screen.findByTestId('runner-leases')).textContent).toContain('a in Fast, for you')
  })

  it('previews where the next chat would be placed', async () => {
    renderCard(overview)
    fireEvent.click(await screen.findByText('Preview placement'))
    expect((await screen.findByTestId('runner-plan')).textContent).toContain('Rule 1: placed on b in fast')
  })

  it('says which switch to turn on while environment groups are off', async () => {
    renderCard({ enabled: false, off_reason: 'preview_off' })
    expect(await screen.findByText('Environment groups are off. Turn them on in Settings > Developer > Feature Previews.')).toBeTruthy()
    cleanup()
    renderCard({ enabled: false, off_reason: 'developer_flag' })
    expect(await screen.findByText(/restart it with KIROCREW_DEV_MODE=1/)).toBeTruthy()
  })
})
