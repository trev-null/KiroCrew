/**
 * The Private Shared Crews portal's client for its server's REST API
 * (`/api/v1`, plus the `/auth/*` sign-in routes), on the dashboard's blessed
 * transport (`api/apiTransport`, extension-seams "API methods"): requests go
 * through `apiTransport.request`, so a throttled write is retried and a failed
 * send is journaled like every other request the app makes. The private server
 * has no `X-Session-Key`; a browser authenticates with its session cookie and
 * sends the CSRF value `GET /api/v1/me` answers on every write.
 *
 * Errors are `{"error": {"code", "message"}}` (private-crews.md § 5), surfaced
 * as `PortalApiError` with the server's code, so a screen can branch on it.
 */
import { apiTransport } from '../api/apiTransport'
import type {
  ApiToken, AuditEntry, ComputeGroup, ComputeGroupChange, DeployTemplates, Directory, LocalAccount, Me, Member, MemberGroup,
  MetricsSnapshot, MetricsToken, NewPoolToken, PasswordLink, Pool, PoolCloudAnswer, PoolCloudChange, PoolSettings, PoolToken, PoolTokenKind,
  RegistrationToken, Runner, RunnerChange, RunnerLease, ServerInfo, SettingsDoc, SettingsList, SettingsView,
  SetupState, SharedFolder,
} from './types'

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export class PortalApiError extends Error {
  readonly status: number
  readonly code: string
  /** The error object's other fields, beyond its code and message. */
  readonly detail: Record<string, unknown>
  constructor(status: number, code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message || code)
    this.name = 'PortalApiError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

interface RequestOptions {
  body?: unknown
  query?: Record<string, string | number | undefined | null>
  /** A call made before anyone is signed in (setup, password sign-in): its
   *  `Origin` protects it, and there is no CSRF value to send yet. */
  anonymous?: boolean
  signal?: AbortSignal
}

const enc = (v: string) => encodeURIComponent(v)

export class PrivateCrewsApi {
  private csrf = ''
  private unauthorizedListeners = new Set<() => void>()

  /** Called whenever the server answers 401: the session ended. */
  onUnauthorized(listener: () => void): () => void {
    this.unauthorizedListeners.add(listener)
    return () => { this.unauthorizedListeners.delete(listener) }
  }

  rememberCsrf(value: string | undefined): void {
    this.csrf = value ?? ''
  }

  async request<T>(method: string, path: string, { body, query, anonymous = false, signal }: RequestOptions = {}): Promise<T> {
    let target = path
    if (query) {
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
      const qs = params.toString()
      if (qs) target += `?${qs}`
    }
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (WRITES.has(method) && !anonymous) {
      if (!this.csrf) await this.me()
      if (this.csrf) headers['X-PCS-CSRF'] = this.csrf
    }
    let response: Response
    try {
      response = await apiTransport.request(target, {
        method,
        headers,
        credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err
      throw new PortalApiError(0, 'network', '')
    }
    const text = response.status === 204 ? '' : await response.text()
    let payload: unknown = null
    if (text) {
      try { payload = JSON.parse(text) } catch { payload = null }
    }
    if (!response.ok) {
      const error = (payload as { error?: { code?: string; message?: string } & Record<string, unknown> } | null)?.error ?? {}
      if (response.status === 401) {
        this.csrf = ''
        for (const listener of this.unauthorizedListeners) listener()
      }
      throw new PortalApiError(response.status, error.code || `http_${response.status}`, error.message || '', error)
    }
    return (payload ?? {}) as T
  }

  // -- identity -------------------------------------------------------------
  info = () => this.request<ServerInfo>('GET', '/api/v1/info')

  me = async (): Promise<Me> => {
    const answer = await this.request<Me>('GET', '/api/v1/me')
    this.csrf = answer.csrf || ''
    return answer
  }

  /** Where a provider's sign-in starts; a full-page navigation, never a fetch. */
  loginUrl(providerId: string, next?: string): string {
    const params = new URLSearchParams({ provider: providerId })
    if (next) params.set('next', next)
    return `/auth/login?${params}`
  }

  passwordLogin = async (username: string, password: string, next?: string): Promise<Me> => {
    const answer = await this.request<Me>('POST', '/auth/password', { body: { username, password, next }, anonymous: true })
    this.csrf = answer.csrf || ''
    return answer
  }

  devLogin = async (email: string, name: string): Promise<void> => {
    // The dev sign-in takes a form post and answers with a redirect; the
    // session cookie is what matters, so the redirect is not followed.
    const body = new URLSearchParams({ email, name })
    const response = await apiTransport.request('/auth/dev-login', {
      method: 'POST', body, credentials: 'same-origin', redirect: 'manual',
    })
    if (response.status >= 400) throw new PortalApiError(response.status, `http_${response.status}`, '')
  }

  logout = async (): Promise<void> => {
    try { await this.request('POST', '/auth/logout') } finally { this.csrf = '' }
  }

  passwordLink = (token: string) => this.request<{ username: string; name?: string; email: string }>('POST', '/auth/password/link', { body: { token }, anonymous: true })

  setPassword = async (token: string, password: string): Promise<Me> => {
    const answer = await this.request<Me>('POST', '/auth/password/set', { body: { token, password }, anonymous: true })
    this.csrf = answer.csrf || ''
    return answer
  }

  setupState = () => this.request<SetupState>('GET', '/api/v1/setup')

  completeSetup = async (body: { code?: string; username: string; name?: string; email?: string; password: string }): Promise<Me> => {
    const answer = await this.request<Me>('POST', '/api/v1/setup', { body, anonymous: true })
    this.csrf = answer.csrf || ''
    return answer
  }

  // -- people --------------------------------------------------------------
  directory = async (q: string, signal?: AbortSignal): Promise<Directory> => {
    const answer = await this.request<Partial<Directory>>('GET', '/api/v1/directory', { query: { q }, signal })
    return { members: answer.members ?? [], groups: answer.groups ?? [] }
  }

  // -- the member's API tokens ----------------------------------------------
  listTokens = async () => (await this.request<{ tokens?: ApiToken[] }>('GET', '/api/v1/tokens')).tokens ?? []
  createToken = (name: string) => this.request<{ token: ApiToken; secret: string }>('POST', '/api/v1/tokens', { body: { name } })
  revokeToken = (id: string) => this.request<void>('DELETE', `/api/v1/tokens/${enc(id)}`)

  // -- administration -------------------------------------------------------
  listMembers = async () => (await this.request<{ members?: Member[] }>('GET', '/api/v1/admin/members')).members ?? []
  updateMember = async (id: string, changes: Partial<Pick<Member, 'role' | 'status'>>) => {
    const answer = await this.request<{ member?: Member } & Member>('PATCH', `/api/v1/admin/members/${enc(id)}`, { body: changes })
    return answer.member ?? answer
  }
  listMemberGroups = async () =>
    (await this.request<{ groups?: MemberGroup[] }>('GET', '/api/v1/admin/groups')).groups ?? []
  createMemberGroup = async (body: { name: string; members?: string[] }) =>
    (await this.request<{ group: MemberGroup }>('POST', '/api/v1/admin/groups', { body })).group
  updateMemberGroup = async (id: string, body: { name?: string; members?: string[] }) =>
    (await this.request<{ group: MemberGroup }>('PATCH', `/api/v1/admin/groups/${enc(id)}`, { body })).group
  deleteMemberGroup = (id: string) => this.request<void>('DELETE', `/api/v1/admin/groups/${enc(id)}`)
  listRunners = async () => (await this.request<{ runners?: Runner[] }>('GET', '/api/v1/admin/runners')).runners ?? []
  createRegistrationToken = (labels: string[]) =>
    this.request<RegistrationToken>('POST', '/api/v1/admin/runners/registration-tokens', { body: labels.length ? { labels } : {} })
  deployTemplates = (pool?: string) =>
    this.request<DeployTemplates>('GET', '/api/v1/admin/deploy-templates', { query: { pool } })
  removeRunner = (id: string) => this.request<void>('DELETE', `/api/v1/admin/runners/${enc(id)}`)
  getRunner = async (id: string) => (await this.request<{ runner: Runner }>('GET', `/api/v1/admin/runners/${enc(id)}`)).runner
  updateRunner = async (id: string, change: RunnerChange) =>
    (await this.request<{ runner: Runner }>('PATCH', `/api/v1/admin/runners/${enc(id)}`, { body: change })).runner
  audit = async (before?: number | null, limit = 50, filter: { actor?: string; action?: string; since?: number } = {}) => {
    const query = { before, limit, actor: filter.actor || undefined, action: filter.action || undefined, since: filter.since || undefined }
    const answer = await this.request<{ entries?: AuditEntry[]; next_before?: number | null; labels?: Record<string, string> }>('GET', '/api/v1/admin/audit', { query })
    return { entries: answer.entries ?? [], nextBefore: answer.next_before ?? null, labels: answer.labels ?? {} }
  }

  // -- compute groups --------------------------------------------------------
  listComputeGroups = async () =>
    (await this.request<{ groups?: ComputeGroup[] }>('GET', '/api/v1/admin/compute-groups')).groups ?? []
  createComputeGroup = async (body: ComputeGroupChange & { name: string }) =>
    (await this.request<{ group: ComputeGroup }>('POST', '/api/v1/admin/compute-groups', { body })).group
  updateComputeGroup = async (id: string, body: ComputeGroupChange) =>
    (await this.request<{ group: ComputeGroup }>('PATCH', `/api/v1/admin/compute-groups/${enc(id)}`, { body })).group
  deleteComputeGroup = (id: string) => this.request<void>('DELETE', `/api/v1/admin/compute-groups/${enc(id)}`)

  // -- runner pools ---------------------------------------------------------
  listPoolsAdmin = async () => (await this.request<{ pools?: Pool[] }>('GET', '/api/v1/admin/pools')).pools ?? []
  createPool = async (name: string, settings: DeepPartial<PoolSettings>) =>
    (await this.request<{ pool: Pool }>('POST', '/api/v1/admin/pools', { body: { name, settings } })).pool
  updatePool = async (id: string, changes: { name?: string; settings?: DeepPartial<PoolSettings> }) =>
    (await this.request<{ pool: Pool }>('PATCH', `/api/v1/admin/pools/${enc(id)}`, { body: changes })).pool
  deletePool = (id: string) => this.request<void>('DELETE', `/api/v1/admin/pools/${enc(id)}`)
  listPoolTokens = async (poolId: string) =>
    (await this.request<{ tokens?: PoolToken[] }>('GET', `/api/v1/admin/pools/${enc(poolId)}/tokens`)).tokens ?? []
  createPoolToken = (poolId: string, body: { kind: PoolTokenKind; name?: string; labels?: string[]; expires_in_days?: number }) =>
    this.request<NewPoolToken>('POST', `/api/v1/admin/pools/${enc(poolId)}/tokens`, { body })
  /** With `runners`, every runner the token enrolled is cut off too. */
  revokePoolToken = (poolId: string, tokenId: string, runners = false) =>
    this.request<{ revoked: boolean; runners_revoked?: number }>('DELETE', `/api/v1/admin/pools/${enc(poolId)}/tokens/${enc(tokenId)}`, { query: { runners: runners ? 'true' : undefined } })
  getPoolCloud = (poolId: string) =>
    this.request<PoolCloudAnswer>('GET', `/api/v1/admin/pools/${enc(poolId)}/cloud`)
  setPoolCloud = (poolId: string, body: PoolCloudChange) =>
    this.request<PoolCloudAnswer>('PUT', `/api/v1/admin/pools/${enc(poolId)}/cloud`, { body })
  deletePoolCloud = (poolId: string) => this.request<void>('DELETE', `/api/v1/admin/pools/${enc(poolId)}/cloud`)
  drainRunner = (runnerId: string, draining: boolean) =>
    this.request<{ draining: boolean }>('POST', `/api/v1/admin/runners/${enc(runnerId)}/drain`, { body: { draining } })
  /** The pools the person may use, with what is free on each. */
  listPools = async () => (await this.request<{ pools?: Pool[] }>('GET', '/api/v1/pools')).pools ?? []
  listLeases = async () => (await this.request<{ leases?: RunnerLease[] }>('GET', '/api/v1/leases')).leases ?? []
  releaseLease = async (id: string, hold = true) =>
    (await this.request<{ lease: RunnerLease }>('POST', `/api/v1/leases/${enc(id)}/release`, { body: { hold } })).lease
  resumeLease = async (id: string) => (await this.request<{ lease: RunnerLease }>('POST', `/api/v1/leases/${enc(id)}/resume`)).lease
  endLease = async (id: string) => (await this.request<{ lease: RunnerLease }>('DELETE', `/api/v1/leases/${enc(id)}`)).lease
  // -- the person's shared folders ---------------------------------------------
  /** The shared folders the person owns or is shared, or null on a server without them. */
  listFolders = async (): Promise<SharedFolder[] | null> => {
    try {
      return (await this.request<{ folders?: SharedFolder[] }>('GET', '/api/v1/folders')).folders ?? []
    } catch (err) {
      if (err instanceof PortalApiError && err.status === 404) return null
      throw err
    }
  }
  metrics = () => this.request<MetricsSnapshot>('GET', '/api/v1/metrics')
  listMetricsTokens = async () => (await this.request<{ tokens?: MetricsToken[] }>('GET', '/api/v1/admin/metrics-tokens')).tokens ?? []
  createMetricsToken = (name: string) => this.request<{ token: MetricsToken; secret: string }>('POST', '/api/v1/admin/metrics-tokens', { body: { name } })
  revokeMetricsToken = (id: string) => this.request<void>('DELETE', `/api/v1/admin/metrics-tokens/${enc(id)}`)

  settingsSections = () => this.request<SettingsList>('GET', '/api/v1/admin/settings')
  getSettings = (id: string) => this.request<SettingsView>('GET', `/api/v1/admin/settings/${enc(id)}`)
  saveSettings = (id: string, settings: SettingsDoc) => this.request<SettingsView>('PUT', `/api/v1/admin/settings/${enc(id)}`, { body: { settings } })
  revertSettings = (id: string) => this.request<SettingsView>('DELETE', `/api/v1/admin/settings/${enc(id)}`)
  /** Read a provider's discovery or metadata without saving it. */
  testProvider = (provider: SettingsDoc) =>
    this.request<{ ok: boolean; type: string; detail: Record<string, unknown> }>('POST', '/api/v1/admin/settings/sign_in/test', { body: { provider } })
  listAccounts = () => this.request<{ accounts: LocalAccount[]; local_login: boolean }>('GET', '/api/v1/admin/settings/users')
  createAccount = (body: { username: string; name?: string; email?: string; role: string }) =>
    this.request<{ account: LocalAccount } & PasswordLink>('POST', '/api/v1/admin/settings/users', { body })
  resetAccount = (memberId: string) => this.request<PasswordLink>('POST', `/api/v1/admin/settings/users/${enc(memberId)}/reset`)
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

/** The one client the portal's screens use. */
export const portalApi = new PrivateCrewsApi()
