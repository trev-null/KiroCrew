---
title: Shared runners -- run a chat's agent on compute an organization shares, through a server it hosts itself
status: draft
author: kyonz
created: 2026-12-22
last-audited: 2026-12-23
audited-at: dd7991712d
doc-pr: null
implementation-prs: []
tracking-issues: []
supersedes: []
superseded-by: []
---

# RFC: Shared runners

> **Status:** `draft`. Acceptance requested from a maintainer. Nothing here is on
> upstream main. A complete reference implementation is on a fork
> (`trev-null/KiroCrew`), and §5 to §8 describe that code as read at the fork's
> `dd7991712d`. Statements about what Kiro Crew does today were read at upstream's
> `46308db5ff`. §9 lists what has run for real, what has run only against
> stand-ins, and what is not built.
>
> The design was written up after it was built. Accepting this document does not
> accept that code as it stands: §11 splits it into phases that are each reviewed,
> changed or dropped on their own.

## 1. Summary

Session Environments already runs a session's workspace tools on a remote
machine: a Coder workspace, a Fly.io Sprite, a boxd machine or the person's own
connected computer. The agent itself stays on the gateway, so a turn stops when that
gateway stops. A remote crew does keep working with the laptop closed, because its whole
gateway is on the remote machine, but it is a separate Crew with its own owner, memory
and settings. Each gateway also creates machines for its own sessions only. Kiro Crew
has no way to lend one set of machines to several people's gateways, queue work between
those people, or show an administrator what runs where.

This RFC adds **runners** for those two cases. A runner is a machine, container or cloud
sandbox running `kirocrew server runner`. It dials out to a **Kiro Crew Server**
that the organization hosts itself (`kirocrew server serve`), and the server lends
it to people as **leases**, under limits and an audit log that cover everyone. In a
person's Kiro Crew the server is one more Session Environments provider. They pick
it as they pick a Sprite today, but the chat's agent runs on the runner and keeps
working while their computer is off.

The existing providers do not change. For a person whose gateway is always on, or
who only wants the files and the build on another machine, they remain the simpler
choice.

Seven decisions:

1. The agent runs on the runner, not only its tools. Session Environments keeps it
   on the gateway deliberately, so this is an exception to a recorded decision
   (§5.1).
2. A small self-hosted server decides who may use what. It hosts no Crew and runs
   no agent (§5.2).
3. Everything a runner does belongs to a lease, which has one owner, a hold and a
   defined end (§5.4).
4. People share their own agent sign-ins with the server, sealed, so their chats
   run on their own accounts (§5.7).
5. A pool may start its runners as cloud sandboxes. The server then holds that one
   provider key (§5.9).
6. A connected computer runs its own person's leases by default (§5.10).
7. People can share a folder or a chat that lives on a runner (§5.11).

## 2. Motivation

### 2.1 Current state (verified at `46308db5ff`)

**Session Environments** (`docs/system-specs/modules/providers.md`, a developer
feature preview) offers four kinds of remote machine:

| Provider | What a session gets | Reached with |
|---|---|---|
| Coder | A workspace from a named profile, on a Coder deployment | The gateway's own `coder` login |
| Fly.io Sprites | One persistent VM per session, which goes cold when idle | A Sprites token in the gateway's vault |
| boxd | One persistent VM per session, which hibernates when idle | The gateway's own `boxd` login |
| Connected computer | A folder on one computer the person enrolled | That computer's link to this gateway |

- **The files outlive the laptop.** A Coder workspace, sprite or boxd machine keeps
  its disk while the gateway is off, and an archived session's machine is kept for 7
  days (`ARCHIVED_RETENTION_DAYS`).
- **The agent does not.** "The conversation, memory, lessons, skills, approvals,
  tool gate, audit log and engine stay on the gateway; the guest holds only the
  workspace, a tool server for it and no model credential" (`providers.md`,
  "Placement and the tool fence"). After a disconnect the turn in progress is lost
  until the person presses Resume.
- **Each gateway provisions for itself.** One Coder deployment can serve many people and
  apply its own quotas. Kiro Crew adds nothing on top: each session gets a workspace or
  VM of its own, and no gateway knows what another has running.
- **The tool fence needs KAS.** Only KAS takes its tool allowlist over the wire, so
  `check_remote_workspace_supported` refuses every other backend.

**A connected computer** is behind a preview of its own, off by default, and Linux only.
It dials out to the gateway, which is usually a remote crew.

**Kiro Cloud Sessions** ran a whole chat, agent included, in a Kiro cloud sandbox. It
was the one session environment that did, and it has been removed (`providers.md`, "Kiro
Cloud Sessions (removed)").

**Remote crews** (`instances.md`) do keep agents running with the laptop closed,
because the whole gateway is on the other machine. That machine can be one the person
reaches over SSH, an EC2 instance that `kirocrew cloud launch` creates, a Fargate task, a
Lambda MicroVM or, behind a preview, a Kiro managed environment. Switching to a remote
crew gives that machine's agents, memory and settings. It is a second Crew, with its own
owner.

**Shared Crew** (`shared-crew.md`) lets several people into one Crew. Every turn
runs on the host that owns it. [rfc-per-person-execution](rfc-per-person-execution.md)
changes whose account a turn runs as, not which machine it runs on.

### 2.2 Problems

| Gap | Where it breaks |
|---|---|
| A turn ends with its gateway | A long task on a Sprite stops when the laptop sleeps, although the sprite is still there. Avoiding it means moving the whole Crew to an always-on machine. |
| Existing machines cannot be lent out | The VM providers create a machine per session, Coder creates a workspace per session, and a connected computer serves the gateway it is enrolled with. A team with a few large machines, a Mac or a scaling group has no provider that lends slots on them to everyone's gateways. |
| No limits or record across people | Each gateway sees only its own sessions, and a provider's quota knows nothing about chats. Nothing in Kiro Crew queues work fairly between people, caps what one person may hold, or shows what runs where. |
| One environment per chat | A Linux chat cannot run one macOS build elsewhere and carry on. With remote dispatch turned on it can open a session on a connected crew, which is another whole Crew with its own files. |
| A prepared workspace cannot be copied | A boxd profile can start from a saved snapshot and Coder has templates, but both are prepared in advance. A chat cannot open several sessions in copies of its own workspace as it is now. |
| Remote work cannot be handed over with its files | *Send a copy to* and export move a conversation to another Crew, without its project files. People can work on the same files only inside one Shared Crew. |

### 2.3 What makes this hard

Five problems shaped the design, and most of the security review will be about
them. Each entry states the problem, the decision and what the decision does not
solve.

#### Harness credentials

A runner has no model account. One shared organization key would lose per-person
limits, billing and attribution. Copying a person's login folder does not work
either, because some harnesses keep a login that refreshes itself on one machine
and cannot be carried to another.

**Decision.** Each person shares their own sign-ins once, from the computer that
already has them. The server keeps them sealed. For Claude Code, Kiro and DeepSeek the
agent never holds the sign-in: its model requests go through the server, which adds it.
Every turn runs on its sender's account (§5.7).

**Not solved.** The server's operator can use any sign-in. Strands, and a sign-in with
extra variables or an address the person set, still go to the harness's environment,
where the agent and the runner's host can read them. Some sign-ins are long-lived: Claude Code's token lasts
a year. A harness whose sign-in cannot move to another machine cannot run on a
runner.

#### Secrets, and keeping a person's identity

A chat also needs a private repository or a cloud account. A commit or deployment
made on a shared runner must be recorded as that person's, not the runner's. The
person must also resolve to the same member after a renamed email, a reconnect, a
new runner or a resumed cloud sandbox.

**Decision.**

- A member is keyed by identity provider, issuer and subject. An email is never the
  key (§5.2).
- A runner has an identity of its own and never holds a member token, so holding a
  runner never means acting as a person.
- Members store their own secrets. A GitHub secret carries the commit name and email
  with the token. Secrets are mounted outside the workspace, and only on leases that
  person alone can use (§5.7).
- Connectors and other signed-in accounts stay on the person's computer. A tool call
  that needs one travels back to it (§5.6).
- A resumed cloud sandbox gets what the server holds at that moment, so a deleted
  secret does not come back. A copied sandbox is stripped of its source's identity
  before it gets its own (§5.9).
- Disabling a member stops their agents and closes their connections at once. Their
  files are kept for the usual hold. Their sealed sign-ins and secrets are deleted
  after 7 days, so that a mistake can be undone.

**Not solved.** An agent can read any secret it is given and could send it elsewhere,
because runner egress is the operator's to restrict (§5.5). Secrets are static
values, not short-lived tokens minted per lease. Members' secrets are not available
in shared folders, so work there cannot push as anyone.

#### Security between people on one runner

A runner serves people who should not see each other's code. Their agents run
arbitrary commands side by side, or one after another on the same disk.

**Decision.** Each lease runs in its own container, with only that lease's folder
mounted. A runner without a container engine serves one lease at a time unless its
operator says otherwise. A lease's own secret is needed to run anything in it, and
its files, containers and secrets are removed when it ends. A scaled pool can also
discard the machine after each lease (§5.4, §5.5).

**Not solved.** A container shares the host's kernel, so an escape reaches its
neighbours. A pool that needs more should use one lease per runner, or cloud
sandboxes that are virtual machines. Leases have no CPU, memory, disk or network
limits.

#### How long a session's data is kept

If files are deleted early, a person returns to find the work gone. If they are kept
too long, idle work fills machines, costs money and leaves code at rest. One timer
cannot serve both cases, because a runner slot is expensive and a stopped disk is
cheap.

**Decision.** Three stages: release the slot when idle, keep the files for a while,
then delete them. Administrators set each limit. A person can shorten the first and ask
for a longer second, up to the pool's limit. The client has no control for the longer
hold yet; the server's API takes it.

| Data | Where | Kept by default |
|---|---|---|
| A running agent and its files | Runner | While work runs, then 30 idle minutes |
| Files of a held lease | Runner | 60 more minutes; a person may ask for up to 8 hours |
| Files after the hold, runner pool | Server, encrypted snapshot | **Deleted.** 14 days if the administrator turns snapshots on |
| Files after the hold, cloud sandbox pool | Paused sandbox, then an encrypted snapshot on the server | 3 days paused, for at most 3 chats per person per pool, then 14 days as a snapshot |
| Conversation of a private runner chat | Lease folder, and the person's computer once it has received it | As the files above; on the computer, as any chat |
| Shared conversation | Server | The newest 2,000 entries, until sharing stops. No time limit |
| Commands an agent ran with `runner_run` | Server: each command and the last 64 KiB of its output | The newest 50 for each lease. **No time limit**, also after the lease ends |
| Sign-ins and secrets | Server, sealed | Until the person deletes them, or 7 days after they are disabled |
| Audit | Server | 400 days |

**Not solved.** The timer does not know whether anyone has read the result. In a
runner pool with the defaults, an agent that finishes at midnight has its lease ended
about 90 minutes later. If the person's computer was off, that deletes both the files
and the reply before they saw either. The chat's next lease starts with an empty
folder and does not say so. An administrator can avoid it by turning on snapshots or
setting longer holds. The default is open question 7. The output of borrowed commands is
never deleted once its lease has ended, which needs a limit before release.

#### Sharing sessions

When several people drive one agent, the design has to say whose account pays, whose
permissions apply, who sees each reply, and what happens to someone removed during a
turn.

**Decision.** There is one conversation. Each turn runs on its sender's sign-in, puts
its approval requests to that sender, and reaches tools on that sender's computer.
Access is checked on every frame. Sharing a local chat leaves it running where it is
and posts its prompts and replies to the server (§5.11).

**Not solved.** Everyone in a shared folder uses one container and one OS user, so no agent
sign-in is ever sent there. An agent whose sign-in cannot stay on the server does not start
in a shared folder (§5.7). In a cloud sandbox the runner is inside the sandbox too, so
another member's agent that takes it over could spend an account while that member's turn
runs, without getting the credential. This is accepted as a limit of sharing a cloud
sandbox. Running the runner as a separate user inside the sandbox is a possible later step;
whether E2B and SPACE allow it has not been checked.
Shared transcripts are readable by the server's operator, and removing a person does
not take back what they have already received.

## 3. Goals

1. A chat's agent runs on a runner, with any harness the runner carries, and keeps
   running while the person's computer is offline.
2. A chat keeps its files across its messages. An idle chat gives its runner back
   within limits an administrator sets.
3. Administrators share compute by group. People pick by what they need: an OS, an
   architecture, or anything free.
4. An agent can borrow a runner for one step, and a chat can open sessions in copies
   of its cloud sandbox.
5. One person's lease never reaches another person's files, sign-ins or secrets,
   except in a folder they chose to share (§2.3).
6. Runners and gateways only dial out. No inbound port opens on either.
7. The server has no model credential of its own.
8. A gateway that connects no server runs none of the client, and its commands, settings
   and providers keep their meaning. §7 lists the small changes it does get.

## 4. Non-goals

- **Replacing an existing provider.** Coder, Sprites, boxd and connected computers,
  remote crews and Shared Crew all stay as they are.
- Hosting a Crew, a dashboard or a person's memory on the server.
- Moving a running agent, or its files, from one runner to another.
- A general cloud provisioner. Outside cloud sandbox pools, the organization deploys
  its own runners.
- Several server processes over one database.
- Billing.

## 5. Design

### 5.0 Terms

| Term | Meaning |
|---|---|
| Server | Kiro Crew Server: `kirocrew server serve`, one process with one SQLite database. |
| Member | A person the server knows, keyed by identity provider, issuer and subject. |
| Client | A person's own gateway, connected to a server with a member token. |
| Runner | A machine, container or cloud sandbox running `kirocrew server runner`. |
| Runner pool | Runners that share settings: isolation, holds, limits, scaling, cleanup. |
| Compute group | What an administrator shares with people: a name over one or more pools. |
| Lease | One slot on one runner, for one owner. |
| Session host | The runner's process that starts a chat's harness and relays it to clients. |

"Runner pool" is written in full where it could be confused with the warm session
pool ([rfc-adaptive-warm-pool](rfc-adaptive-warm-pool.md)).

```
 person's gateway                 server                        runner
 (client)                  (control plane only)
 chat ── pipe ── relay ──wss──> session channel <──wss── session host ── harness
                               members, groups,                 │
                               pools, leases, audit      lease folder + container
```

### 5.1 The agent runs on the runner

`providers.md` says a session environment is "a disposable worker, never a second
crew", and records that running the engine in the guest was rejected because it puts
"memory and approvals out of the gateway's reach". For the existing providers that
stays right. Goal 1 cannot be met that way, because an engine on a sleeping gateway
does not run.

| | (a) Engine on the gateway, shared guests | (b) Engine on the runner | (c) Each person's whole Crew on the server |
|---|---|---|---|
| Turn survives the gateway going offline | no | yes | yes |
| One pool, queue and audit for many gateways | no | yes | yes |
| Harnesses | KAS only | any the runner carries | any |
| Model sign-in leaves the gateway | no | yes, the sender's own | yes |
| Memory and Crew leave the person's computer | no | no | yes |
| New services to run | none | one server | a server, relay, wildcard DNS and one always-on sandbox per Crew |

**Recommend (b).** (a) and (c) were both prototyped (§10). What (b) costs:

- The sender's model sign-in has to leave the gateway. It is sealed on the server, and for
  some harnesses it also reaches the lease (§5.7).
- The gateway's workspace-tool fence does not cover the harness. The lease is the
  boundary (§5.5), and Kiro Crew's gate decides only what the harness asks
  permission for (§5.6).
- A runner is still a disposable worker for everything else. The person's memory and
  Crew stay on their computer.

### 5.2 Kiro Crew Server

The server signs people in, keeps pools, leases and shares, and passes frames
between two WebSockets. It runs no agent and hosts no Crew. The server's code is
`src/kiro_crew/kirocrew_server/`, and the client's is
`src/kiro_crew/connected_servers/`.

- **Sign-in.** OpenID Connect (`oidc.py`), SAML 2.0 (`saml.py`), or local accounts
  with scrypt-hashed passwords (`passwords.py`). An email counts only when the
  provider verified it, so nobody can claim a colleague's address first. A
  provider's groups are stored as `<provider>:<group>`, so two providers' `eng` never
  merge. Administrators may also keep groups by hand.
- **First start.** A one-time setup code creates the first administrator
  (`setup.py`).
- **Connecting a client.** Authorization code with PKCE, `S256` only (`connect.py`).
  The person approves on the server's page, and the gateway stores the member token
  in its vault. `config.json` holds the server's id, address and name, and the person's
  idle time and desktop switch for it, never a token. A gateway on another machine uses a
  pasted one-time code.
- **Administration.** A web portal and a JSON API, both always served.

### 5.3 Runners, pools and groups

**Joining.** A runner registers with a one-time registration token, or with a pool's
reusable, expiring enrollment token. It then long-polls for work. Its own token
rotates every 24 hours, and an administrator can revoke it at once. Queued work never
carries a secret.

**Facts and labels.** A runner reports its OS, architecture, CPUs, memory and GPU
count (`detect_facts` in `sandboxes/runner_pool_agent.py`). Placement turns the OS,
architecture and GPU into tags such as `os=macos`. An administrator may add labels
but may not set one of those tags by hand, so a mislabelled Linux machine never draws
macOS work. The facts are the runner's own claim: they choose where work fits, never
who may use a runner.

**Pools** hold the settings (`pools/model.py`). These are the ones that shape the
design:

| Setting | Meaning | Default |
|---|---|---|
| `isolation` | `container` (many leases per runner) or `ephemeral` (one lease, then the runner exits) | `container` |
| `strategy`, `spill_at` | How to pick a runner, and how full the pool gets before the next is tried | `least_loaded`, 100% |
| `idle_minutes` | How long an unused active lease keeps its slot before it is held | 30 |
| `hold` | How long a held lease keeps its runner; the longest a person may ask; holds per person | 60 min, 480 min, 3 |
| `per_person` | Leases one person may have here (0 is no limit) | 0 |
| `aux` | Whether agents may borrow here, and how many at once | on, 2 |
| `autoscale` | `min`, `max`, `spare`, `slots_per_runner` | not scaled |
| `cleanup` | Purge the lease's leftovers; retire the runner in a scaled pool | both on |
| `snapshots` | Save the folder when an idle lease would otherwise end, and for how long. Cloud sandbox pools have their own setting (§5.9) | off, 14 days |

**Compute groups** are what people pick. A group names some pools, or all of them, and
who may use it. It can be split by kind, so one group offers *Any OS*, *Linux* and
*macOS*. A lease asked for by group goes to the kind with the most free slots
(`plan_balanced` in `pools/placement.py`), which keeps a single Mac free for work that
needs one. People never pick a pool, but a chat shows the pool and runner it is on.

### 5.4 Leases

Every use of a runner is a lease (`pools/leases.py`):

- a `workspace` lease holds a chat, or a shared folder;
- an `aux` lease is a runner an agent borrows for one step.

```
 waiting ─> starting ─> active <─> held ─┬─> ended
    ^           ^                        └─> saving ─> parked
    │           └── same cloud sandbox ─────────────────┤
    └────────────── from a snapshot ────────────────────┘
 (any live state can end as failed, with a reason)
```

| State | Behaviour |
|---|---|
| Waiting | First come, first served among leases that compete for the same pools. A lease that cannot use what is free (another OS, a personal limit) does not block one that can. A lease no runner could ever meet is refused with the missing requirement, not queued. |
| Held | Keeps the slot and the files. The chat's next message resumes it on the same runner. |
| Parked | Gives the slot back and keeps the files, in a snapshot or a suspended cloud sandbox (§5.9). |
| Failed | A runner silent for 90 seconds gets no new leases. After 10 minutes its leases fail as `runner_lost`, or go back to their last snapshot if they have one. Time the server itself was down counts against nobody's hold or runner. |

The idle time is the shortest of the pool's, the group's and the person's own choice.

**A lease has a secret.** The server gives it once, to the gateway that asked. A
command, file or session on that lease needs it beside the member token, so a stolen
member token alone does not open running workspaces. A shared folder's lease has no
secret and follows the folder's shares instead.

**Clean-up.** When a lease ends for good, the runner removes its folder, secrets,
containers and their anonymous volumes (`LeasePurge` in
`sandboxes/runner_lease_purge.py`). In a scaled pool the runner is also retired, so
the next lease gets a fresh machine. A runner that returns after its lease failed is
told which folders are stale and clears them.

**Snapshots.** The runner packs and encrypts the folder with a key the server minted
and sealed, then uploads the result (`pools/snapshots.py`). Snapshots are files under
the server's own home, at most 20 GiB each (`MAX_SNAPSHOT_BYTES`). The server holds
both the sealed key and the ciphertext, so this protects against a copied file or
backup, not against the server's operator.

### 5.5 Isolation between leases

| Type | What a lease runs in | Allowed when |
|---|---|---|
| `container` | A container of the image the runner was started with (`--lease-image`), with only the lease folder mounted (and the chat's secrets, read-only), all capabilities dropped and no new privileges | The runner has a container engine |
| `container_nested` | A container that can run containers, through Sysbox, rootless Podman, or privileged mode if the operator names it. It is weaker than `container` (below) | The operator offers it |
| `process` | The runner's own user, with a scrubbed environment | The runner serves one lease (`--ephemeral`), is the person's own desktop, or the operator passes `--unisolated-leases` |

**Known limitations.**

- Containers use the engine's default network. Egress and the cloud metadata address
  are the operator's to block, and the spec gives the commands.
- Lease containers get no CPU, memory or disk limit. Slots are a count, so one heavy
  lease can slow its neighbours.
- `container_nested` keeps its capabilities and may gain new privileges. Sysbox maps root to an unprivileged host user. Rootless Podman turns off seccomp, AppArmor and the masking
  of `/proc`. Privileged mode separates nothing from the host.
- The runner image runs with `--privileged` to nest an engine, or uses the host's
  engine socket. Either makes the runner host itself trusted.

### 5.6 A chat on a runner

The gateway takes a `workspace` lease and starts a pipe in the harness's place
(`attach_runner_engine` in `connected_servers/runner_engine.py`). The runner's
session host (`SessionHost` in `sandboxes/session_host.py`) starts the real harness in
the lease and speaks ACP to it. The server splices the two WebSockets.
`connected_servers/session_host_contract.py` is the whole contract.

- **Disconnects.** The session host numbers what the harness says and keeps it in the
  lease folder. A gateway that comes back asks for everything after the last number
  it saw. The harness is not restarted.
- **Tools.** Kiro Crew's own tools (sessions, the board, memory, artifacts) must also
  work with the computer off. So the session host starts one headless gateway inside
  the lease, with a new, empty data home there (`LeaseCrew` in
  `sandboxes/session_crew.py`). It costs about 400 MB of memory. The person's
  connectors, computer use and Bots stay on their computer. Calls to them travel over
  the same channel and fail with a clear error when that computer is off.
- **Memory.** The lease's gateway starts empty, so the memory tools act on the lease's
  own memory. A message sent from the person's computer is still built there, so
  whatever their Crew adds to a prompt goes to the runner with it.
- **Approvals.** The harness's permission requests go to the person's chat while it is
  connected. Otherwise, for a harness that can take up a turn it did not start (Claude
  Code today), the lease's gateway decides under the person's own
  `security_policy.json`, `admission_policy.json`, denied commands and profiles,
  copied in when it starts (`POLICY_FILES` in `connected_servers/lease_gateway.py`).
  It does not start if one of them cannot be read. The chat's Trust carries over. A
  gateway-wide YOLO does not. For other harnesses, and in a shared folder, the request
  waits until the person returns.
- **Sandbox.** The lease's gateway sets `agent.sandbox_allow_unsandboxed_exec`,
  because the lease is its boundary and a container has no nested sandbox. A policy
  that requires a sandbox still refuses.
- **Sessions and sub-agents** that the chat starts run in the same lease and share its
  memory. A sub-agent that could never fit there is refused at once, and told to open
  a session in a copy of the cloud sandbox instead.
- **Switching.** A chat already on a runner can pick another, which applies to its
  next message. The conversation moves and the files do not. A chat that started on
  the person's computer stays there, because every session environment is fixed once a
  chat has started.

### 5.7 Sign-ins and secrets

**Sign-ins.** A chat runs on its sender's own model account. *Share my agent sign-ins*
on the server's card sends the sign-ins this computer already has for its harnesses.
The server seals them per member and harness (`harness_profiles.py`), never returns a
value, and uses them only for that sender's own turns. Turning the switch off deletes them. If a sign-in expires, the chat offers to sign in
again and shares the new one.

| Harness | What is shared |
|---|---|
| Claude Code | A `claude setup-token` token, or an API key |
| DeepSeek | An API key |
| Kiro | An API key. It has no sign-in that can move to another machine. If the engine asks for a token without one, the runner refuses and the turn asks the person to sign in |

**Sign-ins stay on the server** for the three harnesses above (`RELAYS` in
`sign_in_relay.py`). The harness gets a placeholder and a loopback address. A model
request goes from the agent to the session host, then to the server, which adds the
credential and forwards it to the provider's fixed address (`pools/model_relay.py`). The
lease holds only a signed grant that names the lease, chat, member and harness.

| Where the credential is added | Verdict |
|---|---|
| In the lease, beside the agent | Rejected: a proxy there runs as the agent's own user, so the agent can read it |
| On the runner | Rejected: enough for a container, but in a cloud sandbox the runner is inside the sandbox, as the same user |
| On the server | Chosen. Model traffic then passes through the server, and a turn needs the server: the session host retries for 90 seconds, then the request fails |

- Where other people may run agents on the lease, a grant runs a model only while its own
  member's request in that chat is unanswered.
- Strands, a sign-in with extra variables, and one whose address the person set still go to
  the harness as environment variables, but only in a chat or folder that its owner alone can
  open. In a shared folder the agent does not start, and the person is told why. Sharing a
  private folder stops any agent there that already holds such a sign-in.
- The server never sends the credential to a runner that is too old for this. The person is
  told that the runner needs an update.

**Secrets.** Members can also store secrets for their chats: GitHub, AWS, one variable
or one file (`member_secrets.py`). They are mounted only on leases that member alone
can run agents on, and taken back when the lease ends or before it is suspended or
saved. The agent can read them there, which is their purpose.

**Relation to rfc-per-person-execution R5.** R5 says "the Crew never reads a person's
credentials". There, a person has an account and a login on the machine that runs their
turn. A runner has neither, so the credential must be brought to it. A person who does
not accept that shares nothing, and cannot use a harness that needs a sign-in there.

### 5.8 Borrowing a runner for one step

Two MCP tools serve a chat that runs anywhere, including on the person's computer.
`runner_targets` lists what may be borrowed. `runner_run` sends named files, runs one
command and brings named paths back. The borrowed lease is kept for the chat's next
call. It ends when its idle time and hold run out, or at once when the sub-agent or the
runner chat that borrowed it ends. A borrowed runner gets no sign-in, no member
secret and no member token. Both tools are stateless: a long wait returns a value the
next call passes back.

### 5.9 Scaling, and cloud sandbox pools

**Scaled by the organization.** A pool publishes how many runners it wants, which ones
hold leases and must not be removed, and which are retired. `kirocrew server scaler`
(`pools/scaler.py`) applies that to an ECS service or an EC2 Auto Scaling group, and
KEDA can read it on Kubernetes. The server never holds a credential for these.

**Cloud sandboxes.** A pool can instead point at E2B, or at a self-hosted service that
speaks E2B's API, such as Perplexity's open-source SPACE. The server then starts one
cloud sandbox per lease and kills it when the lease ends (`pools/cloud_runners.py`).
This is the one case where the server holds a compute credential. The option not taken
is a separately deployed scaler that holds the key. It gives up the reason to choose
E2B, which is that there is nothing to deploy.

- The provider key is sealed, write-only and never leaves the server.
- A sandbox gets one short-lived, single-use enrollment token.
- A sandbox's own timeout is 10 minutes and is extended only while it is wanted, so a
  server that stops leaves nothing running for long.

**Suspend and resume** (`pools/suspend.py`). When an idle chat's hold ends, its sandbox
is paused rather than deleted. The runner first stops the agents and takes back their
sign-ins and secrets, so the provider does not store them on disk. The runner's own
token remains in the paused memory and is revoked with the sandbox. Freed memory is not
wiped, so traces of what the runner handled may be there too. The next message
brings the same sandbox back, for the same lease only, and restarts the agents with the
sign-ins the server holds then. Files and the conversation survive. Processes do not.
The default is 3 days and 3 chats per person per pool; 0 days turns it off.

Before each suspension the chat's folder is also saved as a snapshot (§5.4), on by
default. When the sandbox is purged or lost, the chat stays parked on that snapshot for
`snapshot_days` more (14 by default, 0 saves none) and resumes in a new sandbox. A folder
that cannot be saved is suspended without a new snapshot.

**Copies** (`pools/cloud_forks.py`). `session_create` with `fork_sandbox` opens a
session in a copy of the chat's cloud sandbox, so one set-up serves many sessions.
Before a copy gets any credential, `ForkPrepare` (`sandboxes/fork_prepare.py`) ends
every copied process and removes the source's identity, sign-ins, secrets and lease
data. A copy that cannot be cleaned is killed. What the agent itself wrote in its
workspace is kept, including any credential it saved there; it reaches only the same
person. A sandbox can have 8 live copies. The person's computer must be connected to
ask for one, and a shared folder's sandbox is never copied.

### 5.10 Desktops

A connected computer registers as a runner for its own person
(`connected_servers/desktop_runner.py`), and no one else's lease can be placed on it. A
conductor can then use that person's own machine beside the organization's. This is
separate from the existing connected-computer provider, which links a computer to one
gateway and keeps the agent there.

A desktop lease has `process` isolation. It runs as the person, in that computer's own
sandbox at the level the person set for their agents, and does not start where that
sandbox is required and missing. `runner_run` uses a desktop only when asked by name,
and a shared folder may not live there.

It is on by default for each connected server, with a switch on the server's card. The
server's operator controls placement, so connecting a server means trusting it with that
computer (open question 4).

### 5.11 Sharing a folder or a chat

A person shares a sidebar folder or a chat from its right-click menu, with people or
groups on the server. The shared folder has its own lease, and anyone it is shared with
can continue its chats there.

- Each turn runs on its sender's own sign-in.
- One harness session serves a conversation, so everyone continues the same one.
- Sharing does not move the owner's chat. If it runs on their computer it stays there,
  and its prompts and replies are posted to the server. Other people's turns are copied
  back into it.
- A shared folder's lease never gets the members' secrets or a gateway of its own, since
  either would act for several people at once. Its tools run on the computer of the
  person whose turn it is.
- Changing the share shuts a person out at once and ends the turn they are waiting on.
  Losing access through a group takes effect on their next frame. Incognito and temporary chats are
  never shared.

## 6. What changes in core Kiro Crew

| Area | Change | Active when |
|---|---|---|
| `kiro_crew.kirocrew_server` | The server, runner and scaler | Only from their own commands |
| `kiro_crew.connected_servers`, `dashboard/handlers/connected_server*.py` | The client and its owner-only routes | A server is connected |
| `coder/session_launch.py`, `acp/remote_engine.py` | Two providers, `connected_server_pool` and `connected_server_folder`, and the pipe that replaces a local harness | A chat is placed on one |
| `dashboard/handlers/runner_host.py` | Lets a session host hand a conversation to the gateway in its lease | Internal secret only |
| MCP | `runner_targets`, `runner_run`, `server_secrets`; `fork_sandbox` on `session_create` | Session Environments on; `fork_sandbox` needs a cloud sandbox |
| MCP inside a lease | `computer_tools_list` and `computer_tool_call`, which reach the tools on the person's computer | Only in a lease's gateway |
| `instances/` | A lease's gateway is listed as a remote crew, reached through the server (`runner_tunnel.py`) | A chat runs on a runner |
| Sub-agent admission | A sub-agent that needs more memory than the machine has is refused at once, not queued | **Always** |
| Harness sign-in | A failed sign-in names the harness and offers to sign in from the chat (`sign_in_row.py`, `/api/harness-keys`, `/api/harness-remote-login`) | **Always** |
| Website | The provider's settings, the run-location picker, sharing, and a separate portal entry | A server is connected; the portal ships apart |

Smaller edits are in `acp/kas_endpoints.py`, `crew_log/resolve.py` and the CLI. The
client is behind Session Environments' existing switches: the `KIROCREW_DEV_MODE`
developer flag and its Feature Preview. An LTS build ignores that flag, so it cannot
reach any of it.

**Size.** The server and client packages are about 41,000 lines of Python with about
23,000 lines of tests, and the portal is about 9,000 lines of TypeScript, tests included. That is a
large addition for one feature, and it is the reason for open question 1.

### 6.1 Relation to other RFCs

| RFC | Relation |
|---|---|
| [rfc-per-person-execution](rfc-per-person-execution.md) | Separates people on one shared host by OS account. This RFC separates them by lease across many hosts. Neither depends on the other. |
| [rfc-hybrid-remote-execution](rfc-hybrid-remote-execution.md) | Asks how work leaves a local session and who owns memory then. This RFC follows its recommendations: placement is explicit, the remote side has its own memory, and nothing falls back to local silently. |
| [rfc-conductor-remote-dispatch](rfc-conductor-remote-dispatch.md) | Sends workers to a connected crew, which is a whole Crew with its own owner. A runner has none. |
| [rfc-remote-instance-on-fargate](rfc-remote-instance-on-fargate.md), [rfc-remote-instance-on-microvm](rfc-remote-instance-on-microvm.md) | Host one person's whole Crew in the cloud. A runner hosts a chat's agent and no Crew. |
| `rfc-harness-profiles` (upstream, accepted 2026-12-22) | Uses "harness profile" for a second sign-in of a harness on one machine. The reference code uses the same name for a member's shared sign-ins (`harness_profiles.py`) and has to be renamed. |
| [rfc-kiro-crew-drops-kiro-cli](rfc-kiro-crew-drops-kiro-cli.md) | Removes the Kiro CLI. A runner starts Kiro on Kiro Crew's own pinned engine (`sandboxes/lease_kas_engine.py`): the one in the lease's image, or the runner's own, downloaded if missing. |

## 7. Backward compatibility

Additive. No existing command, config key or provider changes meaning, and a gateway with
no connected server runs none of the client. Two changes reach every gateway, with or
without a server (§6): a sub-agent that can never fit in the machine's memory is refused
instead of waiting, and a failed agent sign-in can be repaired from the chat, with a wider
match for Claude Code's signed-out message. Either can be split out and reviewed alone.

A server and its clients can be different versions, so the session channel and the lease
API become a contract from the first release that ships them. Runners and lease images are
part of it: one too old to keep sign-ins on the server is refused (§5.7). The server's database
starts as one schema with no upgrade steps. Any other schema number is refused.

## 8. Security considerations

The boundaries this design adds, and what each party is trusted with:

| Party | Can | Cannot |
|---|---|---|
| Server operator | Read shared transcripts, snapshots, borrowed commands with their output, and the traffic of runner chats, model requests included; use members' sealed sign-ins and secrets, since the server holds the key; run work on connected desktops | Reach a person's own Crew or memory, except what an agent can reach on a connected desktop |
| Runner host | See everything in the leases it runs, with any sign-in or secret sent there; spend an account through a grant while it is valid | See other runners' leases, or act as a member |
| Member | Use what their groups allow | Open another member's lease |
| Agent in a lease | Read its workspace and the secrets given to it, and a sign-in only where the harness needs it as environment (§5.7) | From a container: reach the member token or another lease. A `process` lease has only the runner's OS user as its boundary |

**The widest grant is the desktop.** A desktop lease runs as the person, so a
compromised server could reach whatever that person's agent sandbox lets an agent reach
on that computer.

**The gate does not see everything on a runner.** Kiro Crew's gate sees what a harness
asks about and every Kiro Crew tool call. It does not see a tool a harness runs without
asking, and the gateway's OS sandbox is not there. The lease is the hard boundary.

**At rest.** Tokens and session ids are stored as SHA-256 only. Sign-ins, secrets,
provider keys and snapshot keys are sealed with AES-256-GCM (`secret_box.py`) under a key
kept beside the database.

**Data that crosses.** Prompts, replies, tool output and model requests of a runner chat pass
through the server. They are stored in the lease folder on the runner. The server stores them
for shared folders and chats, and inside encrypted snapshots. It also keeps `runner_run`
commands with the end of their output (§2.3).

**Client routes** are refused to Shared Crew teammates on every transport, because the
stored token acts as the owner.

**Audit.** Every change to access, placement, runners, leases, shares and secrets is a row
that names who made it. Stored secrets are never in it. The first 200 characters of each
borrowed command are, so a secret typed into a command would be recorded.

## 9. What has been tested, and what is not built

### 9.1 Evidence

"Stand-in agent" means a scripted ACP program in place of a real harness. In the runs on
`f2ead43aac` below it kept its conversation in a workspace file, and a test script drove
the gateway's session relay code in place of the app. Those runs show that the files come
back, not that a real harness picks up its own conversation.

| Part | Evidence so far |
|---|---|
| Whole flow: connect, run, share, reconnect, end | Real server, runners and two desktop gateways driven through a browser, with a stand-in agent. `test_kirocrew_server_journeys.py` and `kirocrew-server.spec.ts` repeat connecting, a chat on a runner, sharing it, and suspend and resume, with real processes and a stand-in sandbox service |
| Agent keeps working while the client is gone | Same setup: the same harness process finished its turn and the client caught up |
| Real harness: Claude Code | A chat has answered from a SPACE sandbox on a real account |
| Real harness: Kiro | Kiro Crew's own engine starts and asks for a sign-in without a key, and finished a turn in a Docker lease with a stand-in provider. **Not tested** with a valid key |
| Other harnesses | No recorded run on a real account |
| Container leases, secrets, tools on the runner | Real Docker, stand-in agent |
| Nested containers | One run in Docker |
| Suspend and resume | Real SPACE on Kubernetes, stand-in agent, including a 5-minute server stop. Run again on `f2ead43aac`: an idle chat saved its files, paused, and replied from the same sandbox 3 minutes later |
| Copies of a cloud sandbox | Real SPACE, stand-in agent, 11 of 11 checks; a copy was ready in 12 s |
| Resuming after the sandbox service itself restarts | Failed on real SPACE and was fixed. Run again on `f2ead43aac`: a suspended chat was running in its own sandbox 25 s after it was resumed, with its files (stand-in agent). SPACE still held the paused sandbox locally in that run, so the slow restore from storage that got stuck before did not happen. The retry for that case has **automated tests only** |
| Hosted E2B | **Not tested.** Only a loopback stand-in of its API |
| ECS, EC2 and EKS templates, and the scaler | Linted and validated only. **Never deployed** |
| Files lost at the default limits (§2.3) | Reproduced with a simulated clock: the lease ended after 92 minutes and its folder was deleted |
| Sign-ins kept out of the lease (§5.7) | Real Claude Code, Kiro engine and DeepSeek in a Docker lease, with a made-up credential and a stand-in provider. Each finished a turn, and a second process in the container found the credential in no process or file. **Not tested** in a cloud sandbox or against a real provider |
| Snapshots | Real server and runner processes: a failed upload kept the files, and a chat whose sandbox was purged came back from its snapshot, with a stand-in sandbox service. On real SPACE at `f2ead43aac`, a suspended chat whose sandbox was deleted came back in a new one with its files from the snapshot (stand-in agent). **Not tested** on hosted E2B |
| Desktops | Real server and desktop runner on Linux. **Not tested** on macOS or Windows; Windows has no OS sandbox, so there only the environment is scrubbed |
| macOS runners | **Not tested.** A Linux runner that reported macOS facts |
| OIDC and SAML | Automated tests only, no recorded run against a real identity provider |
| Load | **Not measured.** No figure for runners or people per server |

### 9.2 Not built

- Several server processes, or a database other than SQLite. Long polls, session
  channels and sign-in state live in one process, so its restart drops connections,
  which then redial.
- Snapshot storage outside the server's disk.
- CPU, memory, disk or network limits per lease.
- Moving files between runners.
- Copying a sandbox while the person's computer is off.
- Reading or writing the person's memory from a runner chat while their computer is
  off.
- Answering a Kiro or DeepSeek chat's permission requests while the person's computer is off.
  The agent waits at the request (§5.6).
- Keeping an unread result longer than a read one (§2.3).
- A time limit on shared transcripts, and on the output of borrowed commands.
- Ending a lease when its chat is closed: it lasts until its idle time and hold run
  out. Deleting the chat for good does end it, unless other work still uses it.
- Keeping a Strands sign-in, or one with extra variables or its own address, on the server.
  Such an agent cannot run in a shared folder (§5.7).

## 10. Alternatives considered

- **Keep the engine on the gateway and add pools to Session Environments.** The smallest
  change, and it keeps memory, approvals and the tool gate where they are. Prototyped, and
  rejected as the end state: it shares machines within one gateway, but chats still stop
  with that gateway, and people with their own gateways cannot share a pool.
- **Host each person's Crew on the server.** Also prototyped. Rejected: it needs a relay,
  wildcard DNS, hosted credentials and one always-on sandbox per Crew, to provide what a
  person's own Crew plus borrowed compute already covers.
- **Use one remote crew per team.** Works today, keeps agents running with laptops closed,
  and stays the right answer for one shared Crew. Not enough here: it shares agents, memory
  and settings along with the compute, and offers no placement or limits.
- **Runners that dial each gateway directly, with no server.** Rejected: each runner would
  need every person's address and token, nobody could apply limits across people, and a
  runner would lose its only contact when a laptop sleeps.
- **Let people pick pools directly.** Rejected: a pool holding Linux and Mac machines could
  give a chat either, and pool names describe infrastructure, not what a person needs.
  Compute groups answer both.
- **End idle cloud chats instead of suspending them.** Simpler. Rejected because a person
  who returns after lunch finds their files gone.
- **Ship it as an app.** Tenet 8 prefers that, and the portal and settings could be one. The
  launch path, the approval route and the lease's gateway sit on the trust boundary, and
  there is no App Kit seam for replacing where a harness runs.

## 11. Migration plan

There is nothing to migrate. Each phase is independently reviewable and ships with its
spec, and later ones can be dropped. Large phases will need several PRs. Exit criteria are
written as assertions someone else can check.

| Phase | Ships | Exit criteria |
|---|---|---|
| 1. Server and sign-in | Members, OIDC, local accounts, first start, client connect, audit | A gateway connects with PKCE; a wrong verifier spends the code; a disabled member's token stops at once; a gateway with no server imports no server code |
| 2. Runners and leases | Registration, placement, the lease lifecycle, isolation, purge, `runner_targets` and `runner_run` | Two members' leases on one Docker runner cannot read each other's files; ending one leaves no container or folder; a restart of the server loses no lease |
| 3. Chats on a runner | Session host and channel, the provider, shared sign-ins, approvals | With a real harness, a turn finishes with the gateway stopped and is shown when it returns |
| 4. Tools with the computer off | The lease's gateway, policy files, member secrets | With the gateway stopped, a chat opens a session and a denied command is still refused |
| 5. Pools at scale | Enrollment tokens, compute groups, scaling, retirement, snapshots, metrics, deploy templates | An ECS or EC2 pool scales from zero for a lease and back, never removing a runner with a lease |
| 6. Cloud sandboxes | Sandbox pools, suspend and resume, copies | On hosted E2B and on SPACE: run, suspend, resume with files, copy, end, and no sandbox left |
| 7. Desktops | The person's computer as their own runner | Another member's lease is never placed there; the switch removes it |
| 8. Sharing | Shared folders and chats, transcripts | A second person continues a shared chat on their own sign-in; a removed person's next message is refused |
| 9. Portal and SAML | The web portal, SAML 2.0 | An administrator sets up a pool and shares it from the portal, and a member who is not one is refused there and by the API; a replayed assertion is refused |

Phases 1 to 3 are the smallest useful set. 4 and 5 build on 3, 6 on 5, 7 on 3, and 8 on 3.
Phase 9 needs only 1.

## 12. Open questions

1. **Where should the server live?** Either in this package, as built, so both ends of the
   session contract move together; or as a separate distribution from this repository, so a
   gateway install does not carry it. Recommended: a separate distribution, with the client
   and the contract in core.
2. **Is running the agent on the runner acceptable**, as the one exception to "a session
   environment is a disposable worker" (§5.1)? Phases 3, 4, 6 and 8 depend on the answer.
3. **May the server hold a cloud sandbox key** (§5.9), or should a separate scaler hold it?
   Recommended: the server, for this one setting.
4. **Should desktops be on by default** (§5.10)? Recommended: ask when a server is
   connected, since the grant is wide and the person is already making a choice.
5. **Is running the lease's gateway with `sandbox_allow_unsandboxed_exec` acceptable** when
   the lease is a container (§5.6)? What about a `process` lease on a one-lease runner?
6. **Should sharing say that prompts and replies go to the server** before the first post, or
   is choosing *Share* enough? Recommended: say it.
7. **How long should data live by default** (§2.3)? Snapshots are on by default for cloud
   sandbox pools and off for other runner pools. Recommended: keep the first, and give
   shared transcripts an administrator-set limit. Whether other runner pools should also save
   by default, so that work finished overnight survives to the next day, is open.
8. **Is adding sign-ins on the server the right way to keep them from agents** (§5.7)?
   Recommended: yes. It protects shared folders and cloud sandboxes alike, at the cost of
   model traffic passing through the server. One container per person was the alternative. It
   separates people but still shows each agent its own sign-in, and needs a second way to
   share the files. Strands is not covered yet, so it cannot run in shared folders.
