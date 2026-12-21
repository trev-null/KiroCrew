---
title: Private Shared Crews -- a self-hosted server for an organization's sign-in, sandboxes and shared Crews
status: draft
author: kyonz
created: 2026-12-20
last-audited: 2026-12-20
audited-at: cb92d48181
doc-pr: null
implementation-prs: []
tracking-issues: []
supersedes: []
superseded-by: []
---

# RFC: Private Shared Crews

**Hosting withdrawn.** Hosting Crews on the server was withdrawn in this release
(2026-12-21). The server no longer hosts or runs a Kiro Crew for anyone: it
serves desktop Kiro Crew clients only, with sign-in, members, branding, runner
registration, runner pools, harness profiles, the audit log, settings, first
boot, local accounts and the connect page. Multiplayer and shared folders live
in the desktop client, which talks to the server. Every part of this document
about a hosted Crew (the relay server side and the crew-host API, the owner
binding, shares, sandboxes, profiles and the reconciler, `run_as`, `join`, the
in-Crew Crew switcher and the load-test capacity figures) is kept below as
history and marked superseded; the server as built is
[private-crews](../system-specs/modules/private-crews.md), whose section 3 says
what an upgraded server keeps of it.

- Status: `draft`. Acceptance requested from a maintainer. Nothing of it is on
  main at `cb92d48181`. A reference implementation exists on a fork
  (`trev-null/KiroCrew` at `d22a597e6`); this document proposes how it would land
  upstream, in the phases of section 9, and asks the maintainers the questions in
  section 12 before any of it does.
- Upstream code read at `cb92d48181`. The fork's code is cited by symbol at
  `d22a597e6` and is described in full by its own spec,
  `docs/system-specs/modules/private-crews.md`, which would land with Phase 1.
- Child document: [rfc-private-crews-runner-pools.md](rfc-private-crews-runner-pools.md)
  changes how this server gets its compute. It depends on this one.

## 1. Summary

Shared Crew lets several people who can already reach one Crew work in it
together. It does not decide who may reach it: Tailscale, Session Manager or the
Kiro relay does ([shared-crew](../system-specs/modules/shared-crew.md) section 1).
An organization that cannot put its people on a tailnet, and cannot or will not
route its work through the Kiro relay, has no way to use Shared Crew at all.

This RFC proposes **Private Shared Crews**: a server an organization runs itself.

- **Identity.** People sign in with the organization's OpenID Connect or SAML 2.0
  identity provider, or a local account an admin creates. The server is the only
  authority on who is a member.
- **Relay.** The server speaks the Kiro relay protocol v1, server side. A Crew
  reaches it with the relay client Crew already ships (`kiro_crew.relay_client`),
  so a hosted Crew is an ordinary Crew on a different relay.
- **Sandboxes.** The server starts each Crew in a sandbox on a runner the
  organization registers. The server holds no cloud credential and provisions no
  compute itself.
- **Sharing.** A Crew is private to its owner until they share it with people or
  groups. Everyone it is shared with reaches it as a Shared Crew teammate, so
  presence, typing, attribution, fair admission and first-submit-wins are Shared
  Crew's own and unchanged.
- **Hosted Kiro.** With `hosted_ui` on, the server also serves a portal (sign in,
  list, launch, share and open Crews) built from the dashboard's own components.
  With it off, the server serves the same JSON API, relay and sign-in with no page,
  for an organization that brings the pieces into its own console
  ([rfc-crew-anywhere](rfc-crew-anywhere.md)).
- **Clients.** The desktop app, a dashboard in a browser and a phone can connect
  to the server with an authorization-code-with-PKCE flow and open its Crews.

## 2. Motivation

### 2.1 Current state

Verified at `cb92d48181`:

- Shared Crew admits whoever the network admits. "Tailscale is the only access
  authority" in Tailscale mode, and the AWS SSM invite is the credential on the
  Session Manager path (`shared-crew.md` section 1). A team Crew on the Kiro relay
  admits whoever the relay mints an access token for (`RelayTunnelProvider`,
  `is_team_crew` in `relay_client/provider.py`).
- The relay client leases its endpoint only from Kiro's control plane. No
  server other than Kiro's implements the relay's server side.
- `relay_client/access_token.py` verifies a relayed access token against the
  issuer's key set. Nothing in the Crew can tell a self-hosted issuer's owner from
  its teammates: every relayed person on a team Crew is a teammate.
- There is no way for an organization to start a Crew per person in compute it
  controls and have the Crew come up signed in, shared and reachable.

### 2.2 What people asked for

An enterprise wants three things Shared Crew alone does not give it: sign-in with
its own identity provider, Crews that run on its own machines, and a way for
people to share a Crew or a session with a colleague by name or group, with an
audit trail of who did what. It wants all of that without running a tailnet for
every employee and without sending its traffic through a relay it does not
operate.

## 3. Goals

1. An organization can run one server, sign its people in with OIDC, SAML or local
   accounts, and give each person Crews that run on the organization's runners.
2. A Crew launched by the server is an ordinary Kiro Crew. Its own gates,
   sandbox, governance and Shared Crew behaviour are unchanged. Nothing changes
   for a Crew that is not launched by the server.
3. A Crew can be shared with a member, a group or an email address that has not
   signed in yet, and shared sessions open as a link.
4. The server never holds a model credential of its own. Whose Kiro identity a
   Crew runs on is an explicit, audited choice: the owner's, or a service account
   the organization owns.
5. One server process serves at least 3000 running Crews with 3000 active people
   within a 350 ms p99 for relayed requests (section 10).
6. The desktop, web and phone clients can point at the server.

## 4. Non-goals

- Billing, quotas per person, or moving a session between Crews.
- Per-session access lists. A Crew has none today, and this RFC adds none.
- Roles inside a Crew. The server's `admin` and `member` roles decide who manages
  the server, not what a teammate may do in a Crew;
  [rfc-per-person-execution](rfc-per-person-execution.md) owns roles in a Crew.
- Provisioning compute from a cloud API. The fork first shipped Kubernetes and E2B
  backends and removed them
  ([rfc-private-crews-runner-pools](rfc-private-crews-runner-pools.md)).
- Running more than one server process per database (section 10).
- Any change to the Kiro relay or its control plane.

## 5. Terminology

| Term | Meaning |
|---|---|
| Server | The Private Shared Crews process, `kirocrew private-crews serve`. |
| Member | A person the server knows, keyed by `(provider id, issuer, subject)`. |
| Crew | *(Superseded: hosting withdrawn.)* A Kiro Crew the server launched for one owner, with its own endpoint and volume. |
| Share | *(Superseded: hosting withdrawn.)* A grant of one Crew to a member, a group or a pending email. |
| Runner | A process the organization deploys that registers with the server (`kirocrew private-crews runner`). It now serves runner pool leases only. |
| Profile | *(Superseded: hosting withdrawn.)* An admin's named recipe for a Crew's sandbox: image, resources, runner labels, environment references. |
| `run_as` | *(Superseded: hosting withdrawn; a retired config key.)* Whose Kiro identity a Crew runs on: `person` (the default), `owner` or `service:<id>`. |
| Portal | The server's own web pages, shown only while `hosted_ui` is on. |

## 6. Design

The fork's spec, `docs/system-specs/modules/private-crews.md`, is the full
contract. This section names the decisions a reviewer needs to judge.

### 6.1 One package, one command, no change to a Crew that is not hosted

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

Everything server side lives under `kiro_crew.private_crews` and runs only from
`kirocrew private-crews serve` (`cli_private_crews.py`). A gateway never imports it.
The Crew side is one command, `kirocrew private-crews join`, which a sandbox runs
in place of `kirocrew gateway`: it checks its environment, stores its crew key in
the Crew's secrets vault, writes the `tunnel` settings the relay client already
reads, and starts the gateway. Every other Crew-side change in section 7 reads a
variable only `join` sets, so a Crew started any other way behaves as on main.

### 6.2 Members and sign-in

- A member is keyed by provider, issuer and subject. Their relay user ID is
  `m-` plus 26 base32 characters of a SHA-256 over that key (`ids.relay_user_id`):
  stable, opaque, never an email, and inside `relay_client.protocol.USER_ID_RE`, so
  Shared Crew attributes the same person to the same principal on every visit.
- OIDC (`oidc.py`), SAML 2.0 (`saml.py`, `web_auth_saml.py`) and local accounts
  with scrypt-hashed passwords (`passwords.py`, `web_auth_local.py`). Provider ids
  `local` and `dev` are reserved so two namespaces can never mint the same member.
- An email is used for matching only when it is verified (`members.email_verified`).
  A share by email claims nothing until the identity provider verifies that
  address, so nobody can claim a colleague's address before the colleague signs in.
- First boot prints a one-time setup code; the first person to use it creates the
  first admin (`setup.py`). Everything but the bootstrap keys in `server.json` is
  edited in the portal and kept in the database (`settings.py`); secrets typed there
  are sealed with AES-256-GCM (`secret_box.py`).

### 6.3 The relay, server side

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

The server implements protocol v1 against the same fixtures the relay client is
tested against (`test/fixtures/relay_protocol_v1/`):

- **Tokens.** One ES256 key pair, published at `/.well-known/jwks.json`. Host and
  access tokens carry `kind: team`, because every Crew here can be shared; the relay
  wire is unchanged.
- **Crew-host API.** The server's own JSON API under `/crew-host/v1/` (`lease`,
  `lease/release`, `credentials`, `member-key`, crew key as bearer) leases the
  endpoint and mints host tokens. It never answers under Kiro's control-plane
  operation names: a Crew whose tunnel names `relay_private_server_url` uses a
  separate lease client (`private_servers/host_lease.py`), and the Kiro lease
  client is unchanged. Viewer access tokens come from
  `POST /api/v1/crews/{id}/access-token`.
- **Host leg and viewer leg.** `GET /crew-host/v1/connect` takes the Crew's WebSocket.
  Requests to `<endpoint>.<crew_domain>` are relayed to it after the viewer's
  ticket or API token is checked; every relayed request carries a fresh access
  token for the member, and the Crew verifies it before it stamps the caller.
- **One extension, negotiated.** `crew-drain` lets the server ask a Crew to let
  running work finish before a stop or restart. A Crew offers it in `hello` only
  when it connects through the crew-host lease client and its launch names a drain
  bound, and the server sends it only on a connection that agreed it. A Crew on the
  Kiro relay never offers it.

### 6.4 How a hosted Crew tells its owner apart

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

On the Kiro relay, every relayed person on a team Crew is a teammate. A hosted
Crew needs one owner, the person who created it, with the Terminal and the owner
surfaces. The launch names that person (`KIROCREW_PRIVATE_CREWS_OWNER`), and the
Crew binds them as its relayed owner only on a host connection whose token was
issued by the launch's own server (`hosted_sign_in.hosted_relay_owner`, bound once
into `HostBinding.hosted_owner_user_id`). Everyone else stays a teammate under the
owner gates Shared Crew already has.

### 6.5 Shares

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

A share grants a Crew to a member, to a group (always `<provider>:<group>`, so two
providers' `eng` groups never merge), or to a pending email. Removing a share ends
that person's access at their next request. Sharing a session is sharing its Crew
plus a link that opens the session's path. A shared folder is a Crew created with
`folder`, whose workspace is a named folder on its volume.

### 6.6 Sandboxes and runners

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

A Crew runs on a profile. Every backend starts the same thing, a container or
process running `join`, with the launch contract in the spec's section 4: the
server URL, the crew key for this launch, the owner, the `run_as` choice, the
drain bound, the embedding origins, and the identity's secret half. Secrets are
resolved only at the moment a runner is handed the launch
(`LaunchSpec.secrets()`), so a key is never stored in plain text, and the crew key
is rotated on every launch so a stopped sandbox's copy stops working. A reconciler
holds a leader lease and moves each Crew toward the state its owner asked for.

### 6.7 Whose identity a Crew runs on

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

| `run_as` | What the launch delivers | Who may choose it |
|---|---|---|
| `person` | No key. Each turn runs on the key of the person who sent it, which the Crew fetches from the server when it starts that person's agent process. The owner's own turns and work nobody sent run on the owner's stored key or the sign-in inside the Crew. A teammate with no stored key is asked to store one and never runs on the owner's. | The creator, the owner or an admin, while `run_as.person.allowed` is on. |
| `owner` | The owner's own Kiro key, when they stored one; otherwise the owner signs in inside the Crew the first time. | The owner, while `run_as.owner.allowed` is on. An admin can never put a Crew on someone else's credential. |
| `service:<id>` | The service account's `env` references, resolved at launch. Which variables sign which harness in is each harness's own `server_credential_env` declaration. | The creator, the owner or an admin; a group-limited account only by its groups' members. |

A profile may not set a harness credential, because a profile is shared by every
Crew on it. The server-wide default is an admin setting (`run_as.default`,
`person` unless changed), and every Crew, a shared folder included, can choose
otherwise, so an organization can keep lending the owner's account where it
wants that.

On `person` the Crew follows [rfc-per-person-execution](rfc-per-person-execution.md)
R5 and R7 for the hosted case: it never holds a teammate's key at launch; before a
turn claims its session it names the sender (a Kiro relay teammate is the member
the relay named), asks the server for that member's key with
`POST /crew-host/v1/member-key` (crew key as bearer; only on a `person` Crew, only for a
member who may open it now, audited per delivery, rate-limited per Crew), and
runs the turn in an agent process of that person's own. When someone else writes
in the chat, the process is replaced and the new one picks the conversation up
from the chat's history, because a model conversation loads only on the account
that wrote it. Known gaps: a sub-agent or schedule a teammate's turn starts runs
on the owner, and a key in a process environment is readable by another agent
process of the same Crew under the same user id while it runs.

### 6.8 Connecting a client

A gateway gets a member API token with an authorization code and PKCE (`S256`
only): the person approves the client in the server's own page, and the token is
named after the client and revocable. A loopback redirect serves the desktop app;
a paste-a-code redirect serves a gateway on another machine or a phone; any other
redirect must be listed in `server.json` before anyone signs in.

### 6.9 The portal

The portal is built from the dashboard's own components and styles
(`website/src/privateCrews/`), not a separate design, so a person moving between
the portal and a Crew sees one product. It is a second Vite entry, served by the
server, and the gateway's bundle does not include it.

## 7. What changes in core Kiro Crew

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

Each item is inert unless `join` started the gateway. Measured at `d22a597e6`
against `cb92d48181`.

| Area | Change | Gate |
|---|---|---|
| `relay_client/protocol.py`, `connection.py` | The `crew-drain` feature and its two frames. | Offered only when `KIROCREW_PRIVATE_CREWS_DRAIN_SECONDS` is set. |
| `relay_client/access_token.py` | Reads `embed_origin` and `embed_components` from a verified token. | Present only on a token this server minted for an embedded viewer. |
| `hosted_sign_in.py`, `hosted_drain.py`, `hosted_credentials.py` | Owner binding, drain, and the credential-label report. | Read only `KIROCREW_PRIVATE_CREWS_*`. |
| `hosted_limited_token*.py`, `dashboard/handlers/harness_limited_login.py` | The owner of a team Crew can sign Claude Code in with a limited token. | Hosted owner only. |
| `dashboard/token_auth.py`, `token_auth_paths.py` | The hosted owner and embed grants on a relayed request. | Hosted Crew only. |
| `config/sections_white_label.py` | `managed_fields`, written only by `join`. | Empty on every other Crew. |
| `cli_private_crews.py`, `cli_parser_private_crews.py` | The `private-crews` command group. | A command; not LLM-facing, so no MCP tool. |

## 8. Backward compatibility

*Superseded: hosting withdrawn (see the note at the top). Kept as history.*

Compatible. A gateway started by `kirocrew gateway` imports nothing from
`kiro_crew.private_crews` and reads none of its variables. The relay wire is
unchanged for the Kiro relay: `crew-drain` is negotiated, and a Crew that did not
agree it is stopped at once, as today. No route, config key or default of an
existing Crew changes. Removes nothing.

## 9. Migration plan

*Phases 1 to 3, 5 and 7 described hosted Crews and are superseded: the server
that shipped carries the server core, sign-in, runners, the portal, connecting
clients and runner pools without the hosting.*

Each phase is one PR, independently shippable and independently abandonable.

| Phase | Ships | Exit criteria |
|---|---|---|
| 0 | This document and its index row. | Accepted, or the open questions answered. |
| 1 | Server core: store, members, OIDC and local sign-in, first boot, tokens, the lease service, host and viewer legs, Crews and shares API, `join`, the owner binding (6.4), the spec. | The relay client's own v1 fixtures pass against the server; a Crew started by `join` on a loopback server is reachable by its owner and a teammate it was shared with, and refused to a member it was not; with `join` absent, the gateway's import graph contains no `private_crews` module (test). |
| 2 | Runners, profiles, the reconciler, the launch contract, a process runner. | A Crew created through the API reaches `running` on a registered runner and `stopped` on request; a crew key from a previous launch is refused `CREW_ACCESS_NOT_GRANTED`. |
| 3 | `run_as`, each person's own key, and service accounts. | A service-account Crew starts with that account's key and no owner key; a `person` Crew starts with no key, runs a teammate's turn on that teammate's key and refuses a teammate with none; an admin's attempt to put a Crew on another member's credential is refused and audited. |
| 4 | SAML 2.0. | Sign-in against a test IdP; a replayed assertion is refused; a `local` provider id is refused. |
| 5 | Draining and holding viewers across a restart (`crew-drain`). | A running turn finishes before the sandbox stops within the bound; a Crew that did not offer the feature stops at once. |
| 6 | The hosted portal. | The portal renders from the dashboard's components (shared i18n catalog, theme tokens); `hosted_ui: false` serves no page and the same API. |
| 7 | Connecting clients (6.8) and the in-Crew Crew switcher. | A desktop gateway gets a token with PKCE and lists its Crews; a wrong verifier spends the code. |
| 8 | Runner pools, per [rfc-private-crews-runner-pools](rfc-private-crews-runner-pools.md). | That document's exit criteria. |

Phases 2 to 8 each depend on Phase 1 only, except 8, which depends on 2.

## 10. Capacity

*Superseded: these figures measured hosted Crews with a load harness that was
removed with the hosting. The server's load is now its runner pools' control
plane ([private-crews](../system-specs/modules/private-crews.md) section 9),
for which no figures are published.*

The fork measured one server process with `scripts/private_crews_loadtest/run.py`
on 4 vCPU: at 3000 Crews with 3000 active people, relayed HTTP p50 6 ms and p99
187 ms, no errors, about one core. The store is one SQLite file, so one server
process per database is the supported shape; a second process during a restart
reconciles nothing until it holds the leader lease. `test/test_private_crews_scale.py`
pins the properties the numbers depend on (indexed hot lookups, coalesced writes,
the checkpointer thread).

## 11. Security considerations

*The bullets about hosted Crews (the access authority, Crew gates, crew keys,
tickets, the viewer leg, the Crew switcher, a member's Kiro key) are superseded
with the hosting.*

- **The server is the access authority for its Crews.** A compromised server can
  admit anyone to any Crew it hosts. That is the same trust a team Crew places in
  the Kiro relay today, by the same checks: the host token's issuer is the server's
  URL, and every relayed request carries an access token the Crew verifies against
  the server's key set before it stamps a caller.
- **Every Crew gate still applies.** Governance, the OS sandbox, deny rules and the
  owner gates run in the Crew as they do on main. A teammate gets exactly what a
  Shared Crew teammate gets.
- **Secrets.** Crew keys, API tokens, runner tokens, tickets and session ids are
  stored as SHA-256 only. The crew key lives in the Crew's vault, a sandbox-hidden
  leaf, so the agent cannot read the key that leases its endpoint.
- **Browser.** `__Host-` cookies; `Origin` and CSRF on every write; the SAML ACS is
  the one deliberate cross-site POST; the viewer leg admits only safe methods
  without the Crew's own `Origin`; the Crew switcher hands one Crew's page nothing
  for another Crew.
- **Model credentials.** The server stores none of its own. A member's own Kiro
  key is sealed, bound to that member, never answered back, and set only from a
  browser session.
- **Audit.** Every decision that changes access (sign-in, share, role, status,
  token, runner, Crew lifecycle, `run_as`) is an audit row naming the acting
  member.

## 12. Open questions

*Questions 2 to 5 are about hosted Crews and are moot now that hosting is
withdrawn.*

1. **Where does the server ship?** In the core package as `kiro_crew.private_crews`
   (the fork's shape), or as a separate distribution built from this repository
   that depends on `kiro-crew` for `join`? Core keeps one version of the relay
   contract on both sides; a separate distribution keeps 33k lines of server code
   out of every gateway install. Phase 1 can take either shape.
2. **May a server other than Kiro's speak relay protocol v1?** Decided for the
   lease side: the server has its own crew-host API and the Crew a second,
   explicit lease client, so nothing answers under Kiro's operation names. Still
   open: the relay frames and token `typ`/`aud` values stay those of relay
   protocol v1, because the Crew's relay connection and token verifier are shared.
   Should a self-hosted server get its own frame protocol name too?
3. **Is `crew-drain` a relay contract extension the maintainers want to own?** If
   so, its frames belong in `test/fixtures/relay_protocol_v1/`; if not, it stays
   a server-specific feature behind its negotiation, as the fork has it.
4. **`run_as: owner` still lends the owner's model account to teammates.**
   [rfc-per-person-execution](rfc-per-person-execution.md) §12 decision 3 says a
   run-as turn uses the person's own login and leaves lending the Crew's login out
   of scope. The default, `person`, follows it; `owner` stays available, as a
   server-wide default an admin picks or a per-Crew choice, because some teams
   want one bill. Is keeping `owner` behind the owner's explicit share consent
   acceptable, or should upstream ship `person` and service accounts only?
5. **Shared Crew is a preview.** `join` sets `KIROCREW_SHARED_CREW_PREVIEW=1` so
   every hosted Crew can be shared. Is a hosted Crew an acceptable place to turn the
   preview on by launch, or should the server ship behind the same preview?

## 13. Alternatives considered

- **Tailscale for every member.** Works today, but makes the tailnet the identity
  provider and gives no group shares, no service accounts and no audit.
- **Team Crews on the Kiro relay.** The right answer for an organization that can
  use it. It does not serve one that must keep traffic and identity inside its own
  network.
- **A new protocol instead of relay v1.** Rejected: the relay client, its tests and
  its fixtures already exist, and a second protocol would need a second client in
  every Crew.
- **The server provisions compute from cloud APIs.** Built first, then removed: it
  made the server hold cloud credentials, and runner pools cover the same need
  ([rfc-private-crews-runner-pools](rfc-private-crews-runner-pools.md)).

## 14. Testing and verification

The fork carries 44 `test/test_private_crews_*.py` modules, including the relay
fixtures run against the server, the scale properties, the portal's parity with the
dashboard's brand accent, and end-to-end Crews on a loopback server. Each phase's
PR carries the tests for what it ships and a real-machine verification: a server
and a runner on a fresh host, a Crew launched, shared and opened by a second member,
then the host deleted.
