/**
 * The portal's addresses. The server serves the portal page for each prefix
 * here (`kiro_crew.private_crews.portal.SPA_PATHS` mirrors this list), so a
 * reload or a shared link lands on the same screen.
 */
export const ROUTES = {
  home: '/',
  keys: '/keys',
  secrets: '/secrets',
  /** The landing page's address before it was Home; it redirects there. */
  machines: '/machines',
  members: '/admin/members',
  runners: '/admin/runners',
  pools: '/admin/pools',
  monitoring: '/admin/monitoring',
  audit: '/admin/audit',
  settings: '/admin/settings',
  signIn: '/sign-in',
  setup: '/setup',
  setPassword: '/set-password',
} as const

/** Where a signed-in person lands: their desktops, chats on runners and sign-ins. */
export const HOME = ROUTES.home

/** One runner's page. */
export function runnerPath(id: string): string {
  return `${ROUTES.runners}/${encodeURIComponent(id)}`
}

/** The Runners page's pools section. */
export const POOLS_SECTION = 'pools'

/** The Runners page's shared compute section: the groups people pick from. */
export const COMPUTE_SECTION = 'shared-compute'

export function settingsPath(section?: string): string {
  return section ? `${ROUTES.settings}/${encodeURIComponent(section)}` : ROUTES.settings
}

/** The hash routes of the portal before this one, onto today's paths. */
const LEGACY: Record<string, string> = {
  crews: HOME,
  tokens: ROUTES.keys,
  'admin/members': ROUTES.members,
  'admin/runners': ROUTES.runners,
  'admin/audit': ROUTES.audit,
  'set-password': ROUTES.setPassword,
}

/**
 * The path a legacy `#/...` address means, or null for any other hash. A
 * set-password link (`/#/set-password?token=...`) keeps its query; an open
 * link (`#/open/<id>`) to a Crew, which the server no longer hosts, lands home.
 */
export function legacyHashRoute(hash: string): string | null {
  if (!hash.startsWith('#/')) return null
  const [rawPath, query = ''] = hash.slice(2).split('?')
  const path = rawPath.replace(/\/+$/, '')
  if (path.startsWith('open/')) return HOME
  if (path === 'admin/settings' || path.startsWith('admin/settings/')) {
    return settingsPath(path.slice('admin/settings/'.length) || undefined)
  }
  const target = LEGACY[path] ?? (path === '' ? HOME : null)
  if (!target) return null
  return query ? `${target}?${query}` : target
}
