import { describe, expect, it } from 'vitest'
import { HOME, ROUTES, legacyHashRoute, settingsPath } from './routes'

describe('portal routes', () => {
  it('builds the settings addresses with their parts encoded', () => {
    expect(settingsPath()).toBe(ROUTES.settings)
    expect(settingsPath('sign_in')).toBe('/admin/settings/sign_in')
  })

  it.each([
    ['#/crews', HOME],
    ['#/', HOME],
    ['#/tokens', ROUTES.keys],
    ['#/admin/members/', ROUTES.members],
    ['#/admin/runners', ROUTES.runners],
    ['#/admin/audit', ROUTES.audit],
    ['#/admin/settings', ROUTES.settings],
    ['#/admin/settings/branding', '/admin/settings/branding'],
    ['#/set-password?token=abc', '/set-password?token=abc'],
    ['#/open/c1?path=%2Fchat', HOME],
  ])('moves the legacy address %s onto %s', (hash, path) => {
    expect(legacyHashRoute(hash)).toBe(path)
  })

  it.each(['', '#', '#section', '#/unknown'])('leaves %j alone', hash => {
    expect(legacyHashRoute(hash)).toBeNull()
  })
})
