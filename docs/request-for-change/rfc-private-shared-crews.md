---
title: Private Shared Crews -- a self-hosted server that signs an organization's people in and lends their desktop Kiro Crew its compute
status: draft
author: kyonz
created: 2026-12-20
last-audited: 2026-12-21
audited-at: 26050b3a1f
doc-pr: null
implementation-prs: []
tracking-issues: []
supersedes: []
superseded-by: []
---

# RFC: Private Shared Crews

- Status: `draft`. Acceptance requested from a maintainer. Nothing of it is on
  upstream main at `cb92d48181`. A reference implementation is on a fork
  (`trev-null/KiroCrew`), read for this revision at `26050b3a1f`, and described
  in full by its spec, [private-crews](../system-specs/modules/private-crews.md),
  which would land with Phase 1.
- Upstream code read at `cb92d48181`. The fork's code is cited by module.
- Child document: [rfc-private-crews-runner-pools.md](rfc-private-crews-runner-pools.md)
  says how the server's compute works (pools, compute groups, leases, cleanup,
  cloud sandboxes, desktops). It depends on this one.

**Revision of 2026-12-21.** The first draft (2026-12-20) proposed a server that
hosted a whole Kiro Crew per person or team on its runners, relayed its
dashboard under a wildcard domain and ran turns on a `run_as` identity. The
fork's owner withdrew all of that the same day, and this document now proposes
the server as the fork built it since (fork PRs #16 to #44):

- **The server hosts no Crew.** Every Crew is a person's own desktop (or
  self-run) gateway. The server signs people in, lends their gateway its
  compute, and keeps what several people share (folders and their transcripts).
  Multiplayer lives in the desktop client. What an upgraded server keeps of the
  hosting is in section 11.
- **The client side is a Session Environments provider.** A person connects a
  server in Settings > Session Environments > Provider > *Kiro Crew Server*,
  beside Coder, Sprites and boxd, not in a tab of its own. The remote profiles
  and environment groups an earlier fork build had are gone.
- **Sign-ins are shared from the desktop.** No harness profile is built or typed
  per server: one *Share my agent sign-ins* switch sends what Settings > Agent
  Harness already holds, and Claude Code can be shared with its account
  sign-in (`claude setup-token`) instead of an API key. A chat whose shared
  sign-in expires asks the person to sign in again in place and re-shares it.
- **People are given compute groups, not pools.** An admin shares named
  groups (a *Default* group of all compute to start), split by OS and
  architecture with an *Any OS* choice placed on free capacity, each with a cap
  on how long an idle runner stays with a person.
- **Two new kinds of compute.** A person's own desktop can run their own work
  (on by default, a switch per server), and a pool can start its runners as E2B
  cloud sandboxes. The second reverses this document's earlier rule that the
  server holds no compute credential, for that one opt-in setting (section 7.4).
- **Branding is gone from the server**, and so is the portal's agent sign-ins
  card: the portal's landing page is a *Home* for the person, not a machines
  dashboard.

## 1. Summary

Shared Crew lets several people who can already reach one Crew work in it
together. It does not decide who may reach it, and it gives a team no shared
compute: each Crew's chats run where that Crew runs. An organization that wants
its people's agents to run on machines it controls, signed in with its own
identity provider, with folders several people work in and an audit trail of
who did what, has no way to get that today.

This RFC proposes **Private Shared Crews**: a server an organization runs
itself (`kirocrew private-crews serve`) for desktop Kiro Crew clients.

- **Identity.** People sign in with the organization's OpenID Connect or SAML 2.0
  identity provider, or a local account an admin creates. The server is the only
  authority on who is a member.
- **Connecting a client.** A person's gateway gets a member API token through an
  authorization code with PKCE, approved on the server's own page, and keeps it
  in its vault.
- **Compute.** Machines the organization deploys register as runners in runner
  pools; an admin shares pools as named compute groups; a pool may also start
  its runners as cloud sandboxes, and a person's own desktop may run that
  person's own work. A chat placed there runs its harness on the runner, so it
  keeps going while the person's computer is offline. Detail in the child RFC.
- **Shared folders.** A person shares a folder or a chat from its right-click
  menu. The people it is shared with see it in their sessions list, read what
  was done (turns run on a desktop are mirrored to the server) and continue it
  on the folder's runner.
- **Administration.** Members, runners, pools, groups, metrics, the audit log,
  settings, first boot and local accounts, through a JSON API and, with
  `hosted_ui` on, the server's own portal.

## 2. Motivation

### 2.1 Current state

Verified at `cb92d48181`:

- Shared Crew admits whoever the network admits: Tailscale, the AWS SSM invite,
  or the Kiro relay's access token (`shared-crew.md` section 1).
- Session Environments places a chat's tools on a machine the person names
  (Coder, Sprites, boxd, a connected computer), signed in with that person's
  own credentials for that provider. Nothing lets an organization offer its
  people a shared catalogue of machines, decide who may use which, or see what
  runs where.
- A chat's agent runs in the gateway process. When the person's computer
  sleeps, every chat stops.
- [rfc-runner-pools](rfc-runner-pools.md) proposed pools inside one gateway; a
  pool there cannot be shared by several people's gateways.

### 2.2 What people asked for

An enterprise wants three things: sign-in with its own identity provider; agent
work that runs on its own machines (and keeps running when a laptop closes);
and a way to hand work to a colleague, with a record of who did what. It wants
that without running a tailnet for every employee, without routing traffic
through a relay it does not operate, and without making people copy API keys
around.

## 3. Goals

1. An organization runs one server and signs its people in with OIDC, SAML or
   local accounts.
2. A person connects their desktop Kiro Crew to the server in a few clicks,
   from the same place they pick any session environment.
3. A chat can run its agent on the organization's compute, with any harness,
   signed in with the person's own sign-ins, and keeps running while their
   computer is offline.
4. Admins decide who may use which compute by sharing named groups; people pick
   by what they need (an OS, an architecture, or anything free).
5. A person can share a folder or a chat with colleagues, who can read what
   happened and continue it.
6. The server never holds a model credential of its own. Whose account a chat
   runs on is the person's: their own sign-ins, which they share from their
   computer and can take back.
7. Nothing changes for a gateway that never connects a server.

## 4. Non-goals

- Hosting a Crew on the server, relaying a dashboard, or running turns on an
  owner's or a service account's identity (the first draft's design, withdrawn).
- Organization branding of the server or the clients connected to it.
- Billing or quotas per person beyond the pools' and groups' own limits.
- Running more than one server process per database (section 9).
- Any change to the Kiro relay or its control plane.

## 5. Terminology

| Term | Meaning |
|---|---|
| Server | The Private Shared Crews process, `kirocrew private-crews serve`. |
| Member | A person the server knows, keyed by `(provider id, issuer, subject)`. |
| Client | A person's own Kiro Crew gateway (desktop app, a browser on it, a phone on a remote gateway) connected to the server with a member API token. |
| Runner | A machine (or container, or cloud sandbox) running `kirocrew private-crews runner`, registered with the server. |
| Runner pool | An admin's group of runners with shared settings (hold, idle, snapshots, cleanup, autoscaling, cloud sandboxes). |
| Compute group | What an admin shares with people: a name over one or more pools, optionally split by OS and architecture. |
| Lease | One runner's slot for one piece of work: a chat's `workspace` or a thread's borrowed `aux` runner. |
| Desktop | A member's own connected client registered as a runner that serves only that member's leases. |
| Shared folder | A named, long-lived workspace lease that its owner shares with people and groups, with per-session transcripts on the server. |
| Portal | The server's own web pages, shown only while `hosted_ui` is on. |

## 6. Design: the server

The spec, [private-crews](../system-specs/modules/private-crews.md), is the full
contract. This section names the decisions a reviewer needs to judge.

### 6.1 One package, one command, nothing on a gateway that does not connect

Everything server side lives under `kiro_crew.private_crews` and runs only from
`kirocrew private-crews serve`, `runner` and `scaler`. A gateway imports none of
it. The client side is `kiro_crew.private_servers` plus its dashboard handlers
(`dashboard/handlers/private_server*.py`), and everything in it acts only for a
server the machine's owner connected.

### 6.2 Members and sign-in

- A member is keyed by provider, issuer and subject; their id is `m-` plus base32
  of a SHA-256 over that key (`ids.member_id_for`): stable, opaque, never an email.
  Provider ids `local` and `dev` are reserved so two namespaces never mint the
  same member.
- OIDC (`oidc.py`), SAML 2.0 (`saml.py`, `web_auth_saml.py`) and local accounts
  with scrypt-hashed passwords (`passwords.py`, `web_auth_local.py`).
- An email is matched only when the identity provider verified it, so nobody can
  claim a colleague's address before the colleague first signs in.
- A group is always `<provider>:<group>`, so two providers' `eng` groups never
  merge.
- First boot prints a one-time setup code; the first person to use it creates
  the first admin (`setup.py`). Everything but the bootstrap keys in
  `server.json` is edited in the portal and kept in the database
  (`settings.py`); secrets typed there are sealed with AES-256-GCM
  (`secret_box.py`). A web sign-in lasts until sign-out by default, or a number
  of hours an admin sets.
- The server has no branding: no product name, colour, logo or mascot. A
  `server.json` or saved section that still holds `branding` loads with a
  warning and is ignored.

### 6.3 Connecting a client

A gateway gets a member API token with an authorization code and PKCE (`S256`
only, `connect.py`): the person approves the client on the server's own page,
which says what it grants (see the compute they may use, and lease runners as
them), and the token is named after the client, carries its platform, and is
revocable. A loopback redirect serves the desktop app; a paste-a-code redirect
serves a gateway on another machine or a phone; any other redirect must be
listed in `server.json` before anyone signs in. The gateway keeps the token in
its vault (`private-server.<id>`) and only `{url, name}` in `config.json`.

### 6.4 The portal

The portal is built from the dashboard's own components and styles
(`website/src/privateCrews/`), a second Vite entry the gateway's bundle does
not include. A signed-in person lands on *Home*: how to connect a desktop, what
runs for them now (with Release, Resume and End), their shared folders, their
connected desktops, and the compute they may use. It shows no agent sign-ins
and has no form to type one: sign-ins come only from the desktop (6.6).
Admins get *Runners* (shared compute groups, static runners, pools, adding
runners with copyable deploy templates, cloud sandboxes), *Members*,
*Monitoring*, the audit log and settings. With `hosted_ui` off the server serves
the same JSON API, sign-in and connect pages and no portal page.

## 7. Design: the client

### 7.1 A Session Environments provider

Settings > Session Environments > Provider offers *Kiro Crew Server* as a fourth
choice beside Coder, Sprites and boxd, behind Session Environments' own
developer flag and Feature Preview (runner pools have no preview of their own).
Choosing it shows one card per connected server, named by its address with
who is signed in under it, and *Connect a server*, all in place, never in a
modal (`RemoteServerEnvironments.tsx`). There is no profile to build: a card
carries the compute the server lends, *Share my agent sign-ins*, *Run my work
on this computer*, and *Release a runner after work stops*.

The server's choices (`ps-<server>_g-<group>[-<kind>]`, and each shared folder)
appear where a person picks where a chat runs. A chat placed on one takes a
`workspace` lease, and the runner hosts its harness over ACP on the lease's
session channel, so the gateway's harness process is a pipe to it. Because the
harness is the runner's, any harness works (Claude Code included), not only
KAS. While no runner takes the lease, the chat says why in words (no runner
online, its place in line, a runner coming up) and names the pool and server,
never an id; a start the runner cannot serve fails with its reason instead of
hanging. A chat keeps its lease across its messages, so its folder on the
runner stays with it.

### 7.2 A thread borrows a runner

The `runner_targets` and `runner_run` MCP tools let a chat's agent list the
compute the person may use and borrow a matching runner for one step (a macOS
build from a Linux thread, say), sending named files and bringing named paths
back. A borrow is labelled for its chat, taken back on the next call while its
hold lasts, and ended in the background when the thread finishes, so a done
thread holds no runner.

### 7.3 Sign-ins shared from the desktop

Each member keeps, per harness, the environment variables that sign it in on
the server (`harness_profiles`, sealed per member and harness, never answered
back). People never type them there: the client's switch sends what Settings >
Agent Harness keeps for each harness and this computer's vault value of each
name the harness declares (`server_credential_env`); off deletes them all;
*Sync* sends them again. The server adds the sender's sign-in only to the
harness frames that start or prompt a session on that sender's lease.

Claude Code can be shared without an API key: Settings > Agent Harness runs its
account sign-in for remote servers (`claude setup-token`) in a pseudo-terminal
on this computer and keeps the one-year token in the vault as
`CLAUDE_CODE_OAUTH_TOKEN`. Kiro has no such token (kiro-cli's device login stays
on the machine that ran it), so a runner signs Kiro in with `KIRO_API_KEY`.

When a harness on a runner is signed out (the shared token expired or was
revoked), the turn's row names the server and the chat shows an inline *Sign in
again* card: the remote sign-in where the harness has one, and the new sign-in
is shared with that server as soon as it lands. It never latches this
computer's own Kiro sign-in as signed out.

### 7.4 Compute the person and the admin add

- **This computer runs my work.** For each connected server, unless the person
  turns it off on the server's card, the gateway registers this computer on the
  server's *Desktops* pool and runs the runner agent in-process, with `process`
  isolation, for that person's own leases only. An orchestrator can then send a
  thread or a step to the person's own machine (their tools, OS and files)
  beside the organization's runners. `runner_run` never picks the desktops'
  pool unless the call names it.
- **Cloud sandbox pools.** An admin can point a pool at E2B (or a service
  speaking its API), and the server starts the pool's runners as sandboxes on
  demand, one lease each, killed when it ends.

  *Decision, 2026-12-21 (the fork's owner, on fork PR #43).* The first draft held
  that the server never holds a compute credential and provisions nothing,
  because it made the server a cloud provisioner; the Kubernetes and E2B sandbox
  backends were removed for that reason. That rule is relaxed for this one
  setting: an admin may store an E2B API key on a pool, and the server, not a
  separately deployed scaler, starts and kills that pool's sandboxes, because the
  point of E2B is having no infrastructure to run. The key is sealed like the
  identity provider secrets an admin already types into the portal
  (`secret_box`, context `pool-cloud-key:<pool id>`), write-only, and never
  leaves the server; a sandbox gets only a one-use enrollment token. Every other
  pool still gets its runners from machines the organization deploys, and a
  server with no cloud setting holds no compute credential.

### 7.5 Sharing a folder or a chat

A sidebar folder or a chat is shared from its own right-click (or ⋯) *Share*:
people by email, and the server only when the person is signed in to more than
one. Sharing makes a shared folder on the first non-desktop place the person
may use and links it on this computer (`private_servers/sharing.py`,
`shares.py`). Nothing moves: the chats keep running where they ran, and after
each turn the client posts its prompt and reply to the folder session's
transcript on the server as `ran: local` (`private_servers/mirror.py`), first
backfilling the rows the chat already holds. Incognito and temporary chats are
never shared or posted. Stop sharing deletes the shared folder on the server.

The people it is shared with find it in the sidebar's sessions list.
Opening a session starts a chat on the folder's runner, copies what others
posted into it, and the chat's first prompt there carries the turns run on a
computer since the runner's last, so the agent continues the conversation; its
own turns are posted as `ran: runner`. Every sender's turns run on their own
shared sign-in. Not yet: a chat on its sharer's computer does not read the
turns others ran on the runner.

## 8. What changes in core Kiro Crew

Measured at `26050b3a1f` against `cb92d48181`. Every item is inert until the
machine's owner connects a server.

| Area | Change | Gate |
|---|---|---|
| `private_servers/` | Client, vault store, connect flows, pool and folder choices, the runner session relay, `runner_run`, sign-in sharing, the remote sign-in, the desktop runner, idle release, sharing and the transcript mirror. | A connected server. |
| `dashboard/handlers/private_server*.py`, `private_servers.py` | The owner's routes; every one is in `teammate_access.PRIVATE_SERVER_PATH_PREFIXES`, refused to a teammate on any transport, since the stored token acts as the owner. | Owner only. |
| `coder/session_launch.py`, `acp/runtime_remote_engine.py` | Providers `private_server_pool` and `private_server_folder`; a chat on one goes to the runtime arm with any harness. | Session Environments on. |
| `dashboard/chat_turn/sign_in_row.py`, `pages/chat/HarnessSignInAgain.tsx` | A signed-out harness row names its server and signs in again in place. | A turn that ends signed out. |
| `dashboard/handlers/harness_remote_login.py` | The account sign-in for remote servers (`claude setup-token`) and its vault entry. | A harness declaring `remote_login_*`. |
| `website/src/components/ShareDialog.tsx`, `chat-sidebar/sharedRows.ts` | Share from the right-click menu; what others shared, in the sessions list. | A connected server. |
| `mcp` | `runner_targets`, `runner_run`, stateless. | Session Environments on and a connected server. |
| `cli_private_crews.py` | The `private-crews` command group (serve, runner, scaler, admin). | A command; not LLM-facing, so no MCP tool. |

## 9. Capacity

The server is a control plane: a chat's work runs on the runners, and the
server carries runner long polls, lease decisions, session channels spliced
between two WebSockets, transfers and snapshots. No load harness ships for it,
and this document publishes no figure; the spec's section 9 says where the load
comes from and what keeps one asyncio process responsive. The store is one
SQLite file, so one server process per database is the supported shape; the
lease sweep and the cloud sandbox loop each run only on the holder of their
leader lease, so a restart's overlap does neither twice.

## 10. Security considerations

- **No model credential of the server's own.** A member's harness sign-ins are
  sealed, bound to that member and harness, never answered back, set only from
  that member's own client, and handed only to the session host of that
  member's own lease (or a shared folder's lease, for that member's own turns).
- **One compute credential, opt-in.** A cloud sandbox pool's provider key is the
  only compute credential the server can hold (7.4): sealed, write-only, used
  only by the leader's loop. A sandbox serves one lease, gets a one-use
  enrollment token in its environment only, is killed on the pass after its
  lease ends, and has a 600 s provider timeout extended only while wanted, so a
  stopped server leaves nothing running.
- **Leases leave nothing behind.** When a lease ends for good the runner purges
  every container, volume and file of it, and an autoscaled pool's runner is
  retired so the next lease gets a fresh machine (both on by default, per pool).
  A runner that comes back after its lease failed clears the folder it kept.
- **A desktop is its owner's.** Only its owner's leases reach it; a shared folder
  may not live there; the person turns it off per server.
- **A lease opens for the gateway that asked for it.** Commands, files, streams
  and chats on a lease take the secret it was handed out with, beside its owner's
  member token; a shared folder's lease follows the folder's shares.
- **Secrets at rest.** API, runner, registration, enrollment, scale and metrics
  tokens and session ids are stored as SHA-256 only. Snapshot keys are sealed and
  travel only in the claimed work item that needs them.
- **Browser.** `__Host-` cookies; `Origin` and CSRF on every write; the SAML ACS
  is the one deliberate cross-site POST.
- **Client.** The stored member token acts on the server as the machine's owner,
  so every client route is owner-only on every transport.
- **Audit.** Every decision that changes access or placement (sign-in, role,
  status, token, runner, pool, group, lease, folder, share, cloud setting) is an
  audit row naming the acting member.

## 11. What an upgraded server keeps of the hosting

The first draft's hosted Crews (a sandbox per Crew, the relay server side and
its Crew-host API, the owner binding, Crew shares, sandbox profiles and the
reconciler, `run_as`, `join`, the in-Crew Crew switcher and the load-test
figures) were withdrawn. A server upgraded from a build that had them starts:
`crew_domain`, `region`, `sandboxes`, `limits`, `run_as` and `branding` load
with a warning and are ignored, the first schema step still creates the old
tables and nothing reads them, and the audit page still words the `crew.*` and
`share.*` actions an older server wrote. The server serves only its public
host (any other `Host` is 421), publishes no key set and mints no relay token.

## 12. Migration plan

Each phase is one PR, independently shippable and independently abandonable.

| Phase | Ships | Exit criteria |
|---|---|---|
| 0 | This document and its index row. | Accepted, or the open questions answered. |
| 1 | Server core: store, members, OIDC and local sign-in, first boot, settings, audit, the spec. | A local account and an OIDC test provider sign in; a disabled member's token stops at once; with no server connected, the gateway's import graph contains no `private_crews` module (test). |
| 2 | Connecting clients (6.3) and the *Kiro Crew Server* provider shell (7.1). | A desktop gateway gets a token with PKCE; a wrong verifier spends the code; a teammate is refused every client route. |
| 3 | Runners, pools, leases and chats on a runner, per [rfc-private-crews-runner-pools](rfc-private-crews-runner-pools.md) Phases 1 to 3. | That document's exit criteria. |
| 4 | Sign-ins shared from the desktop, the remote Claude Code sign-in, and signing in again from a chat (7.3). | A Claude Code chat on a runner runs on the shared setup-token; a revoked token yields the inline card, and a new sign-in reaches the server without a visit to Settings. |
| 5 | Compute groups, desktops and cloud sandbox pools, per the child document's Phases 4 and 5. | That document's exit criteria. |
| 6 | Shared folders, right-click sharing and the transcript mirror (7.5). | A chat shared from its menu shows in a colleague's sessions list with its turns; the colleague's next prompt on the runner carries them. |
| 7 | SAML 2.0. | Sign-in against a test IdP; a replayed assertion is refused; a `local` provider id is refused. |
| 8 | The portal (6.4). | The portal renders from the dashboard's components (shared i18n catalog, theme tokens); `hosted_ui: false` serves no page and the same API. |

Phase 1 comes first; 2 depends on 1; 3 on 2; 4, 5 and 6 on 3; 7 and 8 on 1.

## 13. Open questions

1. **Where does the server ship?** In the core package as `kiro_crew.private_crews`
   (the fork's shape), or as a separate distribution built from this repository?
   Core keeps the runner and session-host contracts on both sides in one
   version; a separate distribution keeps the server code out of every gateway
   install. The client half (`private_servers`) stays in core either way.
2. **The E2B exception.** Is an opt-in, admin-only, sealed provider key on a pool
   an acceptable exception to "the server holds no compute credential" (7.4), or
   should cloud sandboxes be started by a separately deployed scaler holding the
   key, as ECS and EC2 Auto Scaling pools are?
3. **Desktops on by default.** A connected server may place its person's own
   work on their computer unless they switch it off. The person connected the
   server themselves, and only their own leases reach it; is on-by-default the
   right call upstream?
4. **Transcripts on the server.** Sharing a chat that runs on a desktop posts its
   prompts and replies to the server for the people it is shared with. Should the
   share dialog say so in words before the first post, or is sharing itself the
   consent?

## 14. Alternatives considered

- **Host each person's Crew on the server.** The first draft. Withdrawn: it was
  most of the server's code and threat surface (a relay, crew keys, key sets,
  `run_as` credentials, sandbox orchestration, wildcard DNS and certificates) for
  a product the owner chose not to offer; a person's own desktop Crew with the
  server's compute covers the need.
- **Per-server remote profiles of harness keys.** An earlier fork build had a
  person build a profile per server and type each harness key again. Replaced by
  sharing the sign-ins the desktop already holds (7.3).
- **Pools shared as themselves.** Members picked "Static runners" or "Build", and
  one pool with Linux and Mac runners could land a chat on either. Replaced by
  compute groups split by OS and architecture.
- **Tailscale for every member, or team Crews on the Kiro relay.** Both work for
  reaching a Crew; neither gives an organization shared compute, groups or an
  audit trail.
- **The server provisions compute from cloud APIs generally.** Built first
  (Kubernetes Pods and E2B sandboxes per hosted Crew), then removed; only the
  pool-level E2B setting came back, as an explicit exception (7.4).

## 15. Testing and verification

The fork carries the `test/test_private_crews_*.py` modules (the store, sign-in,
connect, pools, leases, compute groups, cleanup, cloud sandboxes against a
loopback stand-in of E2B's API, folders and transcripts, scale properties) and
the client's `test_private_server*` modules and Vitest suites. Each phase's PR
carries the tests for what it ships and a real-machine verification: a server
and a runner on a fresh host, a desktop connected, a chat run on the runner and
shared with a second member, then the host deleted.
