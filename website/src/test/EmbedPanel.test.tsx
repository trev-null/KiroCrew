/**
 * Settings > Embed: the config writes, origin validation, the host key
 * shown once, revoke, and the "Try it" snippet. The API is mocked; the gateway
 * owns validation, the panel only mirrors it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { EmbedConfig, EmbedHost } from '../api/client/embed'

const BASE: EmbedConfig = {
  enabled: true,
  allowed_origins: ['https://console.example.com'],
  components: [],
  token_ttl_seconds: 3600,
  allow_theme_overrides: true,
}
const HOST_ROW: EmbedHost = {
  id: 'h1', name: 'Ops console', origins: ['https://console.example.com'], key_prefix: 'kce_h1_ab', created_at: 1_700_000_000, last_used_at: null,
}

const m = vi.hoisted(() => ({
  viewerOwnerOk: vi.fn(),
  embedConfig: vi.fn(),
  updateEmbedConfig: vi.fn(),
  embedHosts: vi.fn(),
  createEmbedHost: vi.fn(),
  revokeEmbedHost: vi.fn(),
  mintEmbedToken: vi.fn(),
  confirm: vi.fn(),
  copy: vi.fn(),
}))
vi.mock('../api/client', async importOriginal => {
  const mod = await importOriginal<typeof import('../api/client')>()
  return {
    ...mod,
    api: {
      ...mod.api,
      viewerOwnerOk: m.viewerOwnerOk,
      embedConfig: m.embedConfig,
      updateEmbedConfig: m.updateEmbedConfig,
      embedHosts: m.embedHosts,
      createEmbedHost: m.createEmbedHost,
      revokeEmbedHost: m.revokeEmbedHost,
      mintEmbedToken: m.mintEmbedToken,
    },
  }
})
vi.mock('../lib/appConfirm', () => ({ askAppConfirm: m.confirm }))
vi.mock('../utils/clipboard', () => ({ copyToClipboard: m.copy }))

import { EmbedPanel } from '../pages/settings/EmbedPanel'

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><EmbedPanel /></QueryClientProvider>)
}

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset()
  m.viewerOwnerOk.mockResolvedValue(true)
  m.embedConfig.mockResolvedValue(BASE)
  m.updateEmbedConfig.mockImplementation(async (patch: Partial<EmbedConfig>) => ({ ...BASE, ...patch }))
  m.embedHosts.mockResolvedValue([HOST_ROW])
  m.copy.mockResolvedValue(true)
  // Each test that drives one of these sets its own answer; the default keeps a
  // stray call from answering with an earlier test's value.
  m.confirm.mockResolvedValue(false)
  m.createEmbedHost.mockRejectedValue(new Error('createEmbedHost: not set by this test'))
  m.revokeEmbedHost.mockRejectedValue(new Error('revokeEmbedHost: not set by this test'))
  m.mintEmbedToken.mockRejectedValue(new Error('mintEmbedToken: not set by this test'))
})

describe('EmbedPanel', () => {
  it('holds the panel for a teammate', async () => {
    m.viewerOwnerOk.mockResolvedValue(false)
    renderPanel()
    expect(await screen.findByTestId('embed-owner-only')).toBeTruthy()
    expect(m.embedConfig).not.toHaveBeenCalled()
  })

  it('writes the master switch', async () => {
    renderPanel()
    await screen.findByTestId('embed-panel')
    fireEvent.click(screen.getByRole('switch', { name: 'Allow embeds' }))
    await waitFor(() => expect(m.updateEmbedConfig).toHaveBeenCalledWith({ enabled: false }))
  })

  it('refuses an invalid origin, and writes a valid list when the field loses focus', async () => {
    renderPanel()
    await screen.findByTestId('embed-panel')
    const box = screen.getByDisplayValue('https://console.example.com')
    fireEvent.change(box, { target: { value: 'https://console.example.com\nhttp://evil.example' } })
    expect(await screen.findByTestId('embed-origins-problem')).toBeTruthy()
    fireEvent.blur(box)
    expect(m.updateEmbedConfig).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: 'https://console.example.com\nhttps://two.example.com/' } })
    fireEvent.blur(box)
    await waitFor(() => expect(m.updateEmbedConfig).toHaveBeenCalledWith({
      allowed_origins: ['https://console.example.com', 'https://two.example.com'],
    }))
  })

  it('says "All components" outright, and writes a chosen list', async () => {
    renderPanel()
    await screen.findByTestId('embed-panel')
    expect(screen.queryByRole('checkbox', { name: 'Projects' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Only these' }))
    expect(screen.getByTestId('embed-components-pick')).toBeTruthy()
    expect(m.updateEmbedConfig).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Projects' }))
    await waitFor(() => expect(m.updateEmbedConfig).toHaveBeenCalledWith({ components: ['projects'] }))
  })

  it('takes the token lifetime in minutes and writes seconds', async () => {
    renderPanel()
    await screen.findByTestId('embed-panel')
    const ttl = screen.getByLabelText('Token lifetime (minutes)')
    expect((ttl as HTMLInputElement).value).toBe('60')
    fireEvent.change(ttl, { target: { value: '90' } })
    fireEvent.blur(ttl)
    await waitFor(() => expect(m.updateEmbedConfig).toHaveBeenCalledWith({ token_ttl_seconds: 5400 }))
  })

  it('shows a created host key once, then forgets it', async () => {
    m.createEmbedHost.mockResolvedValue({ host: { ...HOST_ROW, id: 'h2', name: 'Portal' }, key: 'kce_h2_secretvalue' })
    renderPanel()
    await screen.findAllByTestId('embed-host-row')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Portal' } })
    fireEvent.change(screen.getByLabelText('Origins this key may mint for'), { target: { value: 'https://console.example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /Add host key/ }))
    await waitFor(() => expect(m.createEmbedHost).toHaveBeenCalledWith({ name: 'Portal', origins: ['https://console.example.com'] }))
    expect((await screen.findByTestId('embed-new-key-value')).textContent).toBe('kce_h2_secretvalue')
    fireEvent.click(screen.getByRole('button', { name: /Copy key/ }))
    await waitFor(() => expect(m.copy).toHaveBeenCalledWith('kce_h2_secretvalue'))
    fireEvent.click(screen.getByRole('button', { name: "I've stored it" }))
    expect(screen.queryByTestId('embed-new-key')).toBeNull()
  })

  it('will not create a key for an origin the config does not allow', async () => {
    renderPanel()
    await screen.findAllByTestId('embed-host-row')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Portal' } })
    fireEvent.change(screen.getByLabelText('Origins this key may mint for'), { target: { value: 'https://other.example.com' } })
    expect(await screen.findByTestId('embed-host-origins-problem')).toBeTruthy()
    expect((screen.getByRole('button', { name: /Add host key/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('revokes a host after confirmation', async () => {
    m.confirm.mockResolvedValue(true)
    m.revokeEmbedHost.mockResolvedValue(undefined)
    renderPanel()
    const row = (await screen.findAllByTestId('embed-host-row'))[0]
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke Ops console' }))
    await waitFor(() => expect(m.revokeEmbedHost).toHaveBeenCalledWith('h1'))
  })

  it('mints a token and builds a snippet for the chosen origin', async () => {
    m.mintEmbedToken.mockResolvedValue({ token: 'tok.abc', expires_at: 1_700_003_600, embed_url: 'x' })
    renderPanel()
    await screen.findByTestId('embed-panel')
    fireEvent.click(screen.getByRole('button', { name: /Mint token and snippet/ }))
    await waitFor(() => expect(m.mintEmbedToken).toHaveBeenCalledWith({ origin: 'https://console.example.com' }))
    const snippet = await screen.findByTestId('embed-try-snippet')
    expect(snippet.textContent).toContain('/embed-sdk/kirocrew-embed.js')
    expect(snippet.textContent).toContain('token="tok.abc"')
    expect(snippet.textContent).toContain('component="chat"')
  })

  it('says why Try it is unavailable while embedding is off', async () => {
    m.embedConfig.mockResolvedValue({ ...BASE, enabled: false })
    renderPanel()
    expect(await screen.findByTestId('embed-try-blocked')).toBeTruthy()
  })
})
