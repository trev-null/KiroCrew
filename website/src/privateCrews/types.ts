/**
 * Wire shapes of the Private Shared Crews server's REST API (`/api/v1`), as
 * `docs/system-specs/modules/private-crews.md` § 5 describes them and
 * `/api/v1/openapi.json` publishes them. Only the fields the portal reads are
 * typed; the server may send more.
 */

export type CrewState = 'stopped' | 'provisioning' | 'starting' | 'running' | 'draining' | 'stopping' | 'failed'
export type CrewAccess = 'owner' | 'teammate' | 'admin'
export type MemberRole = 'member' | 'admin'
export type MemberStatus = 'active' | 'disabled'

export interface ProviderInfo { id: string; name: string }

/** `GET /api/v1/info`: public branding and how to sign in. */
export interface ServerInfo {
  api_version: number
  product_name: string
  accent_color: string | null
  logo_url: string | null
  short_name: string | null
  lock_theme: boolean
  hidden_surfaces: string[]
  support_url: string | null
  show_powered_by: boolean
  mascot: boolean
  public_url: string
  providers: ProviderInfo[]
  dev_login: boolean
  local_login: boolean
  setup_required: boolean
  hosted_ui: boolean
}

export interface Member {
  id: string
  email: string
  name: string
  role: MemberRole
  status: MemberStatus
  provider: string
  groups: string[]
  created_at?: number
  last_seen_at?: number | null
}

export interface Me { member: Member; csrf: string }

export interface Person { id: string; name: string; email: string }

export interface Crew {
  id: string
  endpoint_id: string
  name: string
  owner_id: string
  owner: Person | null
  profile_id: string
  run_as: string
  run_as_label: string
  /** Its profile is on removed hosting or gone: it starts again only once moved to a runner profile. */
  profile_retired?: boolean
  desired: string
  state: CrewState
  state_detail: string
  connected: boolean
  /** Wanted running and being restarted: draining, then stopped and started again. */
  restarting?: boolean
  url: string
  access: CrewAccess
  can_open?: boolean
  /** A share names the viewer or their group; for an admin apart from `access`. */
  shared_with_you?: boolean
  share_count?: number
  look: { pose: string; bg: string }
  /** The shared folder its people work in together, when it has one. */
  folder?: string | null
  created_at: number
  updated_at: number
  last_activity_at: number | null
}

/** A grant of a Crew; `member` names the person a member grant points at. An `email` grant waits for that address's first sign-in. */
export interface Share { id: string; grantee_type: 'member' | 'email' | 'group'; grantee: string; label: string; created_at: number; member?: Person }

export interface Directory { members: Person[]; groups: string[] }

export interface Profile { id: string; name: string; backend: string; default?: boolean }

/** One choice of who a Crew runs as. `harnesses` are the agent harnesses (config ids,
 *  `kiro` for Kiro CLI) a service account's keys sign in; empty for `owner`. */
export interface RunAsChoice { value: string; mode: 'person' | 'owner' | 'service'; name: string; description: string; harnesses: string[] }
export interface KiroKey { set: boolean; hint: string | null; updated_at: number | null }
/** A variable a service account may carry to sign agent harnesses in, and which. */
export interface HarnessCredential { env: string; harnesses: string[] }
/** `GET /api/v1/run-as`: what the caller may run a Crew on, and the default for a new one. */
export interface RunAsChoices { default: string; choices: RunAsChoice[]; kiro_key: KiroKey; harness_credentials: HarnessCredential[] }

/** One kind of the owner's own credential a teammate's agent could reach once the Crew is shared. */
export interface CrewCredential { id: string; harness?: string }
/** `GET /api/v1/crews/{id}/credentials`: labels, never values. */
export interface CrewCredentials { credentials: CrewCredential[]; reported_at: number | null }

export interface ApiToken { id: string; name: string; created_at: number; expires_at: number | null; last_used_at: number | null }

export interface Runner {
  id: string
  name: string
  labels: string[]
  capacity: number
  status: string
  info: Record<string, unknown>
  created_at: number
  last_seen_at: number | null
  load: number
  online: boolean
  /** The pool it enrolled into; absent for a runner registered outside a pool. */
  pool_name?: string | null
  pool_id?: string | null
  facts?: RunnerFacts
  draining?: boolean
  ephemeral?: boolean
  /** What an admin set on it: the isolations it is offered for. */
  settings?: { isolations?: RunnerIsolation[] }
  isolations?: RunnerIsolations
  /** The slots its CPU and memory suggest for what it is offered for. */
  recommended_capacity?: number | null
  /** One runner's page: the leases it holds. */
  leases?: (RunnerLease & { owner_label?: string | null })[]
}

/** How a lease's commands run on a runner (`pools.runner_settings`). */
export type RunnerIsolation = 'container' | 'container_nested' | 'process'

export interface RunnerIsolations {
  /** What its agent can run; null when it never said. */
  supported: RunnerIsolation[] | null
  /** What placement may use it for. */
  offered: RunnerIsolation[]
  /** Whether an admin chose `offered` (else it is the agent's primary). */
  chosen: boolean
  /** How it gives a nested lease its own engine. */
  nested: 'sysbox' | 'podman' | 'privileged' | null
}

/** A change to one runner; `isolations: null` goes back to its primary. */
export interface RunnerChange { name?: string; capacity?: number; isolations?: RunnerIsolation[] | null }

/** One way to add runners: its files and the command that deploys them (`GET /admin/deploy-templates`). */
export type DeployTokenKind = 'registration' | 'enrollment' | 'scale'
export interface DeployTarget {
  id: string
  kind: 'static' | 'pool'
  platform: 'docker' | 'cli' | 'ec2' | 'ecs' | 'kubernetes'
  tool: 'docker' | 'compose' | 'kirocrew' | 'cloudformation' | 'terraform' | 'helm'
  command: string
  tokens: DeployTokenKind[]
  files: { path: string; content: string }[]
}
export interface DeployTemplates { targets: DeployTarget[]; placeholders: Record<DeployTokenKind, string> }

export interface RegistrationToken { token: string; command: string; docker_command?: string; expires_at: number }

export interface AuditEntry {
  id: number
  at: number
  actor: string | null
  actor_label?: string
  action: string
  target: string | null
  detail: Record<string, unknown> | null
}

export interface SettingsSectionInfo {
  id: string
  kind: 'config' | 'records'
  component: string
  secret_paths: string[]
  source?: 'saved' | 'file' | 'default'
  file_sets?: boolean
  updated_at?: number | null
}

export interface SettingsList { sections: SettingsSectionInfo[]; bootstrap: Record<string, unknown> }

export interface StoredSecret { name: string; hint: string | null; updated_at: number }

/** A settings section's document: a plain JSON object the editors change in place. */
export type SettingsDoc = Record<string, unknown>

export interface SettingsView {
  section: SettingsSectionInfo
  settings: SettingsDoc
  source: 'saved' | 'file' | 'default'
  file_sets: boolean
  updated_at: number | null
  updated_by: string | null
  secrets: Record<string, StoredSecret>
  urls?: { oidc_redirect_uri?: string; saml_acs_url?: string; saml_metadata_url?: string }
  /** What an unset number reads as, by the setting's name. */
  defaults?: Record<string, number>
}

export interface LocalAccount {
  member_id: string
  username: string
  email: string
  has_password: boolean
  created_at: number
  password_set_at: number | null
  member: Member | null
}

export interface PasswordLink { link: string; expires_at: number }

export interface SetupState { required: boolean; code_required: boolean; password_min_length: number }

/** What a runner says it is: `arch`, `os`, `os_version`, `cpu`, `memory_gb`, `gpu`. */
export type RunnerFacts = Record<string, unknown>

/** Online runners of one kind in a pool (`arm64 · macOS 15`), with their free slots. */
export interface PoolTarget { label: string; facts: RunnerFacts; runners: number; free: number }

/** A runner as a pool's administrator sees it. */
export interface PoolRunner extends Runner {
  pool_id: string | null
  facts: RunnerFacts
  draining: boolean
  ephemeral: boolean
  rotated_at: number | null
}

export interface PoolSettings {
  isolation: string
  strategy: string
  spill_at: number
  requires: Record<string, unknown>
  hold: { minutes: number; max_minutes: number; per_person: number }
  idle_minutes: number
  per_person: number
  autoscale: { min: number; max: number; spare: number; slots_per_runner: number }
  snapshots: { enabled: boolean; retention_days: number }
  aux: { enabled: boolean; per_person: number }
  everyone: boolean
}

export interface PoolDemand {
  active: number
  held: number
  waiting: number
  online_runners: number
  desired_slots: number
  desired_runners: number
  protected_runners: string[]
  protected_names?: string[]
}

/** A runner pool: what a member sees, and (administrators) its settings, runners and demand. */
export interface Pool {
  id: string
  name: string
  /** The pool every hand-registered runner serves. */
  static?: boolean
  runners_online: number
  capacity: number
  in_use: number
  free: number
  waiting: number
  held: number
  typical_wait_seconds: number | null
  targets: PoolTarget[]
  hold: { minutes: number; max_minutes: number; per_person: number }
  requires: Record<string, unknown>
  aux: { enabled: boolean; per_person: number }
  settings?: PoolSettings
  members?: { type: string; id: string; label: string }[]
  runners?: PoolRunner[]
  demand?: PoolDemand | null
  created_at?: number
}

export type PoolTokenKind = 'enroll' | 'scale'

export interface PoolToken {
  id: string
  pool_id: string
  kind: PoolTokenKind
  name: string
  labels: string[]
  created_at: number
  expires_at: number
  revoked_at: number | null
  last_used_at: number | null
  uses: number
  live: boolean
}

/** A new pool token: its secret is shown once, with the command or scale address that uses it. */
export interface NewPoolToken {
  token: PoolToken
  secret: string
  command?: string
  docker_command?: string
  scale_url?: string
  scaler_command?: string
  scaler_commands?: { ecs: string; ec2: string }
}

export type LeaseState = 'waiting' | 'starting' | 'active' | 'held' | 'saving' | 'parked' | 'ended' | 'failed'

/** A runner a person (or one of their threads) asked for. */
export interface RunnerLease {
  id: string
  kind: 'crew' | 'workspace' | 'aux'
  owner_id?: string
  label?: string
  pool_id: string | null
  pool_name: string | null
  pools?: string[]
  requires?: Record<string, unknown>
  runner_id: string | null
  runner_name: string | null
  runner_facts: RunnerFacts | null
  state: LeaseState
  detail: string
  hold_minutes: number
  hold_until: number | null
  requested_at: number
  started_at: number | null
  ended_at: number | null
  end_reason: string | null
  has_snapshot?: boolean
  parked_until: number | null
}

/** One pool in the metrics snapshot (`GET /api/v1/metrics`). */
export interface PoolMetrics {
  id: string
  name: string
  leases: Record<string, number>
  waiting: number
  oldest_wait_seconds: number
  runners: { online: number; busy: number; draining: number; offline: number }
  capacity_slots: number
  used_slots: number
  desired_runners: number
  wait_p50_seconds: number | null
  wait_p95_seconds: number | null
  waits_last_hour: number
}

export interface MetricsCounter { name: string; pool_id: string; label: string; value: number }

export interface MetricsSnapshot {
  pools: PoolMetrics[]
  snapshot_stored_bytes: number
  counters: MetricsCounter[]
  at: number
}

export interface MetricsToken {
  id: string
  name: string
  created_by: string
  created_at: number
  revoked_at: number | null
  last_used_at: number | null
}
