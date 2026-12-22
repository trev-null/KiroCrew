---
title: Private Shared Crews lends its compute through runner pools, compute groups and leases
status: draft
author: kyonz
created: 2026-12-19
last-audited: 2026-12-21
audited-at: 26050b3a1f
doc-pr: null
implementation-prs: []
tracking-issues: []
supersedes: [rfc-runner-pools]
superseded-by: []
---

# RFC: Private Shared Crews runner pools

- Status: `draft`. Acceptance requested from a maintainer. The direction was
  chosen by the fork's owner, kyonz, on 2026-12-19 and revised through
  2026-12-21; that is not an upstream maintainer's sign-off. A reference
  implementation is on the fork (`trev-null/KiroCrew`), read for this revision at
  `26050b3a1f` and described by its spec,
  [kirocrew-server](../system-specs/modules/kirocrew-server.md) section 4.
- Depends on [rfc-private-shared-crews.md](rfc-private-shared-crews.md), which
  proposes the server itself; this document is its Phases 3 and 5.
- Supersedes [rfc-runner-pools.md](rfc-runner-pools.md) before acceptance: a
  pool's catalog, members and leases live on the server rather than in one
  gateway, so several people's gateways share one pool.

**Revision of 2026-12-21.** The first draft placed hosted Crews and
Crew-backed shared folders on pools and held that the server creates no
compute. Since then (fork PRs #16 to #44): the server hosts no Crew, so a
lease is a gateway chat's `workspace` or a thread's borrowed `aux` runner;
admins share **compute groups** rather than pools; a chat keeps its lease
across messages and a finished thread hands its borrows back; groups cap idle
release and people may ask for less; a lease that ends for good is **purged**
and its autoscaled runner **retired**; a person's own **desktop** can run their
own work; and a pool can start its runners as **E2B cloud sandboxes**, which
reverses "the server holds no compute credential" for that one opt-in setting
(section 4.9).

## 1. Summary

Compute comes from **runners**: machines, containers or sandboxes running
`kirocrew private-crews runner` that register with the server. Runners serve
**runner pools**: an admin's group with its own hold, idle, snapshot, cleanup and
autoscaling settings, fed by a static deployment, an autoscaled service (ECS,
EC2 Auto Scaling, Kubernetes) on the server's published demand, or cloud
sandboxes the server starts. People are not given pools: an admin shares
**compute groups**, named sets of pools, offered whole (*Any OS*) and split by
OS and architecture.

Every placement is a **lease** on one runner:

- a **workspace** for a chat on a person's own gateway, whose harness the runner
  hosts so the chat keeps going while the person's computer is offline;
- an **aux** runner a thread borrows for a step;
- a **shared folder**'s workspace, which several people's chats continue.

A lease that goes quiet is released into a **hold** on its runner, so a chat that
continues finds its folder; past the hold it ends, or with snapshots on it is
saved and restored on whichever runner it lands on next. A lease that ends for
good leaves nothing of itself on the runner.

## 2. Goals

1. One agent registers machines, pods, tasks and sandboxes, alone or in pools
   that scale on the server's demand.
2. Admins share compute by what people need (an OS, an architecture, anything
   free), and decide who may use each group.
3. A chat on a runner keeps its lease and folder across its messages, within a
   hold the pool sets and an idle release the group and the person cap.
4. A scaler never removes a runner that holds a lease.
5. Runners are shared: a lease never reaches another person's disk, containers,
   secrets or a runner tampered with by an earlier lease.
6. A gateway's chats and threads use the server's compute signed in with the
   person's own server login and their own shared harness sign-ins.
7. The server holds no compute credential except a cloud sandbox pool's key,
   which an admin stores on purpose.

## 3. Not goals

- Running the gateway itself on a runner: only the chat's harness runs there.
- A second scheduler process or a queue outside the server's database.
- Several server replicas.
- Moving a running lease between runners.
- Provisioning compute from any cloud API but a cloud sandbox pool's.

## 4. Model

### 4.1 Pools

A pool (`p-` id) is an admin's record: name, members, labels and a settings
document checked whole (`model.parse_settings` names the bad field).

| Setting | Meaning | Default |
|---|---|---|
| `isolation` | `ephemeral` (one lease per runner process, which exits after it) or `container` (many leases per machine) | `container` |
| `strategy` | `least_loaded`, `first_free`, `round_robin`, `weighted` | `least_loaded` |
| `spill_at` | Percent of slots in use above which a placement tries the next pool | 100 |
| `requires` | What every lease here needs (`arch`, `os`, `cpu`, `memory_gb`, `gpu`, `labels`, `isolation`) | none |
| `labels` | Labels every runner in the pool carries | none |
| `hold.minutes` / `max_minutes` / `per_person` | How long a quiet lease keeps its runner; the longest a person may ask; held leases per person | 60 / 480 / 3 |
| `idle_minutes` | How long an active lease may go untouched before it is released into its hold | 30 |
| `per_person` | Active plus held leases per person (0 = no cap) | 0 |
| `snapshots.enabled` / `retention_days` | Save a workspace when its hold ends or its runner goes; how long a parked one is kept. A chat in a cloud sandbox follows `snapshot_days` instead (on, 14; section 4.9) | off / 14 |
| `aux.enabled` / `per_person` | Whether threads may borrow runners here; how many at once | on / 2 |
| `autoscale.min` / `max` / `spare` / `slots_per_runner` | Demand bounds (`max` 0: not autoscaled) | 0 / 0 / 0 / 1 |
| `cleanup.purge` / `retire_runners` | What happens on the runner when a lease ends for good (4.6) | on / on |

Two pools are the server's own: *Static runners*, which every hand-registered
runner joins, and *Desktops* (4.8). Neither can be deleted.

### 4.2 Runners, enrollment and labels

A runner registers once, with a one-time registration token (`pcreg_`) or a
pool's reusable **enrollment token** (`pcs_pool_`, named, expiring, at most 16
live per pool, revocable together with every runner it enrolled). A runner
token rotates every 24 hours with a 60 s overlap; Revoke ends it at once.
An `--ephemeral` runner keeps its token in memory only and exits after its one
lease.

Runners report facts (`os`, `arch`, `os_version`, `cpu`, `memory_gb`, `gpu`) at
registration and on every poll, folded to canonical names. Placement turns them
into tags (`os=<os>`, `arch=<arch>`, `gpu`), so `os=macos` needs no admin step,
and an admin may not set a label that is one of those tags. Admins label a
runner or a pool **after** it registers; the portal mints tokens with no
labels, and adding runners has its own view with copyable deploy templates.

A runner's slots (`capacity`) and the isolations it is offered for are an
admin's per-runner settings; `recommended_capacity` divides its CPUs and memory
by the heaviest offered isolation's footprint. Isolation types: `container` (a
fresh `--lease-image` container per command, only the folder mounted),
`container_nested` (the same with its own container engine, through Sysbox or
rootless Podman), and `process` (the runner's own user, only with
`--ephemeral` or `--unisolated-leases`, or on a person's own desktop).

### 4.3 Compute groups

A compute group (`g-` id) is what people are given: a unique name, either every
pool but the desktops' (`all_pools`, so a pool made later joins it) or listed
pools in order, whether it is `split`, and who may use it (everyone, or members
and `<provider>:<group>` groups). A member may place a lease on a pool when a
group admitting them holds it; an admin may use every pool.

- **Default.** The first start makes one group, *Default*, from what each pool
  shared before; it is never made again, so an admin may rename, narrow or
  remove it.
- **Split.** A split group whose active runners are of several kinds is offered
  first whole, `<group> · Any OS`, then one choice per kind,
  `<group> · <arch> · <OS>`. A chat started for one kind never lands on
  another: a kind no runner still has is `409 variant_gone`.
- **Balanced placement.** A lease that names a group target goes, of the kinds
  of runner free to take it now, to the one with the most free slots, in the
  pool with the most of them, so a scarce kind (a single Mac) stays free for work
  that needs it.
- **Idle release cap.** A group's `max_idle_minutes` caps how long a lease asked
  through it stays active once work stops. A person may ask for less from their
  client (*Release a runner after work stops*), and the lease gets the shortest
  of the pool's, the group's and the person's.

### 4.4 Leases

| Field | Meaning |
|---|---|
| `id` | `l-` id |
| `pool_id`, `runner_id` | Where it is; `runner_id` empty while it waits |
| `kind` | `workspace` (a chat, or a shared folder) or `aux` (a borrowed runner, ended with its parent when it names one) |
| `member_id` | Whose lease it is |
| `state` | `waiting`, `starting`, `active`, `held`, `saving`, `parked`, `ended`, `failed` |

A plan no pool can ever meet is refused `unsatisfiable` with the missing fact; a
person outside every group gets `not_member`; a plan with no free runner waits,
and while it waits the lease says why (no runner online and no autoscaling, its
place in line, a runner coming up) so the client can say it in words.

**Reuse.** A chat keeps its lease across its messages: a harness frame with a
running session, or a client's harness work, keeps the lease from going idle and
takes a held one back, so a chat's next message never starts a fresh, empty
lease. A borrow is labelled for its chat and requirement and taken back on the
next call while its hold lasts.

**Holds and release.** An active lease untouched for its idle minutes (4.3) is
released into a hold on its runner for the pool's `hold.minutes` (or ended past
`hold.per_person`); `resume` makes it active on the same runner; `DELETE` ends
it. A thread that finishes ends every lease it still borrows, held or not, so
its runners go back to the pool at once. A person sees their leases on the
portal's *Home* with Release, Resume and End.

**Runner lost.** A runner revoked or unseen for `RUNNER_LOST_SECONDS` fails its
leases `runner_lost` (a restored lease parks again from its snapshot instead).

### 4.5 Snapshots

With `snapshots.enabled`, an expired hold saves instead of ending: the server
mints a key, seals it and hands it to the runner only in the claimed
`lease_save` work item; the runner packs, encrypts and uploads the folder; the
lease parks on no runner until its retention ends, and `resume` restores it on
whichever runner it lands on. The server never holds the plain text. Storing
snapshots in S3 through presigned URLs is a later step.

### 4.6 Cleanup when a lease ends

When a lease ends for good (an end, an expired hold, or a hold saved to a
snapshot; never an idle release into a hold), the pool's `cleanup` decides what
happens on its runner. Both switches are on by default:

- **Purge** rides `lease_end`: besides the folder and the agent's container, the
  runner removes every container the lease ran (found by its
  `kirocrew.lease=<id>` label) with their anonymous volumes, and clears a folder
  its own user cannot remove (a nested engine's root-owned files) from a
  throwaway container with no network.
- **Retire** applies to an autoscaled pool's enrolled runners: the runner drains,
  exits once its leases end and writes `retired` in place of its token; the
  server refuses that token and the scaler terminates the instance, so the next
  lease gets a fresh machine.
- **A runner that comes back** after its lease failed `runner_lost` (which queues
  no `lease_end`) lists the lease folders it keeps on each poll, and the server
  names the stale ones for it to clear the same way. A process lease's
  `TMPDIR`, `TEMP` and `TMP` point inside its own folder, so a Windows lease's
  temp files go with it too.

### 4.7 Autoscaling

`GET /runner/v1/pools/{id}/scale`, for the pool's read-only scale token
(`pcs_scale_`), answers `desired_runners = clamp(ceil((active + held + waiting +
spare) / slots_per_runner), min, max)`, the runners holding a lease (which a
scaler must not remove) and the runners the pool retired. `kirocrew
private-crews scaler` sets an ECS service's desired count or an EC2 Auto Scaling
group's desired capacity, protects busy instances from scale-in and terminates
retired ones. A runner protects itself too (`--protect ecs`, `--protect
kubernetes`), and a stopped runner drains and exits once its leases end.

### 4.8 Desktops

A member's own connected client is a runner on the server's *Desktops* pool that
serves only that member's leases (`process` isolation, as that person). It
registers with the member's API token (at most four per member), and placement
leaves out every other member's desktop. A shared folder may not live there.
The client turns it on by default for each connected server and off with one
switch on the server's card; an orchestrator sends a chat or a step there by
naming the pool, and `runner_run` never picks it otherwise.

### 4.9 Cloud sandbox pools

An admin may point a pool (not the static or desktops' pool) at E2B, or a
service speaking E2B's API at another `api_url`, with a template, a size, a
maximum lifetime and an API key. A loop on the holder of the `cloud-sandboxes`
leader lease reads the pool's demand every 10 s and starts sandboxes (at most
four a pass) or kills them: one past its lifetime, not enrolled within five
minutes, whose runner is gone or drained and idle, or more than demand wants.
Each sandbox runs `kirocrew private-crews runner --ephemeral --engine none` with
a one-use enrollment token in its environment only, serves one lease, and is
killed on the pass after it ends, with its runner and token revoked. Its
provider timeout (600 s) is extended only while it is wanted, so a stopped
server leaves nothing running. The portal sets it up inline on the pool's
panel, with the template's Dockerfile and build command.

An idle chat's sandbox is suspended through the same API (E2B's pause and
connect) when its hold ends, and comes back with its files on the chat's next
message. It is purged after `suspend_days` (3), or as the oldest past
`suspend_per_person` (3). Its agents are stopped and its secrets taken back
before the provider saves its memory, and it returns to its own lease only.

Before each suspension its folder is also saved as a snapshot (4.5). Once the
sandbox is purged or lost, the chat stays parked on that for `snapshot_days` (14)
more and comes back in a new sandbox.

*Decision, 2026-12-22 (the fork's owner).* Suspending is on by default, for 3
days, rather than ending an idle chat as before; an admin changes both limits or
turns it off per pool.

*Decision, 2026-12-22 (the fork's owner).* Snapshots are on by default for chats in
cloud sandboxes. An admin changes the days, or saves none with 0. Runner pools keep
them off by default.

*Decision, 2026-12-21 (the fork's owner, on fork PR #43).* Goal 1 of the first
draft said the server holds no compute credential. For this setting the server,
not a separately deployed scaler, holds the provider key and drives the sandboxes,
because the point of E2B is having no infrastructure to run. The key is sealed
(`secret_box`, context `pool-cloud-key:<pool id>`), write-only (a view carries
only its last four characters), and never leaves the server. Every other pool's
compute is still deployed by the organization. Upstream may prefer the scaler
shape instead ([rfc-private-shared-crews](rfc-private-shared-crews.md) open
question 2).

### 4.10 A chat on a runner (the client side)

The gateway signs a person in to a server (`kiro_crew.private_servers`: PKCE
connect, a member token in the vault) and offers the server as the *Kiro Crew
Server* provider in Settings > Session Environments. Its choices are the
person's compute groups (`ps-<server>_g-<id>[-<kind>]`), their desktops and the
shared folders they may open. A chat placed on one takes a `workspace` lease,
and the runner runs a **session host** for it: one harness process per session
over ACP, in the lease's container or folder, with no MCP servers and no file or
terminal client capabilities. The host dials the server
(`/runner/v1/leases/{id}/host`) and each client attaches at
`/api/v1/leases/{id}/session`; the server stamps who sent each frame and adds
that sender's shared harness sign-in only to the frames that start or prompt a
session. Every byte crosses the server; no inbound port opens on a runner or a
gateway. The harness is the runner's, so any harness its image carries works.
A request the host cannot serve (a harness not installed, one that exits as it
starts) is answered with its reason, never silence, and the chat names the pool
and server in words while it starts.

### 4.11 A thread borrows a runner

`runner_targets` lists what the person may use, with each choice's facts, free
slots, waiting count and typical wait. `runner_run` takes a choice or
`requires`, a command, the paths to send and the paths to bring back; it borrows
an `aux` lease (or takes back its held one), uploads the files, runs the command
with `collect`, copies the collected archive back, and releases the lease into
its hold. The borrowed runner receives the files and the command only: no member
token and no secret env. A pool can turn borrowing off or limit it.

### 4.12 Shared folders

A shared folder is a named, long-lived `workspace` lease its owner shares with
people and groups. A person makes one by sharing a sidebar folder or a chat from
its right-click menu ([rfc-private-shared-crews](rfc-private-shared-crews.md)
7.5). Opening a folder resumes its lease (or replaces an ended one); each folder
session's id is the wire session key on that lease's channel, so every member
who opens it joins the one harness session; each sender's turns run on their own
sign-in. Each session keeps a transcript on the server of the prompts and
replies its participants ran, on a runner or mirrored from a desktop, which a
member's chat catches up from.

### 4.13 Metrics and alerting

`GET /metrics` answers Prometheus text to an admin-minted `pcs_metrics_` token;
`GET /api/v1/metrics` the same as JSON with each pool's wait p50 and p95.
Series carry pool id and name and at most one bounded label, never a person or
a folder. `deploy/private-crews/monitoring/` ships alerting rules, a Grafana
dashboard and the CloudWatch agent's scrape for ECS. Not built: a scraper
address allowlist, lease start and snapshot duration histograms.

## 5. Removal and migration

The first draft's hosted-Crew placement and its Kubernetes and E2B sandbox
profiles are gone; `sandboxes` is a retired config key, ignored with a warning.
Pools that predate compute groups keep working: the first start after the
groups' schema step makes *Default* from what each pool shared, and a client
that names a pool id outright is admitted by the same rule. Remote profiles
from an earlier fork build are not read; a person shares their sign-ins from the
server's card instead.

## 6. Security

- The server holds no compute credential but a cloud sandbox pool's sealed,
  write-only key (4.9).
- Placement checks group membership under the store's lock; a token's labels
  and the server's own tags, never a runner's self-chosen label, decide where a
  person's work may go.
- A lease leaves nothing behind (4.6); an ephemeral or sandbox runner serves one
  lease and its token lives in memory only.
- A desktop serves only its owner's leases, and a shared folder may not live on
  one.
- Snapshot keys are sealed by the server; storage sees ciphertext only.
- Harness sign-ins reach only the session host of the sender's own lease or a
  folder they may open, inside the frames that need them.
- Every pool, group, token, runner, lease, hold, save, restore, purge, retire
  and cloud change is an audit row.

## 7. Phases

1. Runners, pools, enrollment and scale tokens, rotation, leases with holds,
   facts, tags and `requires` placement, demand and the scaler.
2. Chats on a runner: the session host and channel, any harness, the
   client's provider, waiting reasons, lease reuse.
3. Borrowing (`runner_targets`, `runner_run`), snapshots, metrics and the
   alerting pack.
4. Compute groups: Default, split, *Any OS* with balanced placement, idle
   release caps and the person's shorter choice.
5. Cleanup (purge, retire, stale lease folders), desktops, and cloud sandbox
   pools.
6. Shared folders on a pool and their transcripts.
7. Portal and dashboard UI, deploy templates, docs.

Exit criteria for each: the tests it adds (`test_private_crews_*` for the
server, `test_private_server*` and Vitest suites for the client) and a
real-machine run on a fresh host, with a runner registered, a chat placed and
ended, the runner shown clean, and the host deleted.
