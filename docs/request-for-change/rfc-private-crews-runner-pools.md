---
title: Private Shared Crews runs on registered runner pools, not provisioned instances
status: draft
author: kyonz
created: 2026-12-19
last-audited: 2026-12-19
audited-at: 93fdf07d03
doc-pr: null
implementation-prs: []
tracking-issues: []
supersedes: [rfc-runner-pools]
superseded-by: []
---

# RFC: Private Shared Crews runs on registered runner pools

**Hosting withdrawn.** The server no longer hosts Crews
([rfc-private-shared-crews](rfc-private-shared-crews.md), "Hosting
withdrawn"), so it places no hosted Crew and no shared folder on a pool: a lease
is a gateway chat's `workspace` or a borrowed `aux` runner, and shared folders
live in the desktop client. The parts below about a hosted Crew or a `crew`
lease are history. The server as built is
[private-crews](../system-specs/modules/private-crews.md) section 4.

- Status: `draft`. Acceptance requested from a maintainer. The direction (the
  server stops creating compute, runners register with it, runner pools move
  behind it, and shared folders give several people one workspace) was chosen by
  the fork's owner, kyonz, on 2026-12-19; that is not an upstream maintainer's
  sign-off. A reference implementation is on the fork (`trev-null/KiroCrew`).
- Depends on [rfc-private-shared-crews.md](rfc-private-shared-crews.md), which
  proposes the server itself; this document is its Phase 8.
- Supersedes [rfc-runner-pools.md](rfc-runner-pools.md) before acceptance: a
  pool's catalog, members and leases live on the server rather than in one
  gateway, so several gateways share one pool and its members are the
  organization's people, not raw ids.

## 1. Summary

A Private Shared Crews server today starts each Crew three ways: on a runner an
organization registered, as a Kubernetes Pod it creates, or as an E2B sandbox it
creates. The last two make the server an instance provisioner holding cloud
credentials. This change removes them. Compute comes only from **runners** that
register with the server, usually as **runner pools**: one Deployment (EKS) or
service (ECS) of runner agents that join a pool with a shared enrollment token
and scale on demand the server publishes.

The server places work on pools:

- a **hosted Crew** (remote Kiro on the server, unchanged for its people;
  superseded: hosting withdrawn);
- a **workspace** for a chat on a person's own gateway (the gateway's runner
  pools now point at the server);
- a **shared folder**: one workspace several people work in together, with
  Shared Crew's one-person-types-at-a-time model (superseded: shared folders
  live in the desktop client).

Every placement is a **lease** on one runner. A lease that goes quiet is
**held** on its runner for a configurable time, so a thread that continues finds
its disk. When the hold ends, or the runner is lost, the workspace is saved as a
**snapshot** and restored on whichever runner the lease lands on next.

## 2. Goals

1. The server creates no compute and holds no cloud credential for compute.
2. One agent (`kirocrew private-crews runner`) registers machines, pods and
   tasks, alone or in pools that scale out and in on the server's demand.
3. A thread that continues lands on the runner that holds its disk, within a
   hold the pool configures; past it, it resumes elsewhere from a snapshot.
4. A scaler never removes a runner that holds a lease.
5. Pool tokens and runner tokens rotate and revoke; a runner's work never
   reaches another person's disk or secrets.
6. A gateway's chats use the server's pools, signed in with the person's own
   server login, behind a developer flag.
7. Shared folders: several people, one workspace, Shared Crew's model.

## 3. Not goals

- Running the gateway's engine on a runner: a gateway chat's runner holds only
  its workspace and tool server, as every Session Environment does.
- A second scheduler process or a queue outside the server's database.
- Several server replicas (draft PR 3's multi-replica part waits for its own
  change).
- Moving a running lease between runners.

## 4. Model

### 4.1 Pools

A pool (`p-` + 16 base32) is an admin's record: name, description, isolation,
image, resources, members, limits, hold and snapshot policy, and autoscale
bounds. Members use the share shape (a person, a group, or everyone signed in),
picked by name from the directory. Only members place work on a pool; admins
always may.

| Setting | Meaning | Default |
|---|---|---|
| `isolation` | `ephemeral` (one lease per runner process, the runner exits after it: pods and tasks), `container` (Docker or Podman, many leases per machine) | `container` |
| `strategy` | How a runner is picked: `least_loaded`, `first_free`, `round_robin`, `weighted` (a `weight=N` label) | `least_loaded` |
| `spill_at` | Percent of the pool's slots in use above which a placement tries the next pool it was given | 100 |
| `requires` | What every lease here needs (`arch`, `os`, `cpu`, `memory_gb`, `gpu`, `labels`) | none |
| `everyone` | Every active member may use it; otherwise only its members | off |
| `hold.minutes` | How long a quiet lease keeps its runner | 60 |
| `hold.max_minutes` | The longest a person may ask a hold for | 480 |
| `hold.per_person` | Held leases one person may keep in the pool at once (0 = no cap) | 3 |
| `idle_minutes` | How long an active lease may go untouched before it is held | 30 |
| `per_person` | Active plus held leases one person may have (0 = no cap) | 0 |
| `snapshots.enabled` / `retention_days` | Save a workspace when its hold ends or its runner goes; how long an ended lease's snapshot is kept | off / 14 |
| `aux.enabled` / `per_person` | Whether a thread's agent may borrow a runner here for a step; how many at once | on / 2 |
| `autoscale.min` / `max` | Runner count bounds the demand reports (`max` 0: not autoscaled) | 0 / 0 |
| `autoscale.spare` | Idle slots kept warm beyond demand | 0 |
| `autoscale.slots_per_runner` | Leases one runner holds, for turning demand into runners | 1 |

A sandbox profile places its Crews in a pool with `runner.pool` (a pool id); a
profile with none places on the runners in no pool, as before.

### 4.2 Runners and enrollment

A runner registers once, with either a one-time registration token (unchanged)
or a pool's **enrollment token** (`pcs_pool_...`): reusable, named, expiring
(default 90 days, at most 365), listed and revocable, at most 16 live per pool.
Revoking one stops new registrations with it; the admin may also revoke every
runner it enrolled. A runner enrolled through a pool joins that pool with the
pool's labels; it cannot name labels the token does not grant.

A runner token rotates: the agent calls `POST /runner/v1/rotate` every 24 hours
(and on demand), the server answers a new token and keeps the old one valid for
one poll window (60 s) so a request in flight still lands. An admin's Revoke on a
runner ends its token at once and fails its in-flight work as `lost`.

An `ephemeral` runner keeps its token in memory only, never on disk, so the
lease it runs cannot read it from a file. It runs one lease and exits when that
lease is released (snapshot saved or hold ended), and its platform starts a
fresh one that enrolls again. A token a lease's process did read reaches only
that lease's own work, on a runner that ends with it.

A `container` runner runs each lease in its own container on its own network,
with the lease's secrets through an owner-only env file (unchanged), and never
mounts another lease's volume.

### 4.3 Leases

| Field | Meaning |
|---|---|
| `id` | `l-` + 16 base32 |
| `pool_id`, `runner_id` | Where it is; `runner_id` empty while it waits |
| `kind` | `crew` (a hosted Crew, shared folders included; superseded: the API takes only the other two), `workspace` (a gateway chat) or `aux` (a runner a thread borrows for a step, ended with its parent) |
| `member_id` | Whose lease it is (the Crew's owner for a Crew) |
| `state` | `waiting`, `starting`, `active`, `held`, `saving`, `parked` (only a snapshot), `ended`, `failed` |
| `hold_until` | While `held`, when the hold ends |
| `snapshot_id` | The newest snapshot, restored at the next start |

Placement: an `active` or `held` lease's runner is sticky while that runner is
online. A new or parked lease takes the least-loaded online runner of its pool
with room (an `ephemeral` runner has room only with no lease), honouring the
pool's per-person limit; with none, it waits (`waiting`) and counts toward
demand.

A lease goes quiet when its Crew stops (idle stop or a person's Stop) or when
its gateway chat is archived or its workspace link is idle for the pool's
`idle_minutes` (default 30). Quiet, it is `held` until `hold_until`; a person
may extend a hold up to `hold.max_minutes` from Settings or the chat, and the
pool's `hold.per_person` caps how many they keep. When the hold ends the
server asks the runner to **save** (snapshot) and then release; an ephemeral
runner exits after that. A lease that wakes before then just becomes `active`
again on the same runner.

A runner that stops polling for `ONLINE_SECONDS` loses its leases' stickiness:
its held leases are `parked` from their last snapshot (or start empty if none,
which the lease's detail says), and its active ones are marked
`failed: runner_lost` and restart from the last snapshot on their next start.

### 4.4 Snapshots

A snapshot is a gzip tar of the lease's workspace folder, encrypted on the
runner with a per-snapshot key (AES-256-GCM in 1 MiB frames, each frame's
nonce its index and its associated data the snapshot id, the index and a "last"
flag, so frames cannot be reordered, moved or cut off) that the server mints,
seals with its secret box and hands to the runner only in the claimed
`lease_save` work item's secrets. The runner uploads the ciphertext through
`PUT /runner/v1/snapshots/{id}` (only the runner the lease is saving on, while the
snapshot is pending, at most 20 GiB); the server hashes it as it stores it under
`<server home>/snapshots/`, owner-only, and never holds the plain text. Restore
is the reverse: `GET` by the runner a resumed lease is starting on, with the key
in that `lease_start`'s secrets, extracted with the tar `data` filter.

In a pool with `snapshots.enabled`, an expired hold saves instead of ending: the
lease is `saving`, then `parked` on no runner until `snapshots.retention_days`
pass (`snapshot_expired`). Resume puts a parked lease back in line, and the
runner it lands on restores it. A restored lease whose runner is lost parks from
that snapshot again instead of failing. A snapshot never holds the runner token.
Storing snapshots in S3 through presigned URLs is a later step.

### 4.5 Autoscaling

`GET /runner/v1/pools/{id}/scale` answers, for that pool's scaler token
(`pcs_scale_`, read-only, made in the portal with the URL beside it):

```json
{"pool": "p-...", "active": 3, "held": 2, "waiting": 1, "online_runners": 6,
 "desired_slots": 7, "desired_runners": 7, "protected_runners": ["r-..."]}
```

`desired_runners = clamp(ceil((active + held + waiting + spare) / slots_per_runner),
min, max)`; a pool whose `autoscale.max` is 0 is not autoscaled and asks for the
runners it has. `protected_runners` lists the runners holding a lease or a hold.
It lives beside the other runner routes so a scaler inside the cluster needs no
portal session. KEDA's `metrics-api` scaler reads `desired_runners` on EKS
(`deploy/private-crews/runner-pools/eks/`). On ECS,
`kirocrew private-crews scaler --ecs` sets the service's desired count
(`deploy/private-crews/runner-pools/ecs/`).

Neither platform knows which task holds a lease, so the runner protects itself:
with `--protect ecs` it sets ECS task scale-in protection through the task's
agent endpoint while it holds a lease, and with `--protect kubernetes` it sets
its own `controller.kubernetes.io/pod-deletion-cost`. Since `desired` never
falls below `active + held`, scale-in removes only idle runners. A runner that
is stopped anyway (a node drained, SIGTERM) tells the server it is draining
(nothing new is placed on it), saves every lease it holds within its grace
period, and exits; those leases park and restore elsewhere.

### 4.6 A gateway's chats on a pool (the client side)

The gateway already signs a person in to a server (`kiro_crew.private_servers`:
PKCE connect, a member token in the gateway vault). Session Environments gains a
provider, **Private Crews runner pools**, listing the pools and runner profiles
that person may use on each connected server. A chat placed there gets a
`workspace` lease. The lease's own exec secret (`pcs_lx_`, scoped to that lease,
ended with it) goes to the gateway once and is kept in the gateway vault; the
member token never leaves the gateway. The guest worker and its tool server run
on the runner; the gateway's link dials it through
`kirocrew private-crews lease-exec`, a stdio bridge to the server's
`/api/v1/leases/{id}/exec` WebSocket, which the server splices to the runner's
own `/runner/v1/exec/{channel}` WebSocket. Every byte crosses the server; no
inbound port opens on a runner or a gateway.

One-shot commands come first and need no stream: `POST /api/v1/leases/{id}/exec`
runs a command to completion through the runner's own work queue (the runner
reports the exit code and the output tail; the caller waits up to 55 s, then
polls). It is what `runner_run` (4.9) uses. Each command runs in a fresh
container of the runner's `--lease-image`, or as the runner's user only on an
`--ephemeral` runner or one whose operator passed `--unisolated-leases`, since a
command running as that user can read the runner's token file. The interactive
splice above is what a whole chat on a lease needs, and follows it.

Runner profiles (PR 4's ordered rules: pool, strategy, spill threshold, when
full) move to the server: an admin defines them, the planner and its strategies
(`least_loaded`, `first_free`, `round_robin`, `weighted`) run there under the
store's lock, and the picker shows each with live load ("Shared runners · 3 of 8
in use"). The gateway side stays behind the `runner_pools` Feature Preview.

**As built.** The person asked for a chat on a pool to keep running while their
computer is offline, so the agent itself runs on the runner rather than only
the tool server. The picker lists each connected server's pools; a chat placed
on one takes a `workspace` lease whose runner hosts the chat's harness over ACP
(the session channel, `/api/v1/leases/{id}/session` ↔
`/runner/v1/leases/{id}/host`), signed in with the harness sign-in the person
keeps on that server (`/api/v1/me/harness-profile`, set from their computer).
The gateway's harness process is a loopback pipe to that channel. No Kiro key
is needed: any harness the runner image carries works with the sign-in its
person set. Detail: `private-crews.md`, "A chat on a runner pool", and
`providers.md`, "Placement and the tool fence".

### 4.7 Shared folders

*Superseded: hosting withdrawn. Shared folders live in the desktop client; the
server keeps only the session channel's `admit` seam
(`pools.session_channel.SessionChannel.admit`, the lease's owner by default).*

A shared folder is a hosted Crew whose workspace is the folder: created on a
pool, shared with people or groups like any Crew, and listed by its folder name.
Everyone it is shared with opens it as a teammate, so presence, who is typing,
the typing lease (one person types at a time, the others' composers read-only,
with Take over), first-submit-wins and attribution are Shared Crew's own,
unchanged. Its owner, or an admin, grants access. Its lease is held and
snapshotted like any Crew's, so a folder survives its runner.

Built: `POST /api/v1/crews` takes `folder`, the launch points the Crew's
`KIROCREW_WORKSPACE` at `<data home>/folders/<name>`, and the views carry it.
Not built yet: a Crew does not take a `crew` lease, so its folder lives on its
runner's volume and does not move with a snapshot.

### 4.8 Metrics and alerting

The server exports Prometheus text at `GET /metrics`, gated by a `pcs_metrics_`
bearer token an admin mints in Settings > Monitoring (revocable, audited, no
other scope), or by an operator-set allowlist of scraper addresses. Labels are
pool id and pool name only, never a person, a Crew name or a folder path, so
series stay bounded and the scrape leaks no member data.

| Metric | Type | What it tells an operator |
|---|---|---|
| `pcs_lease_wait_seconds` | histogram | time a lease (a thread, a Crew, a folder) waited for a runner, from request to `active` |
| `pcs_leases_waiting` | gauge | leases waiting now, by pool |
| `pcs_lease_oldest_wait_seconds` | gauge | age of the longest-waiting lease, by pool |
| `pcs_leases` | gauge | leases by pool and state (`starting`, `active`, `held`, `saving`, `parked`) |
| `pcs_lease_start_seconds` | histogram | runner claim to workspace ready, including a snapshot restore |
| `pcs_lease_failures_total` | counter | failed leases by pool and reason (`runner_lost`, `start_failed`, `restore_failed`, `no_capacity`) |
| `pcs_runners` | gauge | runners by pool and state (`online`, `busy`, `draining`, `offline`) |
| `pcs_runner_capacity_slots` / `pcs_runner_used_slots` | gauge | pool capacity and use |
| `pcs_runners_lost_total` | counter | runners that went offline holding leases |
| `pcs_pool_desired_runners` | gauge | what the scale endpoint asks for, beside `pcs_runners` |
| `pcs_holds_expired_total` | counter | holds that ran out, by pool |
| `pcs_snapshot_seconds` / `pcs_snapshot_bytes` | histogram | save and restore duration and size |
| `pcs_snapshot_failures_total` | counter | by pool and direction |
| `pcs_runner_token_rotations_total` / `pcs_runner_auth_failures_total` | counter | token churn and refused runner calls |
| `pcs_relay_viewers` / `pcs_relay_hosts` | gauge | live relay legs |

The same numbers back an admin Monitoring view in the portal (waiting now,
wait p50 and p95 over the last hour, per pool), and a JSON form at
`GET /api/v1/metrics` for scripts. `deploy/private-crews/monitoring/` ships an
alerting pack: Prometheus rules (a lease waiting longer than 2 minutes, p95
wait above 60 s for 15 minutes, a pool at max with leases waiting, desired
above online for 10 minutes, runners lost, snapshot failures, auth-failure
spikes), a Grafana dashboard JSON, and a CloudWatch variant for ECS through the
CloudWatch agent's Prometheus scrape.

Built: `/metrics` with `pcs_metrics_` tokens, `/api/v1/metrics`, the lease,
wait, runner, slot, desired, failure, hold, lost-runner, rotation and
auth-failure series, `pcs_snapshot_stored_bytes`, and the alerting pack. Not
built yet: the scraper address allowlist, `pcs_lease_start_seconds`, the
snapshot duration and size histograms, and the relay gauges.

### 4.9 Placement: architecture, hardware and "run it locally"

Some work only runs on a given machine: an arm64 or x86_64 build, macOS for an
Xcode project, a GPU, a licensed tool, a device plugged into someone's laptop.
Options weighed:

| Option | What it gives | Cost |
|---|---|---|
| A. Admin labels only (today) | `gpu`, `macos` on a token, matched by a profile | Labels drift from the real machine; nobody can ask for arm64 without an admin inventing a label first |
| B. Runner facts plus requirements | The runner reports `os`, `arch`, CPU, memory, GPUs and accelerator models, container engine and emulation it can do; a pool, a profile or a single lease names `requires` over facts and labels | Fragments capacity: each distinct requirement is its own queue, so waits and autoscaling are per requirement class |
| C. Personal runner ("this computer") | A person's own machine enrolls as a runner in a personal pool whose only member is them | Available only while their machine is awake and online; a shared folder on it puts their machine in teammates' hands |
| D. Local, no server | The gateway's existing Local and Connected computers environments | Already there; no pool, hold, snapshot or metrics |
| E. Per-step offload | A thread on the pool sends one command to another machine | The step's files have to move both ways; two workspaces drift; hard to make safe |
| F. Emulation | qemu or Rosetta on a mismatched runner | Correct but slow; fine for a build, wrong for a benchmark |

Chosen: **B, with C and D as the "local" answers, and E in the bounded form
below (a thread asks for another machine itself); F not built.**

- Runner facts are reported at registration and every poll, never trusted for
  placement on their own: a fact narrows where a lease may go, but a pool's
  membership and the token's labels still decide which runners may receive a
  person's secrets, so a runner claiming `arch=arm64` reaches nothing its token
  did not already grant.
- `requires` is a small expression (`arch: arm64`, `os: [linux, macos]`,
  `gpu.count: ">=1"`, `labels: [xcode]`), set on a pool (all its leases), a runner
  profile, or one lease. The tightest wins, and a lease cannot loosen its pool's.
- A requirement no runner in the pool could ever meet, counting autoscaling's
  declared capacity, is refused at once as `unsatisfiable`, naming the missing
  fact, rather than waiting forever. Waits and the scale demand are reported per
  requirement class (`pcs_lease_wait_seconds{pool,class}`), so EKS node groups or
  ECS capacity providers can scale arm64 and x86_64 apart.
- A snapshot records the arch and OS it was taken on. It restores anywhere for
  the workspace files, but a restore onto a different arch warns that built
  outputs (`node_modules`, `.venv`, `target/`) may need rebuilding; a hold keeps
  a thread on its own runner so this rarely comes up.
- The thread's own agent can also ask for a machine mid-task (below).
- "Run it locally" has two meanings, and both are kept:
  - **This computer, with pool features** (C): `kirocrew private-crews runner
    --personal` enrolls the person's own machine with a personal enrollment
    token, into a pool only they are a member of. It gets holds, metrics and
    the same picker row, and is chosen by naming it or by a requirement only it
    meets. Sharing a folder that lives on a personal runner is refused unless its
    owner turns on "let people I share with run on my computer".
  - **This computer, no server** (D): the gateway's own Local environment, as
    today. Nothing reaches the server.
- The gateway picker shows each choice's facts ("arm64 · macOS · 2 free") and,
  when a thread's requirement rules out the pool, says which fact is missing.

#### A thread asks for a machine itself

A thread's agent can see what is available and borrow a matching runner for a
step, such as testing a macOS build from a Linux thread. Two MCP tools on the
gateway, stateless like every tool (`docs/architecture/mcp.md`), served by the
Private Crews runner pools provider:

- `runner_targets` lists what the person may use: per pool and requirement
  class, the facts (`arm64 · macOS 15 · Xcode 16`), free now, waiting now and
  the typical wait (p50 over the last hour), and personal runners. Only what the
  person's membership reaches is listed; nothing about other people's leases.
- `runner_run` takes `requires` (or a pool from the list), a command, a
  timeout, the paths to send (default: the tracked files of the thread's
  workspace) and the paths to bring back. It opens an **auxiliary lease** (tied
  to the thread's own lease when the thread runs on one, so it ends with it),
  sends the named files as one archive (`POST /api/v1/leases/{id}/uploads`),
  runs the command with `upload_id` and `collect`, copies the collected archive
  back into the thread's folder, and returns the exit code and the output's
  tail. The auxiliary lease is held for the pool's `hold.minutes`, and its
  `label` names the chat and the requirement, so the next call takes it back
  with its warm workspace and caches; it ends when its hold runs out. Built: a
  copy of the whole send each call; a delta against what the lease already
  holds is a later step (`send: []` already sends nothing and reuses the
  folder).

What keeps it safe and predictable:

- One direction of truth: the thread's workspace is the source, the auxiliary
  copy is disposable, and only the paths named under "bring back" return, so
  the two never silently diverge.
- The call passes the thread's own PreToolUse gate and governance like any
  shell command, and the auxiliary runner receives no crew key, no member token
  and no secret env: it holds the copied files and the command, nothing else.
  A pool can turn auxiliary leases off (`aux.enabled`) or limit them
  (`aux.per_person`, default 2).
- It counts against the person's limits and appears in metrics as
  `kind="aux"`, so a Mac pool's waits are visible and alertable on their own.
- When nothing can ever satisfy the request the tool says which fact is missing
  and lists the nearest targets, so the agent can tell the person instead of
  waiting.
- The picker and the thread show "Borrowing mac-mini-3 (arm64 · macOS)" while an
  auxiliary lease is live, with Release.

## 5. Removal and migration

*Superseded by the hosting's withdrawal: `sandboxes` (profiles included) is
now a retired config key, ignored with a warning, and no route moves a Crew.*

`kubernetes` and `e2b` sandbox profiles are removed: the backends, the
Kubernetes client, their settings, portal forms, manifests and tests. A server
whose config still names one starts, reports the profile as `retired` in
Settings > Sandboxes with what to do, and refuses to start a Crew on it with
`backend_removed`; such a Crew keeps its record, shares and audit history, and
its owner or an admin moves it to a runner profile (`PATCH /api/v1/crews/{id}`
`{profile_id}`), which starts it fresh. Data on a Kubernetes claim or an E2B
sandbox is not copied: the operator copies the Crew's data home into the new
Crew's workspace if they need it (`docs/guides/private-crews-runner-pools.md`).

## 6. Security

- The server holds no compute credential; S3 snapshot storage uses the server's
  own role, and runners get only presigned URLs for one object.
- Placement checks pool membership under the store lock; a token's labels, never
  the runner's claim, decide which pools it serves.
- An ephemeral runner holds one lease and its token only in memory; a container
  runner isolates leases by container, network and volume.
- Snapshot keys are wrapped by the server; storage sees ciphertext only.
- A lease exec secret reaches one lease's runner; it ends with the lease and is
  audited on every attach.
- Every pool, token, lease, hold, save and restore change is an audit row.

## 7. Phases

1. Remove Kubernetes and E2B; retired profiles; migration path.
2. Pools, enrollment and scaler tokens, rotation, leases with holds, demand,
   runner facts and `requires` placement, personal runners.
3. Snapshots (server storage, then S3), runner self-protection and drain.
4. Gateway provider, server-side runner profiles and the picker.
5. Shared folders.
6. Metrics export, the Monitoring view and the alerting pack.
7. Portal and dashboard UI, deploy examples, docs.
