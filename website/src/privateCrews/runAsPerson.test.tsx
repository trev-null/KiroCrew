/**
 * Crews on each person: every person's work runs on the Kiro key they saved.
 * Settings > Run as offers it (on by default, and the server's default), beside
 * the owner's own key, and a saved section leaves out what equals the server's
 * own defaults. Creating a Crew on it says whose key the work counts toward, and
 * asks a person with no saved key to add one.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { server } from '../../integration/mocks/server'
import { portalApi } from './api'
import { RunAsSection, runAsOutgoing } from './settings/RunAsSection'
import { CreateCrewDialog } from './crews/CrewDialogs'
import type { RunAsChoices, SettingsView } from './types'

function view(settings: Record<string, unknown>): SettingsView {
  return {
    section: { id: 'run_as', kind: 'config', component: 'kc-settings-run-as', secret_paths: ['service_accounts.*.env.*'] },
    settings, source: 'saved', file_sets: false, updated_at: 1_700_000_000, updated_by: 'm1', secrets: {},
  } as SettingsView
}

const CHOICES: RunAsChoices = {
  default: 'person',
  choices: [
    { value: 'person', mode: 'person', name: 'Each person', description: '', harnesses: [] },
    { value: 'owner', mode: 'owner', name: 'Ada', description: '', harnesses: [] },
  ],
  kiro_key: { set: false, hint: null, updated_at: null },
  harness_credentials: [],
}

function renderWith(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  portalApi.rememberCsrf('csrf-p')
  server.use(
    http.get('*/api/v1/run-as', () => HttpResponse.json(CHOICES)),
    http.get('*/api/v1/profiles', () => HttpResponse.json({ profiles: [], default_profile: '' })),
  )
})

describe('the saved run-as section', () => {
  it('leaves out what equals the server defaults', () => {
    expect(runAsOutgoing({ person: { allowed: true }, owner: { allowed: true }, default: 'person' })).toEqual({})
    expect(runAsOutgoing({ default: 'owner' })).toEqual({ default: 'owner' })
    expect(runAsOutgoing({ person: { allowed: false }, default: 'owner' })).toEqual({ person: { allowed: false } })
  })
})

describe('Settings > Run as', () => {
  it('turning each person off moves the default to the owner', async () => {
    let saved: { settings?: Record<string, unknown> } | null = null
    server.use(
      http.get('*/api/v1/admin/settings/run_as', () => HttpResponse.json(view({}))),
      http.put('*/api/v1/admin/settings/run_as', async ({ request }) => {
        saved = await request.json() as typeof saved
        return HttpResponse.json(view(saved?.settings ?? {}))
      }),
    )
    renderWith(<RunAsSection />)
    const toggle = await screen.findByRole('switch', { name: "Crews may run on each person's own key" })
    expect(toggle).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'New Crews' }).textContent).toContain("Each person's own Kiro key")
    fireEvent.click(toggle)
    fireEvent.click(await screen.findByTestId('settings-save'))
    await waitFor(() => expect(saved).not.toBeNull())
    expect(saved!.settings).toEqual({ person: { allowed: false } })
  })
})

describe('creating a Crew on each person', () => {
  it('says the work counts toward each person and asks for a key', async () => {
    renderWith(<CreateCrewDialog open onClose={() => {}} onCreated={() => {}} />)
    expect(await screen.findByText(/runs on the Kiro key they saved under Keys & tokens/)).toBeVisible()
    expect(screen.getByText(/You haven't saved your Kiro key yet/)).toBeVisible()
    expect(screen.queryByText(/works through the key it runs as/)).toBeNull()
  })
})
