# Private Shared Crews

Owner: `kiro_crew.private_crews`. The server an organization runs itself so its
people can sign in with their own identity provider, get Crews that run in
sandboxes the organization controls, and work in shared Crews together.

## 1. Purpose and boundaries

Shared Crew ([shared-crew](shared-crew.md)) makes several people in one Crew
attributable, fairly admitted and visible to each other. It does not say who may
reach a Crew: the network (Tailscale, Session Manager) or the Kiro relay does.
Private Shared Crews is a self-hosted answer to that question for an organization:

* **Identity.** People sign in to the server with the organization's OpenID
  Connect or SAML 2.0 identity provider (Okta, Entra ID, Google Workspace,
  Keycloak, ADFS, any compliant issuer). The server is the only authority on who
  is a member.
* **Relay.** The server is its own service, under its own names: it issues host
  leases and host tokens through its **Crew-host API** (`/crew-host/v1`, section
  3), accepts each Crew's host connection at `/crew-host/v1/connect`, and relays a
  member's browser to the Crew. It never answers as, or imitates, the Kiro control
  plane's service. A hosted Crew leases with its own client for this server
  (`kiro_crew.private_servers.host_lease`), chosen by
  `tunnel.relay_private_server_url`; once leased, the Crew's relay client
  (`kiro_crew.relay_client`) carries the traffic over the relay frame protocol v1,
  the same frames it speaks to any relay. The Kiro lease client and the Kiro relay
  are untouched by anything here.
* **Sandboxes.** The server starts each Crew in a sandbox on a registered runner
  the organization deploys. The server itself provisions no compute.
* **Sharing.** Every Crew can be shared with people or groups; there is one kind
  of Crew, private to its owner until they share it. Every person it is
  shared with reaches it through the relay as a teammate, so presence, typing,
  attribution, fair admission and first-submit-wins are Shared Crew's own,
  unchanged ([shared-crew § 5](shared-crew.md#5-collaboration)).
* **Hosted Kiro.** With `hosted_ui` on, the server serves its own portal: sign
  in, list and launch Crews, share them, open them. Off, it serves the same JSON
  API, relay and sign-in with no page, for an organization that brings the
  pieces into its own console.

Not in scope: billing and moving a session between Crews. Which Kiro identity a
Crew runs on is the Crew's `run_as` choice (section 2, "Whose identity a Crew
runs on"); the server stores no model credential of its own.

### What a Crew trusts

A hosted Crew trusts the server exactly as it trusts the Kiro relay, by the same
checks (`relay_client/access_token.py`): the host token's issuer is the server's
public URL, and every relayed request carries a person's access token, ES256 under
the server's own key set at `<public_url>/.well-known/jwks.json`, that the Crew
verifies before it stamps the caller. A relay task that cannot mint a token cannot
invent a caller. The Crew still applies every gate of its own. Every Crew this
server hosts binds to the relay as a team Crew (section 3, "Tokens"), so it admits
everyone the server minted an access token for. The one person the launch names as
its owner (`KIROCREW_PRIVATE_CREWS_OWNER`) is the relayed **owner**, with the
Terminal and every owner surface; everyone else is a teammate under the owner
gates ([shared-crew § What a teammate may do](shared-crew.md#what-a-teammate-may-do)).
The Crew tells its owner apart only on a host connection this same server issued
(the host token's `iss` is the launch's `KIROCREW_PRIVATE_CREWS_URL` origin;
`hosted_sign_in.hosted_relay_owner`, bound once into
`HostBinding.hosted_owner_user_id`); a team Crew on the Kiro relay has no hosted
owner, so every relayed person there stays a teammate.

## 2. Crews and people

### Members

A member is one person the identity provider asserted, keyed by
`(provider id, issuer, subject)`: for OpenID Connect the issuer and `sub`, for
SAML the IdP's entity id and the `NameID`. Email and display name are labels: two
providers asserting the same email are two members, as two Shared Crew principals
would be. A member's **relay user ID**, the `user` the relay names in every frame
and the `sub` of every access token, is `m-` plus 26 lower-case base32 characters
of a SHA-256 over the key (`ids.relay_user_id`). It is stable, opaque, never an
email, and fits the relay's user ID grammar (`relay_client.protocol.USER_ID_RE`),
so a Crew attributes the same person to the same Shared Crew principal on every
visit. The server's own sign-ins key their members the same way, local accounts
under provider id `local` and developer sign-in under `dev`, so a configured
provider (OIDC or SAML) may not take either id: one named `local` with issuer
`local` would mint each local account's member id from a `NameID` of its
username. The provider id is part of the hashed key, so reserving the two ids is
what keeps the namespaces apart; existing member ids do not change.

| Field | Meaning |
|---|---|
| `role` | `member` or `admin`. Admins manage runners, sandbox profiles' use, members and the audit log; they do not see into another member's Crew unless it is shared with them. |
| `status` | `active` or `disabled`. A disabled member's sessions and tokens stop working at once: every relayed request and every lease call reads the status. |
| `groups` | The identity provider's groups claim (SAML: groups attribute), refreshed at each sign-in. A share to a group admits whoever holds it from the same provider now (see [Shares](#shares)). |
| `last_seen_at` | When the member last signed in, by any way (a provider, a local account's password, first-boot setup); `null` until then. |

A member's email is **verified** (`members.email_verified`, refreshed at each
sign-in) when an OpenID Connect provider said `email_verified`, when it came in a
SAML assertion, when an admin set it on a local account, or on a developer
sign-in. Only a verified email is matched (a share by email, `admin promote`),
listed in the directory or a share's person (`api_crews.person`), found by a
directory search, or sent to a Crew as `userEmail`: an unverified one is a label
its holder chose, and matching it would let a person claim a colleague's address
before the colleague first signs in.

The first sign-in creates the member when the provider's `allowed_domains` (the
email's domain, from a verified email only) and `allowed_groups` admit them; an
empty list admits anyone the provider signs in. `admins` in the config and a
provider's `admin_groups` make a member an admin at sign-in.

A **local account** is a member an admin creates on the server itself (section
8): provider `local`, issuer `local`, subject its username. It signs in with a
password instead of an identity provider and is otherwise a member like any
other.

### Crews

| Field | Meaning |
|---|---|
| `id` | `c-` plus 20 lower-case base32 characters, the API's handle. |
| `endpoint_id` | 26 lower-case base32 characters (`relay_client.protocol.ENDPOINT_ID_RE`), the relay endpoint. The Crew's URL is `https://<endpoint_id>.<crew_domain>`. |
| `owner_id` | The member who created it. Ownership never moves. |
| `profile_id` | The sandbox profile it runs on (section 4). |
| `run_as` | `person`, `owner` or `service:<id>`: whose Kiro identity it runs on (below). |
| `desired` | `running` or `stopped`: what the owner asked for. |
| `state` | What the server last saw: `stopped`, `provisioning`, `starting`, `running` (the Crew holds a host connection), `draining` (asked to stop or restart, its running work is finishing; section 4), `stopping`, `failed`. |
| `credentials` | The labels of the credentials the Crew last reported holding (section 2, "Sharing a Crew that holds its owner's credentials"), with `credentials_at`. Labels only, never a value. |

There is one kind of Crew. It admits its owner and everyone it is shared with,
and nobody else until its owner shares it.

A Crew's **crew key** is the credential its sandbox leases with: 32 random bytes,
`pck_` plus base64url, shown only to the sandbox at launch, stored only as a
SHA-256. It is rotated on every launch, so a stopped sandbox's copy stops working.

### Whose identity a Crew runs on (`private_crews.run_as`, `config_run_as`)

A Crew runs on **each person** (the default), on its **owner**, or on a
**service account** the organization owns, so a team can work in a Crew that
does not spend one person's Kiro account:

| `run_as` | What the launch delivers | Who may choose it |
|---|---|---|
| `person` | No key at all. Every turn runs on the Kiro API key of the person who sent it, which the Crew fetches from the server when it starts that person's agent process (below). The owner's own turns, and work nobody sent (a schedule, a sub-agent), run on the owner's stored key or, without one, on the sign-in the owner made inside the Crew. A teammate who stored no key is asked to store one and never falls back to the owner's account. | The creator, the owner or an admin, while `run_as.person.allowed` is on: it lends nobody's account. |
| `owner` | The owner's own Kiro API key as `KIRO_API_KEY`, when they stored one (`PUT /api/v1/me/kiro-key`). Otherwise nothing: the owner signs in inside the Crew's dashboard the first time, and that sign-in stays on the Crew's volume. Once the Crew is shared, every teammate's work runs on the owner's account. | The Crew's owner only, while `run_as.owner.allowed` is on. An admin cannot put a Crew onto someone else's credential. |
| `service:<id>` | The service account's `env`, every value a secret reference resolved at that moment: `KIRO_API_KEY`, and any other agent harness's model credential the account carries (`ANTHROPIC_API_KEY` for Claude Code, below). | The creator, the owner or an admin; when the account names `groups`, only a member of one of them (admins always may). |

The creator chooses at `POST /api/v1/crews` (`run_as`, else the server's
`run_as.default`); later the owner or an admin changes it with
`PATCH /api/v1/crews/{id}`. A change applies at the next start: the answer
carries `restart_needed: true` when the sandbox is already up, and
`POST /api/v1/crews/{id}/restart` relaunches it. Every choice and every change is
an audit row (`crew.create` with `run_as`, `crew.run_as` with `before` and
`after`).

The `run_as` config section (in `server.json` and as a portal settings
section, Settings > Run as, where the server-wide default is picked; each Crew,
a shared folder included, may then choose otherwise):

```json
"run_as": {
  "person": {"allowed": true},
  "owner": {"allowed": true},
  "default": "service:eng-bot",
  "service_accounts": [
    {"id": "eng-bot", "name": "Engineering bot", "description": "...",
     "env": {"KIRO_API_KEY": "vault:run_as.service_accounts.eng-bot.env.KIRO_API_KEY",
             "ANTHROPIC_API_KEY": "vault:run_as.service_accounts.eng-bot.env.ANTHROPIC_API_KEY"},
     "groups": ["corp:engineering"]}
  ]
}
```

Every key is optional; with none every Crew runs on each person. With no
`default` it is `person` while allowed, else `owner` while allowed. An account's
`env` holds one to 32 variables, every value an `env:`/`file:`/`vault:`
reference (never the secret) and no name the launch contract owns. The default
must be a choice anyone can make: `person` or `owner` only while that one is
allowed, and a service account only when it carries no `groups`, so the default
works for whoever creates a Crew; with both `person.allowed` and `owner.allowed`
off the default must name a service account. A profile's `env` may not set any agent harness
credential (`config.IDENTITY_ENV_NAMES`: every `server_credential_env` variable a
harness declares, so `KIRO_API_KEY` and `ANTHROPIC_API_KEY`): the reader refuses it
with a message pointing here, because a profile is shared by every Crew on it
whoever it belongs to.

**Harness credentials on a service account.** Which variables sign which agent
harness in is the harness's own declaration
(`AgentAuthDeclaration.server_credential_env` in `agent_sdk/host_auth.py`), not a
list of this server's (read through `agent_sdk/host_auth_remote.py`): `KIRO_API_KEY` signs in Kiro CLI and KAS,
`ANTHROPIC_API_KEY` signs in Claude Code. `run_as.harnesses_of` reads an account's
`env` against it, `GET /api/v1/run-as` names the harnesses on each service-account
choice (`harnesses`, config ids) and lists every such variable with the harnesses it
signs in (`harness_credentials`). An account's `env` stays a general map: a
variable no harness declares is delivered as before and signs nothing in. An
account may carry only `ANTHROPIC_API_KEY`; a Crew on it then has no Kiro identity
(nobody signs in to Kiro on a service account), so it runs Claude Code.

**Claude Code on a hosted Crew.** There are three ways in:

- **An organization key.** An admin adds an Anthropic API key to a service account,
  the launch delivers it as `ANTHROPIC_API_KEY` in the secret half of a Crew that
  runs on that account (never an owner-run one, and never from a profile), and
  Claude Code run through its Agent SDK uses it with no sign-in and no approval
  prompt, ahead of any stored login.
- **The owner's full login** (`/login` with a pasted code), in the Crew's Terminal,
  which the relayed owner has when the Crew's Terminal is on.
- **The owner's limited login** (below), on a Crew that does not run on a service
  account: a token Claude's own `claude setup-token` mints, which Claude limits to
  inference.

A full login sits in the Crew's home, and Claude Code's credential reaches every
agent process a teammate's chat starts, so once the Crew is shared every teammate
works on it and could copy it: it is the owner's own, carries their claude.ai
connectors and Remote Control, and outlives their access. The owner decides that
when they share: the Crew reports the login (`harness_login:claude`) and the share
asks them to confirm (below, "Sharing a Crew that holds its owner's credentials");
the harness card says so beside the sign-in.

A member's own key is write-only: sealed (`secret_box`, context
`member-kiro-key:<member id>`, so a copy moved to another member's row does not
open) in `member_credentials`, read back only as `{set, hint, updated_at}`, set
and removed only from a browser session (an API token cannot point the person's
Crews at another account), each an audit row without the value.

**What a Crew's agent can read.** `KIRO_API_KEY` and a service account's
`env` (an `ANTHROPIC_API_KEY` included, which the gateway forwards to Claude Code
with the rest of the `ANTHROPIC_*` namespace) reach the Crew gateway's environment, and the Kiro harness keeps them for
the agent's own process (`client_start._resolve_spawn_env(kiro_api_key=True)`),
whose commands can then print them: the engine signs in from its environment,
and no host-auth path yet hands it a key the agent's commands cannot see. So:

- A Crew on its owner gets the owner's stored key, so once it is shared every
  teammate who can chat in it could read a durable credential of the owner's
  that outlives their access. The owner decides that when they share it (below).
- A service account's `env` is readable by everyone who can work in a Crew on
  it, teammates outside its `groups` included: `groups` limits who may choose
  the account, not who reads it. Give an account only a credential the
  organization accepts every such teammate holding, and rotate it when a person
  leaves. The portal's `groups` field says so.

Moving the key out of the agent's reach (delivering it into the Crew's
sandbox-hidden vault and signing the engine in through the host-auth callback,
or a short-lived Crew-scoped token minted by the server) would make sharing such
a Crew safe without a warning; until then the owner confirms it.

**Sharing a Crew that holds its owner's credentials (`private_crews.share_credentials`,
`kiro_crew.hosted_credentials`).** Sharing never changes what a Crew holds; it
changes who can reach it. So a share to a Crew that holds a credential of its
owner's is refused until the owner (or the admin sharing it) confirms:

- **What the server knows.** A Crew on its owner whose owner stored a Kiro key
  holds `owner_kiro_key`.
- **What the Crew reports.** A hosted Crew names, by label only, what its home
  holds: `kiro_sign_in`, `limited_token`, `harness_key`, `harness_login:<harness>`
  (a harness's own stored sign-in), `git_credentials`, `github_cli`, `ssh_keys`,
  `mcp_tokens`. `hosted_credentials.CredentialReporter` posts the list to the
  Crew-host API's `POST /crew-host/v1/credentials` (crew key bearer,
  `{credentials: [...]}`) when the gateway starts and whenever
  the list changes, checked every `CHECK_SECONDS`; the server keeps it on the Crew row
  (`credentials`, `credentials_at`) and refuses an unknown label. The reporter runs
  only on a hosted Crew, never reads a value, and stops at gateway shutdown.
- **The rule.** `POST /api/v1/crews/{id}/shares` without
  `confirm_personal_credentials: true` on a Crew holding any of them answers 409
  `personal_credentials_unconfirmed`, the error listing them under `credentials`
  (`[{id, harness?}]`). `GET /api/v1/crews/{id}/credentials` answers the same list
  and `reported_at` (null before the Crew's first report), so the share dialog
  warns before the first try: it lists each credential in words and adds only
  once its *I understand* box is ticked. A Crew holding nothing shares with no
  warning. The rule is one function (`share_refusal`), so the decision can change
  without touching the share routes.

A launch fails, the Crew `failed` with the reason and no retry until someone
starts it again, when the owner's account is disabled, Crews may no longer run
on each person or on their owner, the service account is gone, a
reference does not resolve, or a sealed key does not open with the server's key
(`run_as.resolve_identity`, resolved once per launch on a worker thread, before
the key is minted).

### Each person's turns on their own key (`kiro_crew.hosted_person`)

On a Crew launched `person:<owner id>`, before a dashboard turn claims its session
(`dashboard.chat_turn.turn_admission`), `hosted_person.apply_turn_identity`:

* names who sent it (`turn_member`): a message's stored author carries no subject,
  so a Kiro relay teammate (`provider` `kiro`) is looked up in the people this
  gateway saw (`shared_crew.people.ObservedPeople.principal`), whose subject is
  the relay user id, which is the member id. Anyone else (the owner, the local
  operator, a schedule, a sub-agent's report, a channel message) is the owner. A
  relay teammate the gateway has not seen since it started (a turn queued before
  a restart) is refused with "send your message again", never run as the owner;
* fetches that member's key with `POST /crew-host/v1/member-key` (crew key as bearer, from
  the Crew's vault as the credential report does), kept in memory five minutes
  (`PersonKeys`);
* puts the key and `KIROCREW_HOSTED_PERSON=<member id>` in the session's
  `extra_env`, which the runtime spawn merges into the child's environment, so the
  agent process that runs the turn is that person's own (upstream per-person
  execution R7). A session `extra_env` bypasses the shared runtime pool, and
  `kiro_prerequisite_spawn_identity.overlay_sets_api_key` leaves such a child
  unstamped;
* retires the chat's live session when its `extra_env` names someone else
  (`SessionManager.retire_unless_env`): the session is flagged
  `retire_on_identity_change` so the claim evicts it and cold-starts on this
  person's key, and its native resume pointer is cleared, since a conversation
  loads only on the account that wrote it; the next turn replays the chat's own
  history instead. With no live session the pointer is kept only when the chat's
  last turn (remembered in memory) was the same person's.

The KAS spawn plan signs the engine in with that key whatever the Crew's own
sign-in holds (`hosted_person.overlay_key_signs_in`: the bundle route plans
`host_auth` off, the kiro-cli relay route enters cli-owned), so the person's key,
not the owner's stored sign-in, answers. The owner with no stored key gets only
the marker and runs on the Crew's own sign-in. A teammate with no stored key, or
whose key the server will not give, gets `PersonKeyUnavailable`, a pre-spawn
refusal the chat shows as an error row (`code: person_key_unavailable`) telling
them to store their key under Keys & tokens.

Not covered: a sub-agent, schedule or background run a teammate's turn starts is
work nobody sent and runs on the owner. A person's key sits in their agent
process's environment; the sandbox has no PID namespace, so another agent process
of the same Crew under the same user id can read it from `/proc` while it runs,
as every teammate's agent can read the owner's key on `owner`. While such a child
lives, the identity check before each acquire runs its own read instead of
sharing a pending one (`holds_kiro_process_of_unknown_account`), and a Crew
sign-in change retires it like any unstamped child.

### Signing a hosted Crew's harness in (`kiro_crew.hosted_sign_in`)

People reach a hosted Crew only through the relay, from a browser on their own
machine, so every agent harness sign-in has to finish there. Each harness declares
the sign-ins that do (`AgentAuthDeclaration.remote_sign_in` in
`agent_sdk/host_auth.py`; the per-harness row is in
[agent-host-contract](agent-host-contract.md) § 3), and the Crew offers the ones
its hosting allows. A Crew knows it is hosted from its launch contract
(`KIROCREW_PRIVATE_CREWS_URL` in the gateway's environment), never from a request.

| Method | What the person does | Offered when |
|---|---|---|
| `kiro_device` | Kiro sign-in card: opens the verification page on their own device and approves the code | the Crew does not run on a service account |
| `server_key` | nothing: the launch delivers the harness's own credential (`run_as`), one of its `server_credential_env` variables: `KIRO_API_KEY`, or `ANTHROPIC_API_KEY` for Claude Code | the launch carried one of that harness's variables |
| `harness_key` | types the provider key into the harness's card in Settings > Agent Harness | always |
| `terminal` | runs the harness's own command-line sign-in in the dashboard's Terminal, ending on a device code, a pasted code or a key prompt | a Crew whose Terminal is on; only its relayed owner has the Terminal |
| `limited_token` | the owner's harness card in Settings > Agent Harness runs the harness's token command, the owner approves it in their own browser and pastes back the code, or pastes a token they minted on their own machine (below) | the Crew does not run on a service account; only its owner signs in |

| Harness | Remote sign-ins | On a hosted Crew |
|---|---|---|
| KAS (Kiro Crew's engine) | `kiro_device` (Builder ID, company SSO, Google, GitHub), `server_key` | supported; on a service-account Crew only with the server's key |
| Kiro CLI | `server_key`, `terminal` (`kiro-cli login --use-device-flow`) | with the server's key, or with the Terminal on |
| Strands, DeepSeek Harness | `harness_key` | supported |
| Claude Code | `server_key` (`ANTHROPIC_API_KEY` from a service account), `limited_token` (`claude setup-token`, delivered as `CLAUDE_CODE_OAUTH_TOKEN`), `terminal` (`claude` `/login` with a pasted code) | any Crew on its owner through the owner's limited login; with the Terminal on through `/login` too; any Crew on a service account carrying an Anthropic API key |
| Codex, OpenCode, MiMo Code, pi, goose, GitHub Copilot CLI | `terminal` (`codex login --device-auth`; `opencode auth login`; `mimo providers login`; pi's `/login`; `goose configure`; `copilot login` / `gh auth login`) | with the Terminal on |
| Google Antigravity | none: its Google sign-in returns to a loopback callback on the Crew's machine | not available |

What makes each one work through the relay:

* The Kiro sign-in card asks `GET /api/kas-login`, which answers `transport:
  device` to every relayed request whatever the install shape
  (`auth.shape.transport_for_request`), and `POST /api/kas-login/loopback` answers
  a relayed request 409 `loopback_unavailable`, which sends the card to the device
  flow: a portal redirect to the Crew's loopback could never reach the person's
  browser.
* A harness card stores its key through `GET`/`POST /api/harness-keys`
  (`dashboard.handlers.harness_keys`), write-only and only under a harness-owned
  vault name (`STRANDS_<ENV>`, `DEEPSEEK_HARNESS_API_KEY`), because the relay
  refuses the vault's own routes to every relayed caller (`kiro_relay.limits`).
* A harness's own credential file lives under the Crew's `HOME`, which is the
  persistent volume in a container (`/home/kirocrew`) and the Crew's own folder on
  a process runner, so a sign-in survives a restart and stays with its Crew.
* Each flow needs the sandbox's egress to reach its provider's sign-in and API
  hosts (AWS SSO-OIDC and Kiro's auth service for Kiro; the harness's provider for
  the rest); the organization's network policy decides that.

**The owner's limited Claude Code login (`hosted_limited_token`,
`hosted_limited_token_flow`, `dashboard.handlers.harness_limited_login`).** A
harness declares a limited sign-in with `AgentAuthDeclaration.limited_token`
(`agent_sdk/host_auth_sign_in.py`): the variable it reads, the command that mints a
token, the prefix every token carries and the variables that outrank it. Claude
Code's is `claude setup-token`, which runs the same browser authorization as
`/login`, takes the code the page shows pasted back, prints a token valid for a year
and stores it nowhere; Claude Code reads it from `CLAUDE_CODE_OAUTH_TOKEN`. Claude
limits that token to inference on the owner's subscription: it cannot fetch
claude.ai connectors or start Remote Control sessions (Claude Code's authentication
docs, "Generate a long-lived token"). MCP servers the Crew configures itself still
work.

- **Minting it without a Terminal.** The harness card's *Sign in with Claude* asks
  `POST /api/harness-limited-login/{backend}/start`, which runs the command on a
  pseudo-terminal in the Crew's sandbox (POSIX only; `setup_supported` is false
  elsewhere), with a temporary home of its own and with none of the variables
  that would sign it in another way, reads the authorization address out of what
  it draws (its hyperlink, else its text) and answers it. The owner opens it in
  their own browser, approves, and pastes the code into the card
  (`POST .../code`), which types it into the command and reads the printed token
  back; a refusal comes back in the command's own words and the owner starts
  again. A flow is closed after fifteen minutes, on cancel (`POST .../cancel`) and
  at gateway shutdown, and what the command drew is dropped with it.
- **Pasting one.** `POST .../token` keeps a token the owner minted with
  `claude setup-token` on their own machine. Only a value with the declared prefix
  is taken, so a full API key is refused.
- **Kept and delivered.** The token goes to the Crew's vault under
  `HARNESS_SIGN_IN_CLAUDE_CODE_OAUTH_TOKEN`; it is never logged, audited by value
  or answered back: `GET /api/harness-limited-login/{backend}` says only whether
  one is `stored`. Each Claude Code launch hands it over as
  `CLAUDE_CODE_OAUTH_TOKEN` ([claude-code-provider](claude-code-provider.md)).
- **Signed out.** `DELETE /api/harness-limited-login/{backend}` deletes the vault
  entry. The token itself stays valid until it expires or the owner revokes it at
  claude.ai; the card says so.
- **Who.** The Crew's owner only (`sign_in_refusal`); a teammate reads the status
  and is refused the rest with 403 `sign_in_owner_only`. Not on a service-account
  Crew, which runs on the organization's key (the status answers
  `available: false`, the writes 404 `limited_login_unavailable`).
- **What teammates can reach.** Once the Crew is shared, a teammate's chat starts
  agent processes with the harness's environment, so a teammate's agent can read
  the token. It is limited to inference on the owner's subscription (no connectors,
  no Remote Control, no claude.ai data), lasts a year unless revoked, and whatever a
  teammate runs counts against the owner's plan. The card shows this warning on
  every hosted Crew, which can be shared at any time, and the owner confirms it
  before minting or pasting one (both writes refuse 400 `shared_warning_unconfirmed`
  without `confirm_shared`).

**Who signs in.** Only the Crew's owner: the relayed person the host binding
names as its hosted owner (section 1, "What a Crew trusts"); without
`KIROCREW_PRIVATE_CREWS_OWNER` nobody is the owner. The owner has every sign-in
method the harness declares, the Terminal included when it is on, and harness
sign-in cards on a hosted Crew carry a note that whoever the Crew is shared with
works in it too. A teammate
works on the owner's sign-in and cannot start, replace or sign out the Kiro sign-in
(403 `sign_in_owner_only`) or store a harness key (403 `harness_key_not_allowed`).
On a Crew that runs on a service account the Kiro identity is the organization's:
nobody signs in to Kiro inside it (409 `sign_in_managed_by_server`); its owner can
still store a harness key. The Kiro sign-in card words each refusal from its
catalog ("Only this Crew's owner can sign it in"; "This Crew uses your
organization's Kiro sign-in") and does not offer the agent, which cannot change it.
The dashboard says so up front, from `hosted` below: for a teammate
(`may_sign_in` false) or a Crew on a service account, the Kiro sign-in dialog
and the first-run "How do you want to start?" screen show that note in place of
the provider choices (the first-run screen waits for that answer before it shows
any choice; Bring your harness stays), and the chat composer's
"Sign in once" strip does not show. The first-run setup's footnote names
"your organization's server" rather than this machine.

**What is refused.** `GET /api/acp-backends` carries `remote_sign_in`
(`supported`, the offered `methods`, the `server_credential` a service account
could carry for it, `""` when none, a `reason`, and the row's `server_name`, the
same name as below) on every row of a hosted Crew, and a top-level
`hosted` (`server_name`: the Crew's branded product name, else the server's host
name; `service_account`; `may_sign_in` for this caller). The dashboard's
harness picker shows an unsupported harness as "Not available on this hosted
Crew" with the reason and no Use button, and the config PATCH refuses to pick it for
`agent.acp_backend`, `agent.member_acp_backend` or `knowledge.extraction_backend`
(409 `harness_unavailable_hosted`, whose message names the server's host name:
"This agent harness can't be signed in on a Crew hosted by <host>."). A Crew no
server hosts sees none of this.

The `reason` is the remedy a person can take (`hosted_sign_in._unavailable_reason`),
and the harness picker words each one:

| `reason` | When | What the picker says |
|---|---|---|
| `local_browser_only` | the harness declares no remote sign-in | it signs in only through a browser on the Crew's own machine |
| `no_terminal` | a Crew whose Terminal is off, for a harness that signs in from a terminal | it signs in from a terminal, which this Crew does not offer |
| `needs_service_account` | a Crew on its owner, for a harness whose only remote sign-in is a server-delivered credential | an admin can add that credential (named by `server_credential`) to a service account, and the owner can then move the Crew onto it |
| `service_account_lacks_key` | a Crew on a service account that carries none of the harness's credentials | an admin can add that credential to the service account the Crew runs on |
| `server_managed` | a service-account Crew, for a harness whose only remote sign-in is Kiro's (none today) | the server manages the Crew's Kiro account |

### Shared folders

A shared folder is a Crew created with `folder` (`POST /api/v1/crews`; one path
component, `ids.FOLDER_NAME_RE`, refused `invalid_folder`): its launch sets
`KIROCREW_WORKSPACE` to `<data home>/folders/<name>` (`sandboxes.base.launch_env`),
so the Crew works in that folder, on the Crew's own volume. Its views carry
`folder` (the API's Crew, the relay switcher's row). Sharing it is a share like
any other, and everyone it is shared with opens it as a teammate, so the typing
lease (one person types at a time, the others read along, with Take over),
first-submit-wins and attribution are Shared Crew's own, unchanged
([shared-crew](shared-crew.md)). The folder lives as long as the Crew's volume
on its runner; carrying it across runners with a lease snapshot is not built.

### Shares

A share grants a Crew to a member or a group. Everyone a Crew is shared with
reaches it as a teammate. There are no roles: Shared Crew gives every teammate the
same rights, and the server adds none. The owner and admins add and remove shares;
a removed share ends that person's access on their next request.

A group is always the group **one identity provider** sends: two providers (a
corporate SAML and a partner OIDC, say) can each send a group named `eng`, and a
share to one must not admit the other's members. A group share's grantee, the
directory's groups and a service account's `groups` entries are therefore
`<provider>:<group>` (a provider id never holds `:`). The share API and the
`run_as` config read a bare group name as the group of the only configured
provider, and refuse it when there are several (`400 group_needs_provider`, a
config error naming the entry).

A share by email to an address no member signs in with yet is kept **pending**
(`grantee_type: email`): it grants nothing, and the first sign-in whose email the
identity provider verified (`email_verified` for OIDC, a SAML assertion's email,
the loopback dev sign-in) turns it into a share to that member
(`Store.claim_email_shares`, audited `share.claim`). An unverified email claims
nothing, and a pending share to the Crew's own owner is dropped. A local account
is a member from the moment an admin creates it, so sharing to its email shares
to it directly.

Sharing a **session** is sharing its Crew plus a link that opens the session:
`POST /api/v1/crews/{id}/open` with `path` set to the session's path returns the
link for the caller, and the share dialog copies one for the people it adds.
There is no per-session access list, because a Crew has none.

## 3. Relay, server side

The server's control calls are its own (the Crew-host API below); its host
connection carries the relay frame protocol v1 that the Crew's relay client speaks
(`relay_client.protocol`), so the frames are checked against the same fixtures
(`test/fixtures/relay_protocol_v1/frames`) the client is tested against. The
fixtures' `backend/` shapes are the Kiro control plane's and are not served here.

### Tokens (`private_crews.tokens`)

One ES256 key pair, created on first start under the server's home
(`keys/signing-key.pem`, owner-only), published with its `kid` at
`/.well-known/jwks.json`. `iss` is `public_url`; `rgn` is the configured `region`.

| Token | `typ` | `aud` | `sub` | Lifetime |
|---|---|---|---|---|
| Host | `kiro-relay-host+jwt` | `kiro-relay/host` | the Crew's `id` | 300 s |
| Access | `kiro-relay-access+jwt` | `kiro-relay/access` | the member's relay user ID | 300 s |

Both carry `iss`, `rgn`, `ep`, `kind`, `iat`, `nbf`, `exp` and `jti`. `kind` is
always the relay's `team` (`tokens.RELAY_CREW_KIND`), and a token naming any other
is refused: every Crew here can be shared, the relay wire is unchanged, and the
Crew tells its owner apart by its launch contract, not by the token; the host
token also `host: "crew"` and `inst` (the leasing instance). An access token
minted for an embedded viewer session also carries `embed_origin` (the console's
origin) and `embed_components` (the comma-joined component ids, the landing one
first); the Crew's relay client reads them only from a token that verified
([embedding](embedding.md), "Relay-verified grants"). Every other access token
carries neither, and a Crew grants it nothing embedded.

### Crew-host API (`private_crews.crew_host_api`)

The server's own calls for the Crews it hosts, under its own names; the contract
both sides import is `kiro_crew.private_servers.crew_host_contract`. Each is
`POST <public_url>/crew-host/v1/...`, a JSON body, and the Crew's crew key
(`pck_...`) as `Authorization: Bearer`. A refusal is the server's uniform error
body (`{"error": {code, message}, "code"}`, section 5).

| Path | Body | Answer |
|---|---|---|
| `/crew-host/v1/lease` | `instance_id`, `want_host_token` | `endpoint_id`, `connect_url` (the host connection's `wss://`, or `ws://` on a loopback server), `crew_url`, `lease_expires_at`, `renew_in_seconds`, and `host_token` + `host_token_expires_at` when a new one is minted |
| `/crew-host/v1/lease/release` | `instance_id` | `{}`; the lease ends at once |
| `/crew-host/v1/credentials` | `credentials` | `{}`; keeps the labels the Crew holds (section 2) |
| `/crew-host/v1/member-key` | `member_id` | `{kiro_api_key}`: on a Crew on `person` only, for an active member who may open it now (`Store.can_open`) and stored a key (`run_as.member_key_for_crew`). Otherwise 403 with code `CREW_NOT_ON_PERSON`, `MEMBER_CANNOT_OPEN_CREW`, `MEMBER_KEY_NOT_STORED` or `MEMBER_KEY_UNREADABLE`. Each delivery is an audit row `crew.member_key` naming the member, never the key; one Crew asks at most 60 times a minute (429 `rate_limited`) |

A lease is held by one instance (`instance_id`) for 300 s. Another instance's
renewal while it holds is 409 `lease_held` with `retry_after_seconds` (and
`Retry-After`). A stopped or deleted Crew, a revoked key or a disabled owner is 403
`crew_not_granted`. A bearer that is not a crew key is 401 `unauthenticated`. A
host token is minted when the call sets `want_host_token` or the held token has
less than 90 s left.

`crew_url` is always the `https://` spelling, because the Crew accepts only an
`https://` Crew URL. On a loopback `http` dev server the browser opens the Crew at
`http://<endpoint>.crews.localhost:<port>` instead, so a Crew whose server is a
loopback `http` URL registers that `http` origin among its allowed origins
(`relay_client.protocol.crew_origin` with `HostCredential.loopback_http`, which
only `host_lease` sets), and only when the Crew URL's host is a loopback name
(`localhost`, `*.localhost` or a loopback address). Any other host, and every Crew
leasing from an `https://` server, keeps the `https://` origin, so a plain `http`
origin is never trusted off this machine.

A person's access token for one Crew (a Kiro Crew client opening it with its own
relay viewer) is the member API's `POST /api/v1/crews/{crew_id}/access-token`
(section 5): `access_token`, `expires_in`, `renew_in_seconds`, `endpoint_id`, for a
running, connected Crew the caller can open; 409 `crew_not_running` or
`crew_not_connected` otherwise, and at most 30 a minute per person (429
`rate_limited`, `retry_after_seconds`).

Nothing Kiro-control-plane shaped is served: no `/cps`, no `X-Amz-Target`
operation, no `TokenType` header (`test_nothing_kiro_control_plane_shaped_is_served`).

### The Crew's lease client (`kiro_crew.private_servers.host_lease`)

A Crew whose `tunnel.relay_private_server_url` names its server leases with
`PrivateServerHostTokenSource`, a client separate from the Kiro lease client
(`relay_client.lease`), selected in `relay_client.provider.lease_token_source`.
`RelaySettings.validate` needs only that URL (an `https://` origin, or `http://` on
loopback: `host_lease.server_url_problem`) and the crew key's reference; the
built-in lease, its Region and `relay_lease_url` are not used. It keeps the Crew's
instance ID across restarts (`relay_client.lease.crew_instance_id`), reads the key
for each call and never logs it, and acts on each answer: 200 hands a new host
token to the relay client, 401 stops renewals, 403 `crew_not_granted` holds for 60
s as *cannot host yet*, 409 `lease_held` waits the server's `retry_after_seconds`
plus up to 20 % jitter, and anything else backs off on the reconnect steps. At stop
it releases the lease, best effort within 1.5 s.

### Host leg (`private_crews.relay.host_leg`)

`GET /crew-host/v1/connect` (the lease answer's `connect_url`), upgraded to a
WebSocket, `Authorization: Bearer <host token>`.
A token that fails its checks (signature, `typ`, `aud`, `iss`, times, an active
Crew whose endpoint is `ep`, the lease held by `inst`) gets a plain 401 and no
upgrade. After `hello` the server answers `ready` with `features` empty (no flow
control: the client bounds what it buffers), and the connection becomes the
endpoint's: a newer connection for the same endpoint replaces it (close 4409).
The server pings every 25 s and closes a connection silent for 60 s. A `token`
frame must carry a valid host token for the same endpoint that is newer than the
current one, else close 4401.

The server also agrees one extension of its own, `crew-drain`
(`relay_client.protocol.FEATURE_CREW_DRAIN`), which the Kiro relay contract does
not have: a Crew offers it in `hello` only when its launch names a drain bound and
it leases from this server (`relay_client.provider` passes the drain to the relay
client only for a token source with `offers_drain`, which only `host_lease` has),
so it is never offered to the Kiro relay; and only a connection that agreed it is sent `crew-drain`
(`{deadlineSeconds, reason}`, `reason` `restart` or `stop`) or may send
`crew-drained` (`{outcome}`, `drained` or `timeout`). Section 4, "Draining before
a stop", says what they do. A Crew that did not agree it (an older Crew) is
stopped at once, as before.

### Viewer leg (`private_crews.relay.viewer_leg`)

Requests whose `Host` is `<endpoint_id>.<crew_domain>` are the viewer leg. Two ways
in:

* **Browser.** The portal's `open` mints a single-use ticket (60 s). The browser
  loads `https://<crew host>/_kiro/relay/redeem?ticket=...`; the answer sets the
  host-only cookie `__Host-pcs_crew` (`Secure`, `HttpOnly`, `SameSite=Lax`) and
  redirects to the ticket's path. The cookie names a viewer session bound to one
  member and one Crew, 12 hours, revoked with the member's sign-out. On a loopback
  `http` dev server, where a browser keeps no `Secure` cookie, the cookie is
  `pcs_crew` without `Secure`, and no access token is sent: a Crew verifies only
  an `https` issuer.
* **Embedded.** An `open` with `embed_origin` mints a ticket that carries an embed
  grant (the origin and the components), and the viewer session it redeems into
  keeps it. That session's cookie is `SameSite=None; Secure; Partitioned` (CHIPS),
  so a browser keeps it inside the console's frame; on a loopback `http` server it
  stays `SameSite=Lax`. The redeem redirect and the not-connected page answer with
  `frame-ancestors 'self' <origin>`; the Crew's own pages are framed by the Crew's
  CSP, which the relay never rewrites. Every access token the session forwards
  carries the grant. Each request re-checks the origin against
  `embedding.allowed_origins`, so removing it ends the session at its next request
  (403 `embed_revoked`).
* **Machine viewer.** `Kiro-Relay-Authorization: Bearer <access token>`, minted by
  `POST /api/v1/crews/{crew_id}/access-token`; the header is the one the Crew's
  relay viewer already sends.

Every request then checks, in order: the member is active, the Crew is shared with
them (or theirs), and the Crew holds a host connection (else a small page or
502 `crew_not_connected`, unless the Crew is restarting: section 4, "Holding
viewers across a restart"). The server forwards the request as `request`,
`request-chunk`, `request-end` frames (`ws-upgrade` and `ws-frame` for a
WebSocket) carrying `user`, `userEmail` (a verified email only), `userName` and a
fresh `accessToken`, and never forwards its own cookie, `Kiro-Relay-Authorization`, hop-by-hop or
forwarding headers, or a client-sent `x-kiro-*` header; forwarded headers over the
fixture's `viewerRequestHeaderBytes` are 431. A Crew's `Set-Cookie` that names the
relay's cookie or carries a `Domain` (which would reach sibling Crews) is dropped.
`/_kiro/relay/` paths are the server's own and never reach a Crew.

Those checks run when a request or WebSocket starts, so a stream already open
would outlive access that ended. Each stream on a host connection remembers its
member (`HostConnection.end_viewer`), and the change that ends access ends them
through `context.end_viewer_access`: removing a share rechecks every viewer of
that Crew (`RelayHubImpl.recheck_viewers`: active, the owner, or `can_open`);
disabling a member, an admin's password reset and the member's own password
change end that member's streams on every Crew. A WebSocket closes with 1008
`access revoked` and the Crew gets its `ws-close`; a request still being answered
fails and is cancelled on the Crew. An IdP group a member loses applies at their
next sign-in, as before.
`test/test_private_crews_relay_e2e.py` runs the shipped relay client, leasing
through `host_lease` against the Crew-host API, through this server to a Crew web
server.

### The Crew switcher inside a Crew (`relay.viewer_crews`)

A person inside a hosted Crew sees which Crew they are in and can move to their
other Crews on the same server without the portal. The Crew's dashboard asks the
relay, never the Crew, on two paths under the relay's reserved prefix, so the viewer
leg answers them itself and the Crew's relay client refuses them as it refuses all of
`/_kiro/relay/` (`relay_client.protocol._check_path`): a Crew can neither be sent
nor answer them.

| Path | Answer |
|---|---|
| `GET /_kiro/relay/crews` | `{server: {name, portalUrl}, current, crews}`: `server.name` is the branded `product_name`; `portalUrl` the portal's `/crews` page (`null` with `hosted_ui` off). Each row is `{id, name, shared, role, state, connected, current}`, `shared` true when the Crew has any share, `role` `owner` or `teammate`, plus `ownerName` (a name, never an email) on a Crew the viewer does not own. The rows are the Crews the viewer may open now (`Store.can_open`: their own, and Crews shared with them or a group of theirs); `current` is the Crew on screen. `Cache-Control: no-store`. |
| `POST /_kiro/relay/open` | form body `crew=<crew id>` (`application/x-www-form-urlencoded`, at most 256 bytes): re-checks that the viewer may open that Crew (one 404 page for a Crew that does not exist and one they may not open), starts it when it is stopped, and answers `200` with a hand-off page that takes the browser to its one-time link, the same `redeem` URL the portal's `open` mints (`api_crews.mint_open`, audited `crew.open` with `from_crew`). `Cache-Control: no-store`, `Referrer-Policy: no-referrer`. |

Both are answered only for a browser **viewer session** (the `__Host-pcs_crew`
cookie, `pcs_crew` on a loopback `http` dev server). A request carrying
`Kiro-Relay-Authorization` is 403 `viewer_session_required`, and an embedded
session is 403 `embedded_session`: the console it is framed in decides what its
frame shows. A read whose `Origin` is not this Crew's own, or whose
`Sec-Fetch-Site` is not `same-origin` (or `none`), is 403 `origin_refused`; the open
must carry this Crew's own `Origin`, as every cookie-borne write through the viewer
leg must.

**Why a hand-off page and not a redirect.** The dashboard's CSP has
`form-action 'self'`, which also governs where a form submission may be redirected,
so a `303` to another Crew's host is blocked in the browser. The open instead
answers a small page under its own CSP: `sandbox allow-scripts` (an opaque origin,
so the page reads nothing of this Crew's origin and this Crew's code cannot reach
into it), `default-src 'none'`, one nonced script that replaces the location, a
`meta refresh` and a plain link as fallbacks, `frame-ancestors 'none'`,
`form-action 'none'`, `base-uri 'none'`. The page is the response to the top-level
form submission itself, so no script on the Crew's origin ever sees its body.

**What the Crew holds.** The person's portal session cookie is host-only on the
portal's host, and API tokens never reach a browser, so neither reaches a Crew's
page. The open's ticket is a bearer credential, so it never crosses as data a page
can read: the dashboard submits a plain form at the top level and the hand-off
page it answers takes the browser into the other Crew's origin. Code on a Crew's own origin can
read the list (names, whether each is shared, states, owners' names of Crews the person may open)
and can make the browser open one of them, exactly as the person could; it cannot
obtain a ticket, a session or a token for any other Crew.

The dashboard reads the list only on a Crew that knows it is hosted (`hosted` on
`GET /api/acp-backends`), and draws it as the top bar's Crew pill, at the top
left of the "Run a command" field
([shared-crew](shared-crew.md#team-crews-in-the-crew-switcher), "Private Shared
Crews servers: the Crew pill"). A Crew opened in a window of the desktop app
(below, "Where an opened Crew shows") switches in that window: the hand-off
page's navigation stays on the server's Crew domain. `test_private_crews_relay_viewer_crews.py` pins the list's access filter,
the refusals, the open's re-check, hand-off page and audit, and that neither path
reaches a connected Crew.

## 4. Sandboxes

### Profiles

`sandboxes.profiles` in the server config, each with `id`, `name`, `backend`
(`runner`), the Crew `image` (a profile with `isolation: process` needs none,
since its runner runs `join` itself), resources,
`env` (extra environment for the Crew, values from `env:`/`file:`/`vault:`
references, never inline secrets, and never `KIRO_API_KEY`: that is the Crew's
`run_as`), and `idle_stop_minutes`. A runner profile's `runner` section holds
`labels`, `isolation` and `pool`: a pool id puts its Crews on that pool's
runners only, and none puts them on the runners in no pool (a pooled, draining
or ephemeral runner never takes one). `sandboxes.default_profile` names the one
a new Crew takes.

Kubernetes and E2B hosting were removed
([rfc-private-crews-runner-pools](../../request-for-change/rfc-private-crews-runner-pools.md)).
A profile whose `backend` is one of `config.RETIRED_BACKENDS` still loads, with
`retired: true` and its own section unread, so a server upgraded with one in its
file starts. It is never a default (a retired `default_profile` falls to the
first usable profile), `POST /api/v1/crews` refuses it `backend_removed`, a
settings save that adds one or switches a profile onto one is refused
`backend_removed` (one already saved may stay), and the reconciler fails a Crew
on it with a detail saying to move it. `PATCH /api/v1/crews/{id}` `{profile_id}`
moves a Crew whose profile is retired or gone onto a usable one, forgetting its
old sandbox record and leaving it `stopped` (audit `crew.move`); a Crew on a
usable profile is refused `profile_in_use`, so a move never strands a live
sandbox. Nothing on the old Pod, claim or E2B sandbox is copied or deleted: the
server has no client left to reach it.

### The launch contract (`private_crews.sandboxes.base`)

Every backend starts the same thing: a container or VM that runs
`kirocrew private-crews join`, with this environment and nothing else secret:

| Variable | Value |
|---|---|
| `KIROCREW_PRIVATE_CREWS_URL` | the server's `public_url` |
| `KIROCREW_PRIVATE_CREWS_KEY` | the Crew's crew key for this launch |
| `KIROCREW_SHARED_CREW_PREVIEW` | `1`: any Crew can be shared at any time |
| `KIROCREW_HOME` | the Crew's data home on its persistent volume |
| `KIROCREW_PRIVATE_CREWS_EMBED_ORIGINS` | the server's `embedding.allowed_origins`, space-separated; always set, empty when none |
| `KIROCREW_PRIVATE_CREWS_RUN_AS` | `person:<owner member id>`, `owner:<member id>` or `service:<id>`: whose identity the Crew runs on (not a secret) |
| `KIROCREW_PRIVATE_CREWS_OWNER` | the owner's member id, which is their relay user ID: the one person the Crew binds as its relayed owner, who alone may sign its agent harness in (not a secret) |
| `KIROCREW_PRIVATE_CREWS_DRAIN_SECONDS` | the server's `sandboxes.drain_seconds`: how long the Crew lets running work finish when asked to stop (`kiro_crew.hosted_drain`; not a secret) |
| identity (secret half only) | `KIRO_API_KEY` from the owner's stored key, or the service account's `env`; it wins over a profile variable of the same name |

A profile's `env` is added to that table; its secret references are resolved
only at delivery, and a profile cannot override a contract variable. A backend
gets the public part as `LaunchSpec.env` and the secret part (the crew key, minted
by `store.rotate_crew_key`, the resolved references and the identity from
`run_as.identity_env`) only by calling `LaunchSpec.secrets()` at the moment it
hands them to the sandbox, so a key is never stored in plain text and a launch
that never happened leaves no working key. A runner's `start` takes the same
identity from the same function when it is claimed, so it never sits in the work
queue or a stored sandbox reference.
`repr` of a launch shows no secret. Every resource is named `kc-<crew id tail>`
(`sandbox_name`), and a backend refuses a name it did not mint.

`join` checks the environment (`https://` unless loopback, the key's shape, an
absolute data home, a run-as naming the owner or a service account) and stores the crew key in the Crew's secrets vault in the
owner-only data home (`secret://private-crews-crew-key`): the vault is a
sandbox-hidden leaf, so the agent the Crew runs cannot read the key that leases
its endpoint, where a plain file in the data home would be readable to it. On a
first run it seeds `agent.sandbox: auto`, plus the unsandboxed opt-in only when
`KIROCREW_ALLOW_UNSANDBOXED=1`. It settles the identity (`sandboxes.join_identity`):
a Kiro Crew sign-in stored in the Crew's vault wins over `KIRO_API_KEY`, so it is
removed (`KasLoginService.logout`) on every start on a service account and on any
start whose `KIROCREW_PRIVATE_CREWS_RUN_AS` differs from the last one, recorded
in `private-crews-run-as` in the data home; a start on the same owner keeps the
owner's interactive sign-in. A sign-out that fails stops the start. Nobody signs in
to Kiro through the relay inside a service-account Crew (section 2, "Signing a
hosted Crew's harness in"); a sign-in made some other way, on the sandbox itself,
is dropped at its next start. kiro-cli's own login,
which only a Crew whose `agent.acp_backend` selects kiro-cli uses, is outside
this; such a Crew reads `KIRO_API_KEY` directly. It then sets `tunnel.relay_enabled`,
`tunnel.relay_private_server_url` (the `public_url`: the Crew leases through the
Crew-host API with `host_lease`), `tunnel.relay_lease_credential` (that `secret://`
reference) and `tunnel.relay_lease_token_type` (`API_KEY`: a team Crew on a crew
key), and removes a `tunnel.relay_lease_url` or `tunnel.relay_lease_region` an
older launch wrote, through the locked config writer, and in the same write seeds the organization's
branding and embedding (below) and, when the launch carries `KIRO_API_KEY`,
`agent.kas_api_key_sign_in: true` (the default engine signs in with the key only
then; `join` never turns it off). It then runs `kirocrew gateway` in the foreground
with the key removed from its environment and `KIROCREW_SHARED_CREW_PREVIEW=1`. It never prints
the key.

What `join` seeds on every start (`sandboxes.join_seed`), each from the
least-privileged place that carries it:

* **Branding**, from the public `GET /api/v1/info` (cosmetic fields only, bounded
  read, no redirects, 10 s). It maps onto `dashboard.white_label`: `product_name`
  (the stock name becomes no name), `short_name`, `accent_color` → `theme_color`,
  `brand_accent`, `lock_theme`, `hidden_surfaces`, `support_url`,
  `show_powered_by`, and the logo, fetched from `logo_url` (a path on the server,
  or `https://`) and stored through the white-label asset store (`write_asset`:
  sniffed, capped, never SVG). Every field is written and managed, one the
  answer leaves out or sends as `null` as its stock value; a value the Crew's
  own rule refuses is skipped with a warning. Every field written is listed in
  `managed_fields`: **the organization's value wins**, the owner routes refuse
  it with 409 `white_label_managed`, and Settings > Branding shows it read-only
  ([white-label](white-label.md)). A server that cannot be read leaves the
  Crew's branding untouched; a logo that cannot be fetched or is refused
  keeps the stored one.
* **Embedding**, from `KIROCREW_PRIVATE_CREWS_EMBED_ORIGINS`, never from `info`:
  which consoles may frame a Crew is an access decision, so it travels only in
  the launch contract to the organization's own sandbox. `join` sets
  `dashboard.embedding.enabled` and `allowed_origins` to exactly that list (off
  when it is empty or unset) and leaves `components` and `allow_theme_overrides` to the
  owner. Each origin is re-checked with the Crew's own rule
  (`kiro_crew.embedding.origins`), so a bad value can only narrow. This is the
  least-privilege choice: the Crew allows framing by no origin the organization
  did not list, and an origin the owner added by hand does not survive a restart.

Both are read on every start, so a rename or a removed console reaches every
hosted Crew at its next restart, and neither stops a Crew from starting.

| Backend | Module | How a Crew runs |
|---|---|---|
| Registered runner | `sandboxes.runners`, agent `sandboxes.runner_agent` (engines in `sandboxes.runner_engines`) | A machine the organization runs `kirocrew private-crews runner` on registers with a one-time registration token (`POST /runner/v1/register`), keeps the runner token it gets in an owner-only state file, then long-polls `POST /runner/v1/poll` (at most 25 s, woken when work is queued) and answers with `POST /runner/v1/report`; every body is bounded and every decision audited. Queued work never holds a secret: the crew key is minted, and the profile's references resolved, when the runner claims a `start`, and travel in that one poll answer. The agent reports every item of a poll before it polls again, so work a runner still holds claimed when its next poll begins was lost with its poll answer: it goes back to the queue (a `start` then gets a freshly minted key), and after three claims fails with `lost` (audit `runner.work_lost`). Work an offline runner holds reads as that runner being offline. It runs each Crew as a container (`docker`/`podman`, on a bridge network of its own, `kc-...-net`, removed with the Crew; the secret environment goes through an owner-only env file deleted once the container starts, never argv) or, with `isolation: process`, a supervised `kirocrew private-crews join` under its own data home, with its own `HOME` beside it (`<state>/crews/kc-.../user`), so a harness that keeps its sign-in under the home keeps it with that Crew rather than in the runner user's home, where one person's sign-in would sign every Crew on the runner in. A process Crew starts from an allow-list of the runner's environment (`runner_engines.PROCESS_ENV_KEYS`: path, locale, time zone, temp folders, the Windows system folders, the interpreter's path, proxies and CA bundles) plus its launch environment, so a token the runner was started with does not reach the Crew's agent. A process Crew's gateway also gets `--port auto` (`PROCESS_GATEWAY_ARGS`, passed on by `join`), since it shares the runner's network; nothing outside the Crew needs that port, because the Crew reaches the server outbound and its relay leg dials the port the gateway reports binding (`KIROCREW_BOUND_PORT`). A container Crew keeps the default port in its own network namespace. Placement is sticky to the runner holding the Crew's volume; a new Crew goes to the least-loaded runner seen within 90 s whose labels include the profile's and which is under capacity. A runner's labels are its registration token's, or the ones it names at registration, each of which the token must grant (`403 labels_not_allowed` otherwise, the token left unspent): a label decides which Crews, and so whose launch secrets, the runner is sent, so only an admin grants one. A process runner serves one Crew for good (below). The agent backs off on failure and speaks `https://` to anything but loopback; a refused registration (a 4xx other than 408 or 429, such as `labels_not_allowed` or a spent token) ends it with exit 3 instead, since asking again gets the same answer. |

### A process runner serves one Crew

A process Crew runs as the runner's operating system user, and the agent sandbox's
credential masks follow the Crew's own `HOME`, so the Crew's agent (driven by any
member or teammate of the Crew) can read the runner's state file, `runner.json`,
and with it the runner token. That token claims every `start` placed on the
runner, and each claimed `start` carries that Crew's fresh crew key and its
identity (`KIRO_API_KEY` or a service account's `env`). Every other Crew's data
home on the same runner, with its local secrets and vault, would be readable too.
So a process runner holds one Crew, enforced on both sides:

- The server dedicates a runner to the first process Crew it places there, and
  only when no other Crew is placed on it in any state (a stopped one keeps its
  data home there). The dedication is `info.process_crew`, set by the server
  (`Store.dedicate_runner`) and kept by `Store.runner_seen` whatever the runner
  reports, and no Crew of any profile is placed on a dedicated runner afterwards,
  not even once the Crew is deleted. A stolen runner token therefore reaches that
  one Crew's own work, even when its holder reports container isolation.
- The agent registers a process runner with capacity 1 (`--capacity` above 1 is a
  usage error), and `ProcessEngine.start` refuses a Crew while another Crew's
  folder is in its state directory, so a runner that held several process Crews
  before this rule fails the second one's start with the reason.

After its Crew is deleted, delete the runner in the portal (its token stops
working) and register the machine again with a new state directory. The Crew can
still read its own runner token: with it, someone could claim or report that
Crew's own work, which hands them only what the Crew's agent can read already. Use
container isolation, or a machine or operating system user per Crew, where that is
not acceptable.

### Runner pools (`private_crews.pools`)

Design and phases: [rfc-private-crews-runner-pools](../../request-for-change/rfc-private-crews-runner-pools.md).
The package is `model` (settings, runner facts, requirements, demand: pure),
`placement` (which runner, pure, seeded), `store_pools` (the `PoolRecords`
mixin and schema step 2), `leases` (`LeaseService`), `runner_routes` (enrollment
and the runner-side routes) and `api` (the HTTP routes).

- **A pool** (`p-` id) is an admin's record: name, members (people and groups;
  `everyone` lets every active member in) and a settings document checked whole
  by `model.parse_settings`, which names the bad field (`invalid_settings`).
  Deleting one is refused `pool_in_use` while it has runners, live leases, or a
  sandbox profile naming it.
- **Enrollment.** A pool token is `enroll` (`pcs_pool_`, reusable, expiring,
  at most 16 live per kind) or `scale` (`pcs_scale_`, reads demand only). Only
  digests are stored. `POST /runner/v1/register` with `enrollment_token` joins
  the runner to the token's pool with the token's labels; a runner may not ask
  for labels the token does not grant (`labels_not_allowed`). Revoking a token
  with `?runners=true` also revokes every runner it enrolled.
- **Runner facts** (`os`, `arch`, `os_version`, `cpu`, `memory_gb`, `gpu`) come
  at registration and on each poll, folded to canonical names (`darwin` is
  `macos`, `aarch64` is `arm64`), bounded, unknown keys dropped. A lease's
  `requires` is matched against them; `facts_label` is what a picker shows.
- **Rotation.** `POST /runner/v1/rotate` answers a new runner token; the old one
  keeps working for `ROTATE_OVERLAP_SECONDS` (60) so a request in flight lands.
  A poll answers `rotate: true` once the token is `ROTATE_AFTER_SECONDS` (24 h) old.
- **Drain.** `POST /runner/v1/drain` (the runner, on SIGTERM) or
  `POST /api/v1/admin/runners/{id}/drain` stops new placements on a runner; its
  leases stay. A poll answers `draining`. Audit `runner.drain` / `runner.undrain`.
- **Leases** (`l-` id; kinds `workspace` and `aux`; states `waiting`,
  `starting`, `active`, `held`, `saving`, `parked`, `ended`, `failed`). `POST /api/v1/leases` plans
  across the pools given in order: a plan no pool can ever meet is refused
  `unsatisfiable` (409) with the missing fact, a person outside every pool gets
  `not_member` (403), and a plan with no free runner leaves the lease `waiting`.
  A placed lease queues `lease_start` work (the work row's `crew_id` is the lease
  id) and answers an exec secret (`pcs_lx_`) once. The runner's report turns it
  `active`. `release` holds it for the pool's `hold.minutes` (or ends it past
  `hold.per_person`), `resume` makes it active on the same runner, `DELETE` ends
  it, queueing `lease_end`. An `aux` lease is a runner a thread borrows for a step:
  it is capped by `aux.per_person`, and when it names a parent (a live lease of
  the same person, the thread's own) it ends with it (`parent_ended`); a thread
  on its own gateway borrows with no parent.
- **The sweep** (`LeaseService.sweep`, run by the `lease-sweeper` leader every
  `SWEEP_SECONDS` and on every change) ends expired holds, holds leases idle past
  `idle_minutes`, fails leases whose runner is revoked or unseen for
  `RUNNER_LOST_SECONDS` (`runner_lost`), and places waiting leases, recording
  each wait for the typical-wait figure `GET /api/v1/pools` shows.
- **Snapshots** (`pools.snapshots`, the runner's `sandboxes.runner_snapshots`).
  With `snapshots.enabled`, an expired hold makes the lease `saving`: the server
  mints a key, seals it (`lease_snapshots.key_sealed`, context
  `lease-snapshot:<id>`) and queues `lease_save`; the key rides only in the
  claimed item's `secrets`. The runner packs and encrypts the folder and uploads
  it with `PUT /runner/v1/snapshots/{id}` (the saving runner only, while pending,
  at most `MAX_SNAPSHOT_BYTES`); the server hashes it into
  `<home>/snapshots/<id>.snap`. A good report parks the lease (`parked`, no
  runner, until `parked_until`) and queues `lease_end` for the folder; a failed
  one ends it `snapshot_failed`. `resume` puts a parked lease back to `waiting`,
  and its `lease_start` carries `restore` so the runner `GET`s and unpacks it.
  A restored lease whose runner is lost parks again from its snapshot. Ending a
  lease deletes its snapshots; the sweep ends a lease parked past its retention
  (`snapshot_expired`).
- **Commands on a lease** (`pools.store_execs`, `LeaseService.exec`).
  `POST /api/v1/leases/{id}/exec` (the lease's owner only, admins included in
  that rule) queues `lease_exec` beside the lease's other work
  (`enqueue_work(supersede=False)`), wakes a held lease, audits `lease.exec`, and
  answers 200 once it finishes within `wait_seconds` (at most 55) or 202 to poll
  with `GET .../exec/{exec_id}?wait=`. The runner runs it in the background,
  lists it in each poll's `working` so the server does not reclaim it, and
  reports its exit code and the last 64 KiB of output; a timeout kills its
  process tree. Ending the lease fails its open commands and stops them.
  Where it runs is the tenant boundary: in a fresh container of the runner's
  `--lease-image` (only the folder mounted at `/workspace`, every capability
  dropped, no new privileges), or as the runner's own user with a scrubbed
  environment. The second can read what that user can, so the agent refuses a
  pool runner that has neither a lease image nor `--ephemeral` (its token only
  in memory) unless the operator passes `--unisolated-leases`, and every runner
  makes itself non-dumpable (`platform_compat.make_process_undumpable`) so a
  command cannot read its memory or environment.
- **Metrics** (`pools.metrics`, `pools.store_metrics`, `pools.api_metrics`).
  `GET /metrics` answers Prometheus text to a `pcs_metrics_` bearer token an
  admin mints (`POST /api/v1/admin/metrics-tokens`, at most 16 live, the secret
  in that answer only, revoked with `DELETE .../{id}`, both audited
  `metrics_token.*`); it is no member token and reads nothing else. An admin
  reads the same numbers as JSON at `GET /api/v1/metrics`, with each pool's wait
  p50 and p95 over the last hour. Series carry `pool` and `pool_name` and at
  most one bounded label (a state, a reason), never a person, a Crew or a
  folder. Gauges are read at scrape time: `pcs_leases{state}`,
  `pcs_leases_waiting`, `pcs_lease_oldest_wait_seconds`, `pcs_runners{state}`
  (`online`, `busy`, `draining`, `offline`), `pcs_runner_capacity_slots`,
  `pcs_runner_used_slots`, `pcs_pool_desired_runners`,
  `pcs_snapshot_stored_bytes`. Counters and the `pcs_lease_wait_seconds`
  histogram (request to placement) are `pool_counters` rows bumped in the
  database as things happen, so every server process reports one total:
  `pcs_lease_failures_total{reason}`, `pcs_holds_expired_total`,
  `pcs_runners_lost_total`, `pcs_snapshot_failures_total{direction}`,
  `pcs_runner_token_rotations_total`, `pcs_runner_auth_failures_total`.
  `deploy/private-crews/monitoring/` ships Prometheus alerting rules, a Grafana
  dashboard and the CloudWatch agent's Prometheus scrape for ECS;
  `test_private_crews_metrics` pins that they name only series the export writes.
- **Files around a command** (`pools.transfers`, `pools.api_transfers`). The
  lease's owner sends a gzip tar (`POST /api/v1/leases/{id}/uploads`, at most
  64 MiB, audited `lease.upload`; a lease keeps its newest four) and names it as
  the command's `upload_id`; the command's `collect` paths (at most 64, each
  relative and inside the folder) are packed once it ends. The runner fetches
  the upload (`GET /runner/v1/leases/{id}/uploads/{upload_id}`), unpacks it over
  the folder with `tarfile`'s `data` filter, runs the command, packs the
  `collect` paths (a path whose real location leaves the folder is skipped and
  named in the command's `detail`) and stores them
  (`PUT /runner/v1/leases/{id}/execs/{exec_id}/collected`, at most 64 MiB)
  before it reports; the owner reads them at
  `GET /api/v1/leases/{id}/exec/{exec_id}/collected`. Only the runner the lease
  is placed on may fetch or store, and only the owner (not an administrator) may
  send or read. The files live under `<home>/transfers/<lease id>/`,
  owner-only, and go when the lease ends.
- **A chat on a runner pool** (`pools.session_channel`, `sandboxes.session_host`,
  the contract in `private_servers.session_host_contract`). A chat whose person
  picked a pool runs its agent on the runner, so it keeps going while their
  computer is offline. The gateway takes a `workspace` lease for the chat; when
  the runner starts one it runs a **session host** for it: one harness process
  per session key over ACP (stdio, newline JSON), started in the lease's
  container (`runner_lease_shell.LeaseShell`, names only on `docker exec`, values
  from the client's environment) or folder, with `cwd` the folder, no MCP
  servers and no file or terminal client capabilities. The host dials
  `GET /runner/v1/leases/{id}/host` (runner token, that lease's runner only, a
  new leg replaces the old with close 4409) and redials with backoff; each
  client attaches at `GET /api/v1/leases/{id}/session` (the lease's owner, or
  whom the folder share's `admit` hook lets in; a held lease resumes; at most
  `MAX_CLIENTS_PER_LEASE`; audited `lease.session_attach`). The server strips
  `client`, `member`, `to` and `env` from a client frame, stamps the first two,
  and adds the sender's harness sign-in as `env` to `initialize`,
  `session/new`, `session/load` and `session/prompt` only. The host numbers
  harness notifications into `.kirocrew-host/history.jsonl` in the folder and
  replays them after a `hello`'s `since`; a harness permission ask goes to the
  prompting client, else any client of the sender, else the turn's `mode`
  (`trust` picks the first allowing option, `ask` holds it until the sender
  comes back). A prompt whose `env` differs from the running harness's restarts
  it and loads the session back. A host frame with `running` sessions keeps
  the lease from going idle. `GET /api/v1/leases/{id}/stream` is the plain
  command form: one command's stdio spliced to the owner over the runner's
  `/runner/v1/streams/{channel}` (`lease_stream` work, tag-byte frames,
  `private_servers.lease_stream_contract`).
- **Harness sign-ins** (`private_crews.harness_profiles`,
  `store_harness_profiles`, schema step 4). Each member keeps, per harness, the
  environment variables that sign it in (`GET /api/v1/me/harness-profile`,
  `PUT`/`DELETE .../{harness}`, API tokens allowed). Sealed with the server's
  secret box under `harness-profile:<member>:<harness>`; reads answer names and
  each value's `secret_hint` only; audits `harness_profile.set`/`.remove` carry
  names. At most 8 variables of 4,096 characters; a name that changes how a
  process starts (`PATH`, `HOME`, `LD_*`, `DYLD_*`, `PYTHON*`, `NODE_*`,
  `KIROCREW_*`, `GIT_*`, `SSH_*`) is refused. `suggested` lists each harness's
  declared `server_credential_env`. The person sets these from their own
  computer (`dashboard/handlers/private_server_harness_profile.py`, which can
  send this computer's vault secret or environment value of each name), and
  the server hands them to the session host only inside a frame's `env`.
- **The runner agent in a pool** (`sandboxes.runner_agent`,
  `sandboxes.runner_pool_agent`). `--enrollment-token` enrolls it; it sends its
  facts with every poll, rotates when a poll says `rotate`, keeps one owner-only
  folder per lease under `<state>/leases/<id>/work`, and with `--protect ecs`
  or `--protect kubernetes` keeps the platform from removing it while it holds
  a lease (ECS task scale-in protection; the pod's deletion cost). The first
  SIGTERM drains it (it exits once its leases end), a second exits at once.
  `--ephemeral` keeps the runner token in memory only and exits after its one
  lease; the server marks an ephemeral runner draining the moment it places a
  lease there and the sweep removes its row once it is quiet. `--engine none`
  holds leases only: the server places no Crew on a runner reporting it.
- **Isolation types** (`pools.runner_settings`, the agent's
  `sandboxes.lease_isolation`). A lease's commands run in one of three:
  `container` (a fresh `--lease-image` container per command, as above),
  `container_nested` (the same container with its own container engine, so the
  work can build and run containers) or `process` (the runner's own user, only
  with `--ephemeral` or `--unisolated-leases`). The agent reports the ones it
  can run as `info.agent.isolations`, its primary first (`--lease-isolation`,
  default `auto`: every one the machine can run), and how it nests an engine as
  `info.agent.nested` (`--nested`, default `auto`): `sysbox` (Docker with the
  `sysbox-runc` runtime: the nested container runs as its own root under that
  runtime's user namespace), `podman` (rootless Podman inside the lease
  container as uid 1000, with seccomp, AppArmor and the masked `/proc` paths
  lifted for that container and `/dev/fuse` and `/dev/net/tun` passed when the
  host has them; picked only when the runner itself runs as uid 1000, since that
  uid must own the lease folder) or `privileged` (only when the operator names
  it). `auto` picks Sysbox when Docker has it, else Podman. A nested command runs
  through the image's `kirocrew-nested-run`
  (`nested-run.sh` beside the runner image recipe), which starts the engine with its data
  under the lease folder (so images it pulls persist with the lease), points
  `DOCKER_HOST` at it, runs the command and stops the engine. The lease's
  isolation is chosen at placement and sent in `lease_start` (`isolation`); the
  agent keeps it beside the lease folder, outside what a snapshot packs.
- **Runner settings** (`api_runners`, `store_runners.update_runner`, schema step
  3). An admin names a runner, sets its slots (`capacity`, 1 to 256; a one-shot
  runner stays at 1) and the isolations it is offered for (`settings.isolations`,
  a subset of what its agent supports, `invalid_isolations` otherwise; `null` goes
  back to the agent's primary). Placement adds the offered isolations to the
  runner's facts as `isolations`, and a lease's `requires.isolation` (one or
  several) matches them: a lease asking for an isolation no runner in its pools is
  offered for is `unsatisfiable`. A lease that names none runs in the runner's
  first offered isolation. `recommended_capacity` is the runner's CPUs less one
  and its memory less 2 GB, divided by the heaviest offered isolation's footprint
  (`LEASE_FOOTPRINT`: one CPU and 2 GB for `container` and `process`, two and
  4 GB for `container_nested`), the smaller of the two, between 1 and 64; it is
  also what the agent registers with when `--capacity` is not given. Audit
  `runner.update`.
- **The static pool** (`pools.static_pool`). Every runner serves leases from a
  pool. One registered by hand with a registration token (`pcreg_`) joins the
  pool named *Static runners*, which the server makes at start and at the first
  registration (its id in `meta.static_pool_id`, `everyone` on), and which
  adopts any runner with no pool. It cannot be deleted (`static_pool`), shows
  `static: true` to an admin, and stays out of a member's list until a runner
  serves it. A Crew does not place on a static runner by its pool: its profile's
  labels still decide.
- **The runner image** (`deploy/private-crews/Dockerfile.runner`, entry point
  `runner-entrypoint.sh`). The Kiro Crew image plus Docker, Podman,
  fuse-overlayfs, slirp4netns and pasta, with subordinate ids for `kirocrew`,
  and the `aws` command line, so the same image runs the pool scaler. At
  start it picks the engine leases run in: the host's Docker when its socket is
  mounted, else its own `dockerd` (when the container is privileged or runs
  under Sysbox), else rootless Podman as `kirocrew` (when the host lets the
  container nest one), else none; `KIROCREW_RUNNER_ENGINE` overrides the pick.
  It then runs `kirocrew private-crews runner --engine <engine>` as `kirocrew`
  with the arguments it was given. `pools.commands` builds the commands an admin
  is shown: the CLI command (with `--lease-image`) and a `docker run` of the
  runner image (`KIROCREW_PRIVATE_CREWS_RUNNER_IMAGE`, default
  `ghcr.io/kirodotdev/kirocrew-runner:stable`) with `--privileged`, the host's
  hostname (so the runner is named for the machine) and a volume
  for its state.
- **Demand.** `GET /runner/v1/pools/{id}/scale` with the pool's scale token
  answers `model.demand`: `desired_runners = clamp(ceil((active + held + waiting
  + spare) / slots_per_runner), min, max)`, and `protected_runners`, the runners
  holding a lease, which an autoscaler must not remove (`protected_names`, their
  names). `kirocrew private-crews scaler` (`pools.scaler`) reads it and, with the
  `aws` command line, sets an ECS service's desired count (`--ecs-cluster`,
  `--ecs-service`) or an EC2 Auto Scaling group's desired capacity (`--asg`): it
  turns scale-in protection on for the group's instances whose runners are busy
  (a runner on the group is named for its instance id, `i-...`) before it sets
  the capacity, and off for the idle ones after. Without either it prints each
  answer as a JSON line.
- **What a member sees.** `GET /api/v1/pools` lists the pools they may use with
  their targets (distinct fact sets online), free slots, waiting count and typical
  wait, never the settings; `POST /api/v1/pools/preview` answers the plan a
  request would get without placing it.

### Network isolation

A container Crew runs on a bridge network of its own, so it does not reach another
Crew's container ports. What stays the operator's to close:

- **Cloud instance metadata from a runner's containers.** A bridge network still
  routes to `169.254.169.254`. On EC2 require IMDSv2 with a hop limit of 1
  (`aws ec2 modify-instance-metadata-options --http-tokens required
  --http-put-response-hop-limit 1`), so a container one hop away gets no answer,
  or drop it in the host firewall
  (`iptables -I DOCKER-USER -d 169.254.169.254 -j DROP`).
- **The runner host's own services.** A service listening on all addresses of the
  runner host is reachable from its Crews through the bridge's gateway. Bind such
  services to loopback or firewall the bridge ranges.
- **A process Crew** shares the runner host's network entirely.

### Reconciler (`private_crews.sandboxes.orchestrator`)

One loop compares each Crew's `desired` with what its backend reports and acts:
start a missing sandbox, stop one that should be stopped, mark a Crew `failed` with
the backend's reason after three failed starts in a row (and stop its sandbox);
only an explicit start resets the count. Each Crew is reconciled under its own
lock, so a pass and a start, stop or delete never interleave on it, and at most
`CONCURRENCY` Crews are in flight; the gate is taken before a Crew's task is made,
so a pass of thousands of Crews that need no backend call still yields the event
loop between them. A full pass runs every 30 s and on `wake()`; `wake(crew_id)`
reconciles that Crew alone at once (start, stop, restart and a runner's report
wake their own Crew), so a busy server does not re-read every sandbox per click.
A full pass reads each profile's sandboxes in one paged list call when the
backend offers `BatchStatusBackend.statuses` (runners read their own state
table) and asks `status` only for a Crew the list did not answer, whose row
changed since the list, or that the pass already acted on. Only the holder of the
store's `sandbox-reconciler` leader lease (90 s, renewed each pass, released on
close) reconciles, so two server processes on one database never act on one
sandbox twice. Its clock and the sleeper between passes are injected. A Crew is `running` only while it holds a host connection
(`hub.is_connected`, which the relay hub decides); a sandbox up without one is
`provisioning` or `starting`. A connected Crew with no relayed request (and no
new connection) for `idle_stop_minutes` is stopped and its `desired` set to
`stopped` (`0` turns this off); the next `open` starts it again. The relay hub
notes a Crew's activity in memory (at most once per 30 s per Crew) and writes the
noted Crews' `last_activity_at` in one statement every `TOUCH_FLUSH_SECONDS`
(5 s) and when it closes. While connected, a backend that offers `keepalive`
(`sandboxes.base`) is asked to keep the sandbox alive, at most once per keepalive
period. An unknown or retired profile or a missing backend, or an identity that cannot be used (section 2), makes the Crew
`failed` with a detail that names it. `restart` stops a sandbox that is up and
sets `desired` running, so the next pass launches it with what the Crew is set
to now. Delete removes the
sandbox and its storage, closes the host connection, revokes the crew key and
drops the record; a backend that fails keeps the record, `failed` with the reason,
so nothing the server created is forgotten. Every lifecycle step is an audit row.

### Draining before a stop (`sandboxes.orchestrator`, `relay.restarts`, `kiro_crew.hosted_drain`)

A stop, an idle stop and a restart (which covers a run-as change: it applies at
the restart that follows) of a Crew whose host connection agreed `crew-drain`
drain it first. `sandboxes.drain_seconds` (default 600, 0 to 86400; 0 stops at
once) bounds the drain; it reaches the Crew in its launch environment, so a Crew
started before a change keeps its old bound until its next start.

* **The server.** The reconciler sets the Crew `draining`, audits
  `crew.draining`, and runs the drain as a task of its own
  (`RelayHubImpl.drain` → `relay.restarts.Restarts.drain`), so neither the
  Crew's lock nor a reconcile slot waits on it. The hub sends `crew-drain` with
  the time left and waits for `crew-drained`, bounded by the drain plus
  `DRAIN_ANSWER_MARGIN_SECONDS` (30 s). A connection that ends meanwhile and
  comes back within `RECONNECT_GRACE_SECONDS` (30 s) is asked again with the time
  left; one that stays away ends the wait as `disconnected`. When the wait ends
  the task audits `crew.drained` with its outcome and wakes the Crew, and the
  next pass stops it. While it drains the sandbox is kept alive as a running one
  is, and the relay
  hub leaves `draining` in place when its connection comes and goes. A start
  while a stop drains turns it into a restart; a stop while a restart drains
  stops it. Deleting a Crew, giving up on one that keeps failing, and a Crew
  with no connection never drain. A server that restarts mid-drain asks again
  (the Crew joins the drain it is running).
* **The Crew.** `restart_admission.wire` gives a Crew whose launch names a bound
  a `HostedDrain`, and `dashboard.server_runtime.tunnel` publishes its handler
  to the relay client, which offers `crew-drain` only on a host connection
  leased from this server (`host_lease`). A drain takes the
  gateway's update pause (holder `"hosted_drain"`, unless another step holds it),
  so no new turn starts and a channel message is spooled as during an update,
  then polls `_in_flight_work_counts` (running turns, sub-agents, workflows,
  tasks) until it reads zero (`drained`) or the bound runs out (`timeout`). With
  nothing running it answers at once. Running work is never cut by the drain
  itself; what the bound leaves running is cut by the stop that follows. A drain
  the server asked for that no stop follows gives admission back after
  `RELEASE_AFTER_SECONDS` (300 s).
* **A stop nobody asked to drain.** SIGTERM (a Pod deleted by hand, a runner
  shutting down, `docker stop`) runs the same drain before the shutdown
  (`gateway_runtime.exit_path`, `hosted_drain.begin_shutdown`); once a
  server-asked drain has ended, SIGTERM shuts down at once. So every backend
  gives a stop the drain plus `STOP_MARGIN_SECONDS` (the gateway's bounded
  shutdown plus 10 s) before it kills: a container's `--stop-timeout` (read back
  at `stop`) and a process Crew's terminate grace
  (`sandboxes.base.launch_stop_grace`).

### Holding viewers across a restart (`relay.restarts`, `relay.viewer_leg`)

A restart opens the hub's restart hold for `sandboxes.restart_hold_seconds`
(default 180, 0 to 900; 0 holds nothing) just before it stops the old sandbox,
and the hold ends when the new sandbox's host connection is ready or the window
passes. The hold is in memory, per endpoint, on the server process that runs the
reconciler. During it:

* **Held:** a viewer HTTP request (any method, the body included) that finds no
  host connection waits for the new one and is then relayed to the new Crew.
  Access is checked again when it is relayed. Nothing is buffered: the body stays
  in the viewer's connection until then. One request waits at most
  `HOLD_WAIT_MAX_SECONDS` (120 s) and the window, and at most `HELD_PER_CREW`
  (32) requests per Crew and `HELD_TOTAL` (1024) in all wait at once.
* **Refused visibly:** a request past any of those bounds, or whose wait runs out,
  gets 503 `crew_restarting` with `Retry-After: 5` (a page that refreshes itself
  for a browser navigation). A dashboard send refused so keeps its text in the
  composer, with a message saying the Crew is restarting.
* **Not held:** WebSockets. Every viewer WebSocket the old connection carried
  closes with `4412 crew restarting` (`CLOSE_CREW_RESTARTING`), and an upgrade
  during the hold is accepted and closed the same way. The dashboard reads 4412
  as "Restarting… back in a moment", not "Gateway offline", and keeps
  reconnecting; a 4404 after it (the hold ended without a new Crew) brings back
  the generic wording.
* **Not held either:** a request in flight on the old connection when it closes
  (it fails as any cut request does), anything during the drain itself (the Crew
  is still connected and answers: a dashboard send is answered 503
  `crew_restarting` by the Crew, so the composer keeps it, and a channel message
  is spooled and delivered by the new Crew), and anything during a plain stop.

### What people see

Every dashboard tab of a draining Crew gets the tier-0 `crew_restart` frame
(`{phase, reason, remaining_seconds}`; `phase` `draining` or `restarting`,
sent again to a socket that connects meanwhile), and the shell shows
`CrewRestartBanner` across the top of its content column: "This Crew is restarting. Your work in progress will finish
first." (or "is stopping") while it drains, then "Restarting… back in a moment"
through the gap. The Crew list's `restarting` field (true while a Crew wanted
running is draining or held) shows the card as "Finishing current work", then
"Restarting", until the new Crew connects, in both the React portal
(`CrewStateBadge`) and the hosted portal (`statePill`).

## 5. API

The JSON API is the boundary the portal and any embedding console build on, under
`/api/v1`, described at `/api/v1/openapi.json`. A browser authenticates with the
session cookie `__Host-pcs_session` (and sends `X-PCS-CSRF` on every write, the
value `GET /api/v1/me` returns); a program authenticates with
`Authorization: Bearer pcs_pat_...`, a member API token. Errors are
`{"error": {"code", "message"}, "code"}`; the top-level `code` repeats the
nested one for clients written to the dashboard's error contract.

| Route | Who | What |
|---|---|---|
| `GET /api/v1/info` | anyone | branding, sign-in providers, `hosted_ui` |
| `GET /api/v1/me` | member | the member, their role and the CSRF value |
| `GET /api/v1/crews` | member | Crews they own and Crews shared with them |
| `POST /api/v1/crews` | member | create (`name`, `profile_id`, `run_as`, `folder` for a shared folder) |
| `GET/PATCH/DELETE /api/v1/crews/{id}` | owner, admin | read, rename or change `run_as` (`{crew, restart_needed}`), delete |
| `POST /api/v1/crews/{id}/restart` | owner, admin | stop the sandbox and start it again with the Crew's current settings |
| `GET /api/v1/run-as` | member | the `run_as` choices the caller may make for a Crew of their own (`person` first, then `owner`, then service accounts) and the default; whether they stored a Kiro key |
| `GET /api/v1/me/kiro-key`, `PUT`/`DELETE` (session only) | member | the caller's own Kiro API key: `{set, hint, updated_at}`, store or replace, remove |
| `POST /api/v1/crews/{id}/start`, `/stop` | owner, admin, teammate (start only) | set `desired` |
| `POST /api/v1/crews/{id}/open` | anyone who can open it | `{url}`: the one-time link, starting a stopped Crew; embedded with `embed_origin` |
| `POST /api/v1/crews/{id}/access-token` | anyone who can open it | `{access_token, expires_in, renew_in_seconds, endpoint_id}` for a running, connected Crew: a machine viewer's token (section 3, "Crew-host API") |
| `GET/POST /api/v1/crews/{id}/shares`, `DELETE .../shares/{share_id}` | owner, admin | list, add (409 `personal_credentials_unconfirmed` unless confirmed, section 2), remove |
| `GET /api/v1/crews/{id}/credentials` | owner, admin | what a teammate's agent could reach once the Crew is shared: `{credentials:[{id, harness?}], reported_at}`, labels only |
| `GET /api/v1/directory?q=` | member | people and groups to share with |
| `GET /api/v1/profiles` | member | sandbox profiles |
| `GET/POST/DELETE /api/v1/tokens` | member | their API tokens |
| `POST /api/v1/connect/token` | anyone holding a connect code and its PKCE verifier | a member API token for a Kiro Crew client (below) |
| `GET/PATCH /api/v1/admin/members` | admin | list, change role or status |
| `GET/POST/DELETE /api/v1/admin/runners`, `POST /api/v1/admin/runners/registration-tokens` | admin | runners (a row's `load` counts its Crews and its pool's leases; `pool_name` names the pool it enrolled into) |
| `GET /api/v1/admin/audit` | admin | the audit log |
| `GET/POST /api/v1/setup` | anyone, only before the first admin | first boot (section 8) |
| `POST /api/v1/me/password` | local member, session | change their own password |
| `GET /api/v1/admin/settings`, `GET/PUT/DELETE /api/v1/admin/settings/{section}` | admin | settings sections (section 8) |
| `POST /api/v1/admin/settings/sign_in/test` | admin | try a provider before saving it |
| `GET/POST /api/v1/admin/settings/users`, `POST .../users/{member_id}/reset` | admin | local accounts |

Every admin route that writes (`PATCH` a member, a runner's `DELETE`, a
registration token, an account, a reset, a settings save, revert or provider
test) is session only: an API token, an admin's included, is refused
`session_required`. A token that could create an admin account, promote a
member or add itself to `auth.admins` would turn one leaked token into a
permanent way in, as a token that could mint tokens would.
`test_every_admin_write_needs_a_browser_session` holds every such row to it.

The portal (`private_crews.portal`) is two things, both built only on this API.

**The portal page** is the Kiro Crew web app itself: a second Vite entry,
`website/private-crews.html` with its code in `website/src/privateCrews/`, built
by `npm run build` into `kiro_crew/static/dist/` beside the dashboard's
`index.html` and sharing its hashed `/assets` chunks. With `hosted_ui` on, the
server answers every portal address (`portal.SPA_PATHS`: `/`, `/sign-in`,
`/setup`, `/set-password`, `/crews`, `/crews/<id>/open`, `/keys`, `/machines`,
`/admin/...`)
with that page, the organization's `product_name` HTML-escaped into its
`kirocrew-product-name` meta and its title, and its `accent_color`, `mascot`
(`on`/`off`) and `logo_url` into the `kirocrew-brand-accent`,
`kirocrew-mascot` and `kirocrew-logo` metas, so the boot screen and the first
paint already wear the organization's colour, mark and ghost before the
branding read lands, under the page's own
Content-Security-Policy (`portal.page_policy`: scripts and connections
same-origin with no inline script, inline styles allowed for the app's motion
and overlay libraries, images from `data:`, `blob:` and the logo's `https`
host, `frame-ancestors` as below). `/assets/<file>` (immutable), `/fonts/<file>`
and the icons come from the build, each resolved per request inside it, so `..`
and a link out of the build answer 404; `/logo.png` is the packaged product
logo. With no build on disk the page is a short plain notice saying to build
the frontend; the API and the components work without it.

The page is the dashboard's own components, not a copy: the shell is the
dashboard's rail (`RailBrandToggle`, its nav rows and card classes, the
account row pinned at its foot as the dashboard's Account & Settings row) and,
on a phone, its topbar and drawer (`MobileNavGlyph`, `MOBILE_NAV_WIDTH`);
every page header leads with that page's own ghost (`CrewAvatar` over the
avatar poses and tiles, `privateCrews/art.tsx`), with `StatCard` rows, the
dashboard's empty-roster hero for an empty page and card-shaped skeletons while
loading; with the mascot off the ghosts become the page's icon on an accent
tile and the empty states the plain `EmptyState`; the gate screens compose
`KasLoginGate`'s scrim, panel and `ShellAside`; pages use `PageHeader`, `Btn`,
`SearchInput`, `PanelSectionHeader`, `EmptyState`, `ErrorNotice`,
`ConfirmDialog`, `Modal`, `SegmentedControl`, `SimpleSelect`, `SecretField`,
`CopyCommand`, `StatusNotice` and `Badge`; Settings is `SidePanelLayout` with
`SettingsCard`, each tab under its own ghost header, a leave guard
(`useSidePanelLeaveGuard` plus `beforeunload`) asking before unsaved edits are
dropped, and dialogs that mark required fields and say under the field why a
value was refused (a SAML or OIDC provider whose last test failed asks before
it is kept); Crew faces are `CrewAvatar`; the account
menu is the Radix dropdown the dashboard uses; toasts are
`FileMenuResultToastFrame`. Every string is in the web app's catalog under
`privateCrews.*`, data comes through React Query, dates through
`i18n/format.ts`, and the theme is the dashboard's, light or dark. The
organization's branding is mapped onto the dashboard's white-label seam
(`BrandingValueProvider`, [white-label](white-label.md)): `accent_color` becomes
the dashboard's brand accent (`applyBrandAccent`, so an embedding host's tokens
still win over it), `logo_url` the rail logo, `support_url` the account menu's
help link, `mascot` the ghosts. The app routes among its addresses in the
browser; a link from before this page (`#/crews`, `#/tokens`,
`#/admin/settings/<section>`, `#/open/<id>?path=`, `#/set-password?token=`) is
moved onto today's path on load, so the one-time password link keeps its token
in the fragment, out of the server's and a proxy's logs.

Opening a Crew from the Crews page opens a new tab on the portal's own
`/crews/<id>/open`, which holds the portal's themed loader while a stopped Crew
starts and only then hands the tab to the Crew's one-time link. An
administrator whose server is not ready yet sees a setup card on the Crews page
instead of a welcome: sign-in providers, a sandbox profile, an online runner
(when a profile uses runners) and a first Crew, each ticked from the server's
own state and linking to where it is done; it leaves once every step is done
or it is dismissed on that browser. The audit log reads each entry as a
sentence with the names from the response's `labels`, keeps the raw action and
ids on hover, and filters by actor and action category. Every action the server
writes has a sentence (`AuditPage.ACTION_KEYS`, pinned against the server's
`audit` calls by `test_private_crews_audit_labels.py`); only an action a newer
server writes shows as recorded.

**The components** are framework-free Web Components (ES modules, shadow DOM, no
build step) under `portal/static/`. `/portal/<file>` serves them always, with
`Access-Control-Allow-Origin: *` so a console on another origin can import
`/portal/embed.js` and place single elements (`<kc-crew-list>`,
`<kc-share-dialog>`, `<kc-admin-runners>`...), even with `hosted_ui` off. Files
come from a manifest read at start, so no request path reaches the filesystem.
Every string sits in `strings.js`, every color and size in a custom property
(below), and every action fires a cancelable `kc-*` event a host can take over.

**Theming the components.** Their public styling surface is the dashboard's
own theme tokens ([theming-contract](../../../website/docs/theming-contract.md)),
so a host page sets on an ancestor (or `:root`) the same tokens it passes to the
embed SDK's `setTheme({tokens})` ([embedding](embedding.md)), and the elements
look like the dashboard by default. Each token's default is the dashboard's
stock Kiro palette (`kiro-light`, or `kiro-dark` under
`prefers-color-scheme: dark`); `test_private_crews_portal.py` pins every name
to the `setTheme` allowlist and every default to those palettes.

| Token | What it styles |
|---|---|
| `--bg` | the toast's text, and what a few tints mix toward |
| `--card` | panels, dialogs, inputs, buttons |
| `--bg-accent` | table heads, chips, code blocks, dialog footers, skeletons |
| `--bg-hover` | hovered buttons, rows and menu items |
| `--panel` | a sidebar surface (`--kc-sidebar`; no shipped element paints one yet) |
| `--text` | body text |
| `--text-strong` | headings, labels, emphasized cells; the toast's fill |
| `--muted` | hints, secondary text, neutral status pills |
| `--border` / `--border-strong` | dividers and panel edges / input and button edges |
| `--accent` | primary buttons, focused inputs, links (mixed toward the text), the boot ring |
| `--accent-fg` | text on an accent fill |
| `--accent-hover` | a hovered primary button |
| `--accent-subtle` | the focus halo, avatar and empty-state tiles |
| `--ring` | the keyboard focus outline (unset: `--accent`) |
| `--ok` / `--warn` / `--danger` / `--info` | status pills, banners and toasts |
| `--danger-fg` | text on a danger fill |
| `--shadow-sm` / `--shadow-md` / `--shadow-lg` | buttons and panels / Crew cards and the sign-in and setup panels / dialogs, menus and toasts |
| `--font-body` / `--mono` | the text face / code and IDs (not `setTheme` tokens) |

The older `--kc-*` names keep working as aliases (`--kc-bg`, `--kc-surface` for
`--card`, `--kc-surface-2` for `--bg-accent`, `--kc-surface-hover` for
`--bg-hover`, `--kc-sidebar` for `--panel`, `--kc-fg` for `--text`,
`--kc-fg-strong` for `--text-strong`, `--kc-muted`, `--kc-border`,
`--kc-border-strong`, `--kc-accent`, `--kc-accent-fg`, `--kc-accent-hover`,
`--kc-accent-subtle`, `--kc-focus` for `--ring`, `--kc-ok`, `--kc-warn`,
`--kc-danger`, `--kc-danger-fg`, `--kc-info`, `--kc-shadow-sm`, `--kc-shadow`
for `--shadow-md`, `--kc-shadow-lg`, `--kc-font` for `--font-body`,
`--kc-font-mono` for `--mono`), and **a `--kc-*` name wins over the dashboard
token it aliases**: it names only these elements, so a page can keep a generic
`--bg` of its own and still give them another. What has no dashboard token stays
`--kc-*` only: `--kc-accent-text`, `--kc-neutral`, `--kc-backdrop`, the radii,
`--kc-space`, `--kc-font-size`, `--kc-content-width` and `--kc-sidebar-width`.
The flip side of generic names is that a host page that already defines
`--text` or `--border` for itself themes the elements with it; a `--kc-*` value
overrides that.

The organization's `accent_color` from `GET /api/v1/info` (read once per API
client by the first element connected, and again by the sign-in element) is
derived into the accent family by the dashboard's own code: `brand-accent.js` is
a byte-for-byte copy of `website/src/whiteLabel/brandAccentCore.js`
([white-label](white-label.md), "Brand accent"), and `brand.js` paints its light
and dark families into one sheet every element adopts after the theme. Its
values sit between a host's tokens and the stock defaults, so the order is
`--kc-*`, then the dashboard token, then the organization's colour, then the
Kiro palette, as on the dashboard, where an embedding host's tokens beat the
brand accent. `website/src/whiteLabel/brandAccentParity.test.ts` and
`test_private_crews_portal.py` fail while the copy differs from its source.
`brand_accent` does not gate it: that switch says whether a hosted Crew's
dashboard paints the colour, and the portal always shows its own organization's
colour, on its React page and in the components alike.

**The ghost mascot.** The portal page draws the dashboard's ghosts with the
dashboard's own components: `GHOST_POSE_ICONS` in a `SwapCarousel` while a page
loads, `LookingGhost` on the sign-in and setup screens with its eyes following
the pointer, `OnboardingChapterShell`'s floating ghosts in their side panel,
`FirstRunConfetti` when the first administrator finishes setup and when a
person's own Crew first comes up running (`localStorage` remembers it per
Crew, so it happens once), and `CrewAvatar` as each Crew card's face, moving
with the Crew's state. The components carry the same art, copied byte for byte
into `portal/static/assets/` (`ghost-poses/` from `website/src/assets/ghost-poses`,
`avatar-poses/` from `avatarPoses`, `onboarding/` from `onboarding`), and
`test_private_crews_portal.py` fails when a copy drifts from its source; their
motion is re-implemented without a framework:

| Component | Dashboard source | Where it shows |
|---|---|---|
| `ghostAside`, `floatingGhost` (`ghost-elements.js`, `ghost-art.js`) | `OnboardingChapterShell` | the side panel of the sign-in and setup elements |
| `kc-looking-ghost` | `LookingGhost` | the sign-in and setup mark; the eyes follow the pointer on a spring |
| `kc-ghost-confetti` | `FirstRunConfetti` | the first administrator finishing setup; a person's first Crew coming up |
| `kc-ghost-loader` | `SwapCarousel` | an element still loading |
| `kc-crew-avatar` (`crew-avatar.js`) | `CrewAvatar`, `crewIconMotion.css` | the Crew card's face |
| `emptyArt` | the dashboard's empty-state ghosts | empty lists and errors |

Under `prefers-reduced-motion: reduce` nothing moves, as on the dashboard.
Branding decides the rest: with `mascot` off there is no confetti, the loader
is a spinner, `LookingGhost` draws the product's initial, and Crew faces are
initials on a tile; with an `accent_color` the page takes the accent, so a
white-labelled server keeps the ghosts in its own color or turns them off.

Sign-in: `GET /auth/login?provider=<id>&next=<path>` (OIDC authorization code with
PKCE, `state` and `nonce`), `GET /auth/callback`, `POST /auth/logout`.
`POST /auth/dev-login` (form fields `email`, `name`) exists only with
`auth.dev_login`, which the config allows only for a loopback `public_url`. A
server whose `public_url` is plain `http://` on loopback names its session cookie
`pcs_session`, without `Secure`, because browsers refuse a `__Host-` cookie that is
not `Secure`; every other server uses `__Host-pcs_session`.

SAML 2.0 sign-in (`private_crews.saml`, `saml_metadata`, `web_auth_saml`,
config read by `config_saml`). A provider entry with `"type": "saml"` (the
default type is `"oidc"`, so older configs read unchanged) names its IdP by
exactly one of `metadata_url` (`https://`, read at sign-in and cached for an
hour), `metadata_file` (absolute path, read at start), or inline
`idp_entity_id` + `sso_url` + `idp_certificate` (PEM text or `file:/path`, one to
eight certificates for a rollover); `idp_entity_id` may also pick one IdP from
an aggregate. Optional: `sp_entity_id` (default
`<public_url>/auth/saml/<id>/metadata`), `email_attribute`, `name_attribute`,
`groups_attribute` (unset: the common names, such as `email`/`mail`, the Entra
claim URIs and `urn:oid:` names), `allowed_domains`, `allowed_groups`,
`admin_groups` (the same `admit` as OIDC), `want_assertions_signed` (default
true) and `clock_skew_seconds` (default 120, at most 600). Verifying a signature
needs the optional `private-crews-saml` extra (`signxml`), imported lazily: an
OIDC-only server runs without it, and a config naming a SAML provider without it
fails at start with the `pip install` command.

| Route | What |
|---|---|
| `GET /auth/login?provider=<id>&next=` | an unsigned `AuthnRequest` on the HTTP-Redirect binding (raw DEFLATE, base64), with a `RelayState` |
| `POST /auth/saml/<id>/acs` | the assertion consumer service, HTTP-POST binding; verifies and admits, then `303` to finish |
| `GET /auth/saml/<id>/finish?done=` | creates the member and the session in the browser that started the sign-in |
| `GET /auth/saml/<id>/metadata` | this server's SP metadata (entity id, ACS, `WantAssertionsSigned`) |

The request id, provider and `next` stay on the server for ten minutes, keyed by
the `RelayState`, with the digest of the same login cookie an OIDC sign-in sets.
The ACS is a cross-site form post from the IdP's page, so it has no CSRF header
or `Origin` check, and it sees no `SameSite=Lax` cookie (the login and session
cookies are `Lax`; `__Host-` names need `Secure`, which a loopback `http://`
trial cannot set, so `SameSite=None` is not an option). What protects it is the
response: signed by the configured IdP, for this audience and recipient,
answering a request id this server issued, once. The binding to the browser is
the finish hop: a top-level `GET` after a `303` carries `Lax` cookies, and finish
completes only when the login cookie matches the one recorded at the start, with
a one-time handle that lives two minutes. A response captured from one person's
sign-in and posted from another browser therefore signs nobody in there.

What a response must show: no `EncryptedAssertion` (refused with its own message;
decryption is not implemented) and exactly one `Assertion`; a signature checked
by signxml against the configured certificates only (never one inside the
document; SHA-1 refused; the certificate must be valid at the injected clock's
time); the assertion signed itself unless `want_assertions_signed` is false and
the `Response` is signed. Everything is then read ONLY from the subtree signxml
returns as signed, which must be the very element whose signature was checked, so
a wrapped or duplicated assertion is never read (signature wrapping). Then:
`StatusCode` Success; on a signed `Response`, `Destination` equal to the ACS URL,
`InResponseTo` equal to the pending request id and `Issuer` equal to the IdP; on
the assertion, `Issuer` equal to the IdP, `Conditions` times within the skew,
every `AudienceRestriction` naming the SP entity id, a bearer
`SubjectConfirmation` with `Recipient` the ACS URL, `InResponseTo` the request id
and `NotOnOrAfter` not passed, and a `NameID` that is not transient. An accepted
assertion id is kept in a bounded in-memory set until it would have expired, so
a replay is refused. A document carrying a DTD is refused before parsing, and the
parser resolves no entity and reaches no network. IdP-initiated sign-in (a
response answering no request) is refused. Metadata signatures are not checked:
the operator's file or `https://` URL is the trust. Identity: subject is the
`NameID`, issuer the IdP's entity id; the email comes from the email attribute,
else from an `emailAddress`-format `NameID`, and counts as verified, because the
assertion is signed by the organization's own directory the operator configured
(an IdP whose users can edit that attribute should admit by `allowed_groups`).

Sign-in rules (`private_crews.oidc`, `private_crews.web_auth`): discovery must
publish the configured issuer; the ID token is verified against the provider's
JWKS (RS256, ES256, PS256 only), with `iss`, `aud` (and `azp` when there are
several audiences), `exp`/`iat`/`nbf` within a small skew and the login's `nonce`.
An email counts for admission (`allowed_domains`) and for `admins` only when
`email_verified` is true; otherwise it is a display label. `allowed_groups` and
`admin_groups` read the provider's groups claim. The state, nonce and PKCE verifier
stay on the server for ten minutes, keyed by a cookie, so a callback completes only
in the browser that started it. The table of started sign-ins (OIDC and SAML
alike, `web_auth.PendingLogins`) holds at most 2000, and at most 20 from one
client address (an IPv6 /64): an address over its share loses its own oldest,
and a full table loses the oldest of the address holding the most. A flood of
`GET /auth/login` therefore displaces the flood, never a person's own sign-in
that is waiting on their identity provider.

Response shapes the portal codes against (`private_crews.api`, one route table
that both registers the routes and generates `openapi.json`):

* `GET /api/v1/info` → `{api_version, product_name, accent_color, logo_url,
  short_name, brand_accent, lock_theme, hidden_surfaces, support_url, show_powered_by,
  mascot,
  public_url, providers:[{id,name}], dev_login, local_login, setup_required,
  hosted_ui}`, a text field `null` when unset. SAML providers are listed like
  OIDC ones; the portal shows a button per provider, each starting at
  `/auth/login`. It is public, so it carries cosmetic fields only and never an
  access decision such as the embedding origins.
* `GET /api/v1/me` → `{member:{id,email,name,role,status,provider,groups}, csrf}`.
* A Crew is `{id, endpoint_id, name, owner_id, owner:{id,name,email},
  profile_id, run_as, run_as_label, desired, state, state_detail, connected,
  restarting, url, access, can_open, shared_with_you, share_count,
  look:{pose,bg}, created_at, updated_at, last_activity_at}`, `restarting` true while
  a Crew wanted running drains or is held across a restart (section 4), `access` being `owner`,
  `teammate` or `admin` (what the caller may do), `shared_with_you` true when a share
  names the caller or their group, an admin included (the portal then lists the Crew
  under "Shared with you", counts it there and draws no Admin access badge, while the
  admin keeps managing it; an admin opens only a Crew shared with them), `run_as_label` `Each person`, the owner's name or the service account's,
  and `look` the ghost face the portal draws: the dashboard's
  name-seeded default icon (`crew_avatar_seed.default_icon_avatar`), so a name
  gets the same pose and tile on both; `GET /api/v1/crews` → `{crews}`. A stranger gets 404, never 403.
* `POST /api/v1/crews/{id}/open` takes `{path?}` (starts with `/`, no `//`, no
  `/_kiro/`, no control character) and answers `{url, expires_in, crew}`, `url`
  being the Crew's `/_kiro/relay/redeem?ticket=...`. An embedded open takes
  `{embed_origin, component?, components?}` instead: `embed_origin` must be in
  `embedding.allowed_origins` (403 `origin_not_allowed`; 400 `invalid_origin` when
  malformed), `component` (default `chat`) is where it lands and `components` the
  others it may reach; `component` or `components` without `embed_origin`, or
  `path` with it, is 400. The audit row names the origin and components.
* Shares: `{shares:[{id, grantee_type, grantee, label, member?, created_at}]}`,
  `member` being `{id,name,email}` for a member share and `grantee_type` `email`
  for a pending one; a share is added with one of `member_id`, `email` or `group`
  (`<provider>:<group>`; an email no member signs in with is kept pending; 400 `invalid_email` when it
  is not an address), plus `confirm_personal_credentials: true` when the Crew
  holds its owner's credentials (section 2).
* `GET /api/v1/directory?q=` → `{members:[{id,name,email}], groups}`, each group
  as `<provider>:<group>`.
* Tokens: `{tokens}`; `POST {name}` → `{token, secret}`, the secret shown once.
* `POST /api/v1/admin/runners/registration-tokens` `{labels?, isolation?}` →
  `{token, labels, isolation, command, docker_command, expires_at}`, `command`
  being `kirocrew private-crews runner --server <public_url> --token <token>
  --lease-image <runner image>` plus `--labels <a,b>` and `--isolation <x>` when
  given, and `docker_command` the same runner in the runner image
  (`pools.commands`). A pool's `enroll` token answers both too, and its `scale`
  token answers `scaler_commands` (`ecs`, `ec2`) beside `scaler_command`.
* `GET /api/v1/admin/runners` → `{runners}`; `GET /api/v1/admin/runners/{id}` →
  `{runner}` with its live `leases` (each with `owner_label`); `PATCH` the same
  with `{name?, capacity?, isolations?}` → `{runner}`. A runner's view adds
  `load`, `online`, `pool_name`, `isolations` (`supported`, `offered`, `chosen`,
  `nested`) and `recommended_capacity` to the record.
  `GET /api/v1/admin/audit?before=&limit=&target=&actor=&action=&since=&until=` →
  `{entries, next_before, labels}`, `action` a prefix such as `crew.`, `since` and
  `until` epoch seconds bounding `since <= at < until` (0 leaves an end open), and
  `labels` the names
  of the members, Crews and runners the page's ids name, keyed by id. `GET /api/v1/profiles` → `{profiles:[{id,name,backend}],
  default_profile}`.
* `GET /api/v1/run-as` → `{default, choices:[{value, mode, name, description,
  harnesses?}], kiro_key: {set, hint, updated_at}, harness_credentials}`; the
  owner choice is listed only while `owner.allowed` is on, a service account with
  `groups` only for their members and admins.

### Connecting a Kiro Crew client (`private_crews.connect`, `connect_page`)

A Kiro Crew gateway (the desktop app, a dashboard in a browser, a phone's
browser on a remote gateway) lists this server's Crews and opens them with a
member API token. It gets one without the person copying a secret, through an
authorization code with PKCE (`S256` only):

1. The client opens `GET /connect?client=<name>&redirect_uri=<uri>&state=<s>&code_challenge=<c>&code_challenge_method=S256`
   in the person's browser. The request is checked first; a bad one gets an
   error page and never a redirect. Signed out, the page offers this server's
   sign-in ways (each provider's `/auth/login`, the password form, the
   developer sign-in) with `next` back to the same address. Signed in, it asks
   "Allow <client> to use your account?".
2. `POST /connect/approve` (form: the request's fields, `csrf` equal to the
   session's CSRF value, `decision`, this server's `Origin`). Allow makes a
   one-time code bound to the member, the client name, the `redirect_uri` and
   the challenge, kept in memory as a digest for 300 s, and sends the browser to
   `redirect_uri?code=...&state=...`. With `redirect_uri`
   `urn:ietf:wg:oauth:2.0:oob` the page shows a 12-character code to paste into
   the client instead, the path for a gateway on another machine or a phone.
   Deny sends `error=access_denied`. Both are audit rows (`connect.approve`,
   `connect.deny`).
3. `POST /api/v1/connect/token` `{code, code_verifier, redirect_uri}` (public,
   in `web_auth.PUBLIC_API_PATHS`) answers `{token, secret, member, server}`:
   a `pcs_pat_` token named after the client, listed and revocable under the
   person's tokens, `server` being `/info`'s fields without the setup state. A
   code works once; a wrong verifier or `redirect_uri` spends it too
   (`400 invalid_grant`), as does an expired one; a disabled member gets 403.

`redirect_uri` must be the paste-a-code value, a loopback `http(s)` address
(the gateway on the person's own machine), or an address the `server.json` key
`connect.redirect_uris` lists exactly (`https://` only, at most 16). It is a
bootstrap key: which addresses may receive a code is decided before anyone
signs in, and the portal shows it read-only.

The pages are server-rendered and script-free, styled by one stylesheet at
`/connect/style.css` with the dashboard's tokens and the Kiro ghost mark (or the
organization's logo and accent), so they work with `hosted_ui` off and on a
phone. They are meant to move into the portal's own entry once it has one; the
flow and its checks stay in `connect`.

The Kiro Crew side is `kiro_crew.private_servers` (client, vault store, flows)
and `dashboard/handlers/private_servers.py`, the machine owner's alone and never
through the relay. A Shared Crew teammate on any transport (an SSM invite guest, a
Tailscale collaborator, a relay teammate) is refused every route with
`owner_only`: the prefix is in `teammate_access.PRIVATE_SERVER_PATH_PREFIXES`,
because the stored member token's one-time open links sign a browser in to the
owner's Crews as the owner. The connect dialog first reads the server's `info`
(`POST /api/private-servers/probe`) and draws its logo beside its name, or its
initial on a tile when it has none: an `https://` `logo_url` is the browser's to
load, and a path on the server is read by the gateway (no redirect, 256 KiB,
typed by its bytes as PNG, JPEG, WebP, ICO or SVG) and handed over as a `data:`
URL, since the dashboard's CSP admits no `http` image and a loopback trial
server is `http`. The dashboard starts a connect (`POST /api/private-servers/connect`
`{url, origin}`); the gateway keeps the verifier and `state` for 600 s. When
`origin` is loopback the `redirect_uri` is that origin plus
`/api/private-servers/callback` (only the origin is taken), a GET served
without a dashboard token because the desktop app signs in through the system
browser: a pending `state`, compared in constant time and spent on first use,
is its only admission ([dashboard-token-auth](dashboard-token-auth.md)). It
exchanges the code, stores the token in the gateway vault
(`private-server.<id>`) and the `{url, name}` row in `private_servers.servers`,
and answers a styled page in the browser's light or dark scheme
(`private_servers_callback_page`: connected, denied, failed or stale, each with
what happened and what to do; a connected page closes its tab after a few
seconds through one hash-allowed script, under a `default-src 'none'` CSP and
`no-referrer`); the dialog polls
`GET /api/private-servers/connect/status?state=` for the outcome. Elsewhere (a
phone, a remote browser) `redirect_uri` is the paste-a-code value and the
person types the code into `POST /api/private-servers/connect/finish`. Crews
come from `/api/v1/crews` per server (`GET /api/private-servers/crews`, with
`SIGNED_OUT`, `UNREACHABLE` or `SERVER_ERROR` per server instead of a list); an
open (`POST /api/private-servers/{id}/open`) mints with the server's
`POST /api/v1/crews/{id}/access-token` (`private_servers.client.create_access_token`,
never the Kiro control plane's call) onto the relay viewer's browser origin for a local browser and
an `https://` Crew, and otherwise answers the server's one-time ticket link.
Disconnect revokes the token (`DELETE /api/v1/tokens/{id}`, best effort) and
forgets the server. A server holds no token the gateway forgot: connecting a
server again revokes the token it replaces (best effort), and a token the
gateway cannot keep is revoked at once, settling the connect `failed` with
`TOO_MANY_SERVERS` (checked before anything is written; at most 16 servers) or
`NOT_SAVED` (the vault or config could not be written). Every code these routes
answer is upper case: a refusal the server answered with its own lower-case code
is mapped (`invalid_grant` → `INVALID_CODE`, `not_found` → `CREW_NOT_FOUND`, any
other upper-cased, such as `TOKEN_LIMIT`).

**A thread borrows a pool runner.** The same stored sign-in reaches the server's
runner pools for a chat's agent, through `runner_targets` and `runner_run`
([mcp](../../architecture/mcp.md)). Their gateway legs,
`POST /api/private-servers/runner-targets` and `/runner-run`
(`dashboard/handlers/private_server_runners.py`), are strict internal paths for
an attested session, answer `feature_off` while runner pools (Session Environments) are
off, and act as the person who connected the server (`private_servers.pool_client`,
`private_servers.runner_run`): list the pools (`GET /api/v1/pools`); take back
a held `aux` lease whose `label` names this chat and requirement
(`Borrowed by a chat <chat hash>.<requirement hash>`), else borrow one
(`POST /api/v1/leases`, every pool that lends runners or the one named); wait
for it to be placed; upload the archive the tool packed; run the command with
`collect`; read the collected archive back; and release the lease with its hold
(`keep: false` ends it). A call waits at most 280 s and otherwise answers
`waiting` or `running` with a `continue` value, which the next call passes to
pick up the same lease and command. Each run is a SEL row
(`private_servers.runner_run`: server, pool, the command's first 200
characters). Archives each way are capped at 40 MiB compressed.

**Where an opened Crew shows.** Every place the dashboard opens one of these
Crews (Settings > Remote Crew's Open, the top bar's Crew pill) goes through
`openPrivateCrew`. In a browser it is a new tab, as every Remote Crew opens
there. In the desktop app it is a window of the app, never the system browser:
the dashboard hands the open's URL to `privateCrewAPI.open`
(`electron/private-crew-window.js`, `private-crew:open`, gated like
`relay-crew:open` to the local dashboard). Main opens only an `https` link or a
loopback `http` one, without credentials, and scopes the window to that link's
Crew domain: the same scheme and port and a host one label under the link
host's parent, which must hold a dot unless it is `localhost`. A top-level
navigation or redirect inside that scope stays in the window, so a switch from
the Crew's own pill (the relay's hand-off page) lands on the other Crew there;
any other is refused. A window the page opens in scope opens another such
window, and one on any other web address goes to the system browser (the
portal's Crews page, a link in a chat). The page gets no preload, an in-memory
session per Crew domain and no permission, so it holds no more than the system
browser would; opening a Crew a window already shows focuses it. A shell
without the bridge hands the link to the system browser as before.

The client side is the gateway's (`kiro_crew.private_servers`, described in
[remote-crew](../../../src/kiro_crew/docs/remote-crew.md)): it lists Crews with
`GET /api/v1/crews` and opens one with `POST /api/v1/crews/{id}/open` or, for a
desktop browser on an `https` server, through the relay viewer with an access
token from `POST /api/v1/crews/{id}/access-token`.

### Organization branding and embedding (`server.json`)

`branding` carries `product_name`, `accent_color` (`#rrggbb`), `logo_url`
(`https://` on a plain DNS host with at most a numeric port, or a path on this
server; never `//`, credentials, whitespace or any of `;,'"<>\`), and the Crew's white-label
fields `short_name`, `brand_accent`, `lock_theme`, `hidden_surfaces`,
`support_url` (`https://`) and `show_powered_by`, each validated with the Crew's own white-label rule
(`check_white_label_field`), so a value the server accepts is one every Crew
accepts. Every key is optional. The portal
uses them too: the logo, a support link in the sidebar and on the sign-in page,
and a "powered by" credit when `show_powered_by` is on and the product is
renamed. `join` carries them to every hosted Crew (section 4). The portal's and
the server's Content-Security-Policy add the logo's `https://<host>[:port]`
(`Branding.logo_origin`, rebuilt from the parsed host and port) to `img-src`, so
no part of `logo_url` can add a directive of its own.

`branding.mascot` (a boolean, default `true`) turns the portal's ghost mascot
on or off (section 5, "The ghost mascot"). It is a portal look only: `join`
does not carry it and a hosted Crew never reads it, because the Crew's own
dashboard keeps its ghosts whatever the server shows.

`embedding.allowed_origins` lists the consoles that may embed this server's
Crews, validated by `kiro_crew.embedding.origins` (the Crew's own rule: scheme,
host and port only, `https` unless loopback). It feeds the portal's
`frame-ancestors`, the embedded `open`, the viewer leg's revocation check, and
the launch contract, so a hosted Crew allows exactly these origins.

### Assembly (`private_crews.server`)

`build_context(config)` opens the records and the signing key; `build_app(ctx)`
assembles the parts; `serve(config)` runs it (TLS from `tls_cert`/`tls_key`, a
listen backlog of `LISTEN_BACKLOG` so every Crew redialling after a restart is
queued, the collector tuned by `tune_gc`, an access log that never carries a
query). `build_app`'s upkeep starts the store's checkpointer and a `store.prune`
loop that deletes expired rows in bounded batches, yielding between them. The order is the
seam each part codes against:

1. The front middleware answers `/healthz`, reads `X-Forwarded-For` and
   `X-Forwarded-Proto` only from a peer in `trusted_proxies`, refuses a `Host`
   that is neither the public host nor `<endpoint id>.<crew_domain>` with 421, and
   marks the request with its host kind.
2. `relay.install(app, ctx)` appends its middlewares to `app.middlewares`, so they
   run before sign-in and answer every Crew-host request.
3. A Crew-host request the relay left unanswered is a 404; then the uniform API
   errors and sign-in middlewares, the sign-in routes and the API.
4. `sandboxes.install` and `portal.install` run last; a middleware they append runs
   with the member already on the request.

Every `install` is `install(app, ctx) -> None`. Public-host responses get their
security headers from one place (`content_security_policy`, with
`default-src 'self'` and `frame-ancestors` from `frame_ancestors`: `'self'` plus
`embedding.allowed_origins`, so a listed console can frame the portal's elements),
plus HSTS on an
`https://` server. Request bodies are capped at 1 MiB.

Runner API, authenticated by the runner's own token: `POST /runner/v1/register`,
`POST /runner/v1/poll`, `POST /runner/v1/report`.

## 6. Security properties

* No credential is ever logged, put in a `repr`, or returned twice: crew keys, API
  tokens, runner tokens, tickets and session ids are stored as SHA-256 only.
* Cookies are `__Host-` prefixed (`Secure`, no `Domain`, `Path=/`), so a Crew's
  page cannot set or read the portal's session, and each Crew host's viewer cookie
  is its own.
* Every API write checks `Origin` against `public_url` and the CSRF header (the
  SAML ACS is the one deliberate cross-site POST; see § 5); the
  viewer leg admits only `GET`/`HEAD`/`OPTIONS` without an `Origin` matching the
  Crew's own host. The relay's Crew switcher hands a page on a Crew's origin no
  ticket, session or token for another Crew: its open answers a top-level form
  submission with a sandboxed hand-off page (section 3, "The Crew switcher inside a Crew").
* Every decision that changes access (sign-in, share, role, status, token, runner,
  Crew lifecycle) is an audit row with the acting member.
* The server stores no model credential of its own. A profile's and a service
  account's `env` name references the server resolves at launch and hands only to
  that sandbox, in the launch's secret half. A member's own Kiro key is sealed,
  bound to that member, never answered back, and set only from a browser session.
* What a Crew runs on is chosen by its owner; an admin may move it to a service
  account but never onto someone else's own credential, and a group-limited
  service account is chosen only by members of its groups or admins.
* A secret typed into the portal is sealed (AES-256-GCM, `secret_box`) under a
  key kept beside the database, bound to its vault name, and never answered
  back; a password is kept as a salted scrypt hash only (section 8).

## 7. Running it

`kirocrew private-crews init --public-url https://crews.example.com` writes a
config and keys under `--home` (default `~/.kiro/private-crews`). That is all it
needs (`--port` alone makes a `http://localhost:<port>` trial): sign-in
providers, sandbox profiles and the rest are set up in the portal after first
boot (section 8). The provider flags remain for a scripted setup: an OIDC
provider (`--issuer` with `--client-id`) and/or a SAML one
(`--saml-metadata-url`, `--saml-provider-id`, default `saml`).
`kirocrew private-crews serve` runs the server, printing the setup code while it
has no administrator; `kirocrew private-crews admin setup-code` prints it again; TLS is terminated by the server
(`tls_cert`, `tls_key`) or by a proxy in front of it (`trusted_proxies`). The
wildcard name `*.<crew_domain>` must resolve to the server and be covered by its
certificate. `deploy/private-crews/` carries the Crew image (`Dockerfile.crew`,
the Kiro Crew image running `join`) and the server image (`Dockerfile.server`), a
Compose file with the server and a process-isolated runner for one Crew, and
Kubernetes manifests for the server alone (its namespace, a service account with
no API access and no mounted token, the server, and an ingress for the portal and
the wildcard Crew names). The runner deploy templates ship in the package under
`src/kiro_crew/private_crews/deploy_templates/`, one folder per target, each a
complete example with `https://crews.example.com`, the default runner image and
`p-REPLACE-WITH-POOL-ID` where a server's own values go: `static-compose` (one
runner under Docker Compose), `static-ec2-cloudformation` and
`static-ec2-terraform` (one EC2 instance from a launch template, its registration
token in Secrets Manager), `pool-ecs-cloudformation` and `pool-ecs-terraform` (an
ECS cluster with a Fargate runner service of ephemeral `--engine none
--protect ecs` runners and a one-task scaler service), `pool-ec2-cloudformation`
and `pool-ec2-terraform` (an Auto Scaling group of runner instances named for
their instance ids and a one-instance scaler group running `--asg`), and
`pool-eks-helm` (a chart for KEDA: a `ScaledJob` of one-lease runners, or with
`mode: deployment` a `Deployment` + `ScaledObject` whose pods protect themselves
with their deletion cost). A token never goes into a file: each template takes it
as a parameter (`NoEcho`, a sensitive variable, a Helm value or an existing
Secret). `pools/deploy_templates.py` serves them (`GET
/api/v1/admin/deploy-templates?pool=`) with the server's public URL, its runner
image and the pool's id filled in, and each target's deploy command with
`<REGISTRATION_TOKEN>`, `<ENROLLMENT_TOKEN>` and `<SCALE_TOKEN>` placeholders.
`Dockerfile.runner` is the runner
image (section 4).

Tests: `test/test_private_crews_*.py`.

## 8. Settings, first boot and local accounts

### Where a setting lives (`private_crews.settings`)

`server.json` holds what the server needs before anyone can sign in, and only
it: `public_url`, `crew_domain`, `region`, `listen`, `tls`, `trusted_proxies`,
`hosted_ui`, `connect` and `auth.dev_login`. The portal shows these read-only.

Everything else is a **section** an admin edits in the portal, kept in the
database (`settings` table, one JSON document per section):

| Section | Config it holds | Secrets |
|---|---|---|
| `sign_in` | `auth.providers`, `auth.admins`, `auth.session_hours`, `auth.local_login` | `providers[*].client_secret` |
| `users` | none: local accounts are records (below) | |
| `branding` | `branding` | |
| `sandboxes` | `sandboxes` (profiles, `default_profile`, `drain_seconds`, `restart_hold_seconds`) | `profiles[*].env.*` |
| `limits` | `limits` | |
| `run_as` | `run_as` (each person allowed, owner allowed, default, service accounts) | `service_accounts[*].env.*` |

Precedence is per section and whole: until a section is first saved in the
portal it reads from `server.json`, so an operator's file keeps working; once
saved, the saved document replaces the file's keys for that section, and the
portal says the file also sets them. `DELETE` on the section drops the saved
document and the file applies again. A section never mixes fields from both.

The running config is the file's document with each saved section put in its
place, read by the same `parse_config` that reads the file, so a save that
reader would refuse is refused with its message (`400 invalid_settings`), and a
saved section that stops agreeing with an edited file fails the next start the
way a bad file does. A save applies at once: `ServerContext.apply_config`
replaces `ctx.config` in one assignment and calls `ctx.config_listeners`, so the
sign-in clients (OIDC clients and SAML state, rebuilt only for providers that
changed; SAML routes answer 404 until a SAML provider exists) and the sandbox
backends (a backend kind a new profile needs is built) follow it, and the
reconciler is woken. Every save, revert and provider test is an audit row.

A save that would leave no active admin able to sign in is refused
(`409 lockout`): some active admin must be a member of a configured provider,
a local account with a password while `local_login` is on, or a dev sign-in
member while `dev_login` is on. So local sign-in can be turned off only once an
admin has signed in through an identity provider.

A new section is one `SettingsSection` row (its config root and keys, its
secret paths, the portal element that edits it). The portal shows a JSON editor
for a section with no element of its own, so a new section works the moment its
row and its config reader exist.

### Secrets typed into the portal

A secret field saved in the portal takes `{"set": "<secret>"}`, a `vault:`
reference to a secret the same section stored, or the very `env:`/`file:`
reference `server.json` sets at that field; anything else is refused
`secret_reference` (`settings.check_references`). An `env:` or `file:` reference
resolves to whatever the server process can read (its signing key, the
database, cloud credentials), and the value goes where the admin points it: a
token endpoint's Basic auth or a Crew's environment. So only the
operator who writes `server.json` names one, and a portal admin, who may be one
only through an identity provider's `admin_groups`, cannot. A document saved
before this rule keeps working until it is next saved. `{"set": ...}` is sealed
with `SecretBox` (section 6) into the
`vault` table under a name derived from its place
(`sign_in.providers.<id>.client_secret`,
`sandboxes.profiles.<id>.env.<NAME>`,
`run_as.service_accounts.<id>.env.<NAME>`), bound to `vault:<name>` as associated
data, and the document keeps only the reference `vault:<name>`, which
`server.json` may also use. `parse_config` with the store's vault checks the
name exists and makes the value a `VaultRef`: a string equal to the reference
that carries its vault, so `resolve_secret` opens it wherever it travels
(sign-in, launch environments) and nowhere else. A read shows the reference and
the last four characters of a secret of twelve or more (`set ••••abcd`); the
value is never answered back. A secret the section no longer names is deleted
with the save.

### First boot (`private_crews.setup`)

A server whose config names nobody who can sign in as an admin (no provider
`admin_groups`, and no `auth.admins` beside an identity provider or `dev_login`)
and has no active admin is in setup mode, so a fresh install, a `--dev` trial
included, opens on setup rather than a sign-in page with no account behind it: `/api/v1/info` answers `setup_required: true`, the portal shows only its
setup screen, and every other `/api/v1` call and every `/auth/` route except
sign-out answers `503 setup_required`.

`POST /api/v1/setup` `{code, username, email?, name?, password}` creates the
first administrator as a local account and signs them in; the portal then opens
Crews with a welcome whose action leads to Settings → Sign-in. It needs the **setup code**, 16 characters from an unambiguous
alphabet (about 78 bits), sealed in `meta`, printed by `serve` when it starts in
setup mode and again by `admin setup-code`, so whoever reaches the port first
cannot claim the server. A request from loopback to a loopback `public_url`
needs no code: only someone on the machine can make it. Wrong codes are limited
to ten per client address per fifteen minutes (`429`). The admin is created in
one transaction that refuses when an active admin exists (`409
already_set_up`), the code is dropped, and setup never answers again. The
request must carry this server's `Origin`.

### Local accounts (`private_crews.store_accounts`, `passwords`, `web_auth_local`)

Admins create local accounts in Settings → Users with a username (lower-case
letters, digits, `.`, `_`, `-`), an optional email the person may also sign in
with, a name and a role. The server never chooses or shows a password: creating
an account, or resetting one, answers a one-time link
`<public_url>/#/set-password?token=...` (72 hours, stored as a digest) for the
admin to hand over. Following it, the person sets their password and is signed
in. A reset also clears the old password and ends the person's sessions, Crew
viewer sessions and open relay streams, and every API token they hold, at once:
a reset follows a suspected takeover, and a token the taker minted would
outlive every session. Disabling a local account is the member status, as for anyone.

Passwords: at least 12 characters (at most 256, no control characters), hashed
with scrypt (`n=2**15, r=8, p=1`, 16-byte salt per password) and compared in
constant time; a sign-in with an unknown name or an unset password spends the
same scrypt against a fixed hash, so timing does not tell them apart.

`POST /auth/password` (`username` or email, `password`, `next`; form or JSON)
signs in while `auth.local_login` is on (default on). It refuses another
`Origin`, and limits failures in memory to five per account and twenty per
client address in a sliding fifteen minutes (an IPv6 address counted as its
`/64`, `passwords.address_key`; bounded to 10,000 keys, read from the injected
clock); a limited try answers `429` with `Retry-After` and is not checked at all.
Each try is counted before the password check awaits and given back when it
succeeds, so a burst of parallel tries gets no more guesses than the limit. The
setup code's per-address limit keys addresses the same way. The session is the
same web session an identity provider's sign-in makes. `POST /auth/password/link` names the account a link is for
(`{username, name, email}`; the page greets the person by `name`) and
`POST /auth/password/set` spends it. A local member changes their own password
with `POST /api/v1/me/password`, which ends every other way in (their other
browser sessions, their Crew viewer sessions and open relay streams, and every
API token, the desktop app's connection included) and keeps only the browser that
made the change.

### Schema

The store's schema is the ordered list `store.MIGRATIONS`; a database records how
many steps it has taken in `meta.schema` and takes the rest at open, each step
in its own transaction. Step 1 is the whole schema as first released: the core
records (members, Crews with their `run_as`, shares, keys, leases, tokens,
sessions, tickets, runners and their work, audit, each member's `email_verified`, `leader_leases`, and the
indexes the hot lookups need), then the tables of `store_settings` (`settings`,
`vault`), `store_accounts` (`local_accounts`, `password_links`) and
`store_credentials` (`member_credentials`). Step 2 is runner pools
(`pools.store_pools.POOLS_SCHEMA`: pools, their members and tokens, runner
leases, lease waits, lease snapshots, lease commands, and the runner columns `pool_id`, `facts`, `token_id`,
`draining`, `ephemeral` and the rotation overlap). Step 3 is the runner's
`settings_json` (`store_runners.RUNNER_SETTINGS_SCHEMA`). A new table or column is a new step
at the end, never an edit to a released one. A database from a newer server
(more steps than this one knows) is refused.

### Portal

`/admin/settings/<section>` is the settings area: a section list from
`GET /api/v1/admin/settings` and one page per section, each in
`website/src/privateCrews/settings/` (`SignInSection`, `UsersSection`,
`SandboxesSection`, `RunAsSection`, and `SimpleSections` for branding, limits and
the read-only server values), or a JSON editor for a section without its own
page. The components keep an element per section (`kc-settings-sign-in`,
`kc-settings-users`, `kc-settings-branding`, `kc-settings-sandboxes`,
`kc-settings-limits`, `kc-settings-run-as`, `kc-settings-json`) for an
embedding console. *Kiro accounts* holds whether Crews may run on their owner,
the default for a new Crew, and the service accounts, each with its name,
description, groups and a write-only `KIRO_API_KEY`. Sign-in shows each provider with
the addresses to register at the identity provider (the OIDC redirect URI; a
SAML provider's ACS and SP metadata URLs), a provider dialog for every field of
either type with a *Test* button, the auto-admin emails, the local sign-in
switch and the session length. A secret field shows `set ••••abcd` with
*Replace*; it is write-only. A section's page saves the whole section, says
when the file also sets it, and *Revert* drops the saved copy. A section's
view carries `defaults`, the built-in value of each number setting
(`session_hours`, `crews_per_member`, `idle_stop_minutes`, `clock_skew_seconds`,
from `config.DEFAULT_*`), which an empty field shows as its placeholder so an
admin can tell unset from zero; the save bar shows only while the section has
unsaved edits, a save error or a saved copy to revert. The audit log reads a
time window (`since`), folds runs of identical entries into one row with a
count, words each detail (`pages/auditDetail.ts`) and exports the filtered
entries as CSV, at most 5,000 rows, with a leading `'` on a cell a spreadsheet
would read as a formula. The setup screen
is `/setup`, the set-password page `/set-password`, and the sign-in screen shows
a username and password form while `local_login` is on.

What a Crew runs on shows in three places: the New Crew
dialog's *Runs as* select (the choices `GET /api/v1/run-as` lists,
the server's default selected, each service account with its description, and
a notice when the person's own key is chosen but not stored yet); the Crew
card's *Runs as* line, with *Change* in its menu for the owner and admins; and
the change dialog, which offers a restart when the answer says
`restart_needed`. *Keys* (`/keys`; the component `kc-token-list`, leaving the
key out with `no-kiro-key`) starts with the person's own Kiro API key: stored
or not, its hint, and *Save* or *Remove*; the key is typed into a secret field
and never shown again. The component `kc-kiro-key` is the same card for a
console.

Runners and their pools have four pages (`website/src/privateCrews/pages/`,
sharing `pools/poolModel.tsx` for a runner's facts label, a lease's state badge
and a spaced size, `0 B`).
*Machines* (`/machines`, every member) lists the person's live leases from
`GET /api/v1/leases` (the label a thread gave it, its state, the runner, its
facts and pool, and how long a kept one stays) with *Release* on an active lease
that has a hold, *Resume* on a kept or saved one and *End* (confirmed) on any
live one (each a worded button), and a waiting lease says why in words, by pool name (its `detail`, `<pool id>: <outcome>` per pool tried, read by `waitingReason`); under them, the pools `GET /api/v1/pools` lists, each with its free
slots, typical wait, how long a released runner is kept and its machine kinds
(`targets`) with their free slots. *Runners* (`/admin/runners`) lists the
static runners first (each opens its own page), then *Register a runner*: labels
and *Create token*, which mints a registration token, and the examples (Docker,
Compose, EC2 in CloudFormation or Terraform, the CLI) with the token filled into
each deploy command. Below them, under *Runner pools* (`/admin/pools` and
`#pools` land there), every pool but the static one from
`GET /api/v1/admin/pools`, and *Deploy a pool*: a pool, a platform (ECS, EC2,
Kubernetes) and a tool (CloudFormation, Terraform, Helm), with *Create tokens*
minting the pool's `enroll` and `scale` tokens into the deploy command. Each
template's files show with *Copy file* and *Download*, and a chart with
*Download all* (a zip built in the page, `pools/zip.ts`). A pool shows its size (autoscaled `min`–`max` or fixed), who may
use it, waiting, kept, typical wait and the runner count its autoscaler wants,
its runners with *Drain* / *Take back* (each opens the runner's page), and its
tokens with *Revoke*. *Add pool*
and *Edit* set the name, `everyone`, the hold (`minutes`, `max_minutes`,
`per_person`) and `autoscale` (`min`, `max`, `spare`) over the pool's other
settings; a new pool goes straight to *Add runners*, which mints an `enroll`
token (its Docker and CLI commands) or a `scale` token (its secret, the scale
address KEDA reads on EKS, and the `kirocrew private-crews scaler` commands for
ECS and EC2, with the cluster, service or group left as placeholders). A
runner's page (`/admin/runners/<id>`, `RunnerPage`) shows its state, facts and
recommended slots, *Drain* / *Take back* and *Remove runner*, its live leases,
and its settings: name, slots with *Use <recommended>*, and a switch per
isolation type (one its agent cannot run is off and locked; the last one stays
on), with a warning when `process`, or a privileged nested engine, is offered.
*Monitoring* (`/admin/monitoring`) reads `GET /api/v1/metrics` every 10 s: how
many leases wait and the oldest wait, the worst p95 wait in the last hour, the
snapshot bytes stored, a row per pool (waiting, oldest wait, p50 and p95, runners
online of all, slots used of capacity, target size), and the six counters an
alert pack fires on; below, the scrape tokens with *New scrape token* (the
secret and the `/metrics` address shown once) and *Revoke*. The New Crew dialog
takes an optional *Shared folder*, and a Crew card shows its folder.

## 9. Capacity and scaling

### The load model

`scripts/private_crews_loadtest/run.py` measures one server process against
simulated Crews and people on loopback (its docstring says how to run it). The
sizing target is 5000 member accounts and 3000 Crews running at once. Per second,
at 3000 Crews with 3000 people active:

| Source | Rate | What the server does |
|---|---|---|
| Lease renewals (`/crew-host/v1/lease`) | Crews / 57 s, about 53/s | a store read and a lease write; an ES256 host token minted about every fourth renewal |
| Host connections | 3000 WebSockets | a ping each way every 25 s; every relayed frame |
| Viewer streams | 1 SSE and 1 WebSocket per active person, an event every 2 s each (3000/s together) | relay frames both ways, no store call |
| Relayed HTTP | 1 per person every 10 s (300/s) | viewer `authenticate` (four indexed reads), a fresh access token per request |
| Portal crew list | 1 per person every 15 s (200/s) | `crews_visible_to` plus the views |
| Opens, sign-ins, machine viewers | 5/s, 2/s, 2/s | a ticket; a scrypt hash off the loop; an API token check and an access token |
| Reconciler | a full pass every 30 s | one paged list per profile, `status` for the rest |

### Where one process stops

The whole server is one asyncio event loop. Every store call runs inline on
that loop under the store's lock (a call is an indexed SQLite statement, tens of
microseconds), because handing each one to a thread pool queued every request
behind the pool and the GIL and collapsed the server near 2000 Crews. The rest of
the design keeps any single loop turn short:

* hot lookups are indexed (`crews_visible_to` is a union of three indexed arms,
  never a scan of `crews`), and the plan of each is pinned by a test;
* repeated writes are coalesced: Crew activity once per 5 s for all Crews, an
  API token's `last_used_at` at most once a minute, `runner_load` is one grouped
  query;
* WAL checkpoints run on the store's own checkpointer thread and connection,
  never inside a request's commit, and `prune` deletes in bounded batches;
* a reconcile pass yields between Crews and reads each profile's sandboxes in
  one paged call instead of one call per Crew;
* `tune_gc` freezes the start heap and raises the young-generation threshold:
  with the interpreter's default, a full collection walked every connection's
  objects about three times a minute and held the loop for most of a second.
* a second connection to the database (the `admin` commands, which write while
  the server runs) never holds the loop for SQLite's usual seconds: the serving
  connection waits at most 100 ms for its lock (`store.SERVING_BUSY_SECONDS`) and
  a request that loses answers `503 busy`, while the admin commands keep the
  patient wait;
* what is not a store statement stays off the loop: scrypt, a `file:` secret and
  opening a sealed key (`asyncio.to_thread`), the identity once per launch.

The limit is then the loop's single core. `test/test_private_crews_scale.py`
pins each of these properties; the harness measures them.

### Measured (4 vCPU, 15 GB, Crews and people simulated on the same machine)

| Crews | relayed HTTP p50 / p99 | crew list p99 | lease p99 | SSE lag p99 | errors | CPU % | RSS MB | write tx/s | loop lag max |
|---|---|---|---|---|---|---|---|---|---|
| 500 | 2 / 5 | 3 | 3 | 2 | 0 | 39 | 179 | 21 | 23 |
| 1500 | 2 / 43 | 26 | 25 | 29 | 0 | 67 | 280 | 47 | 52 |
| 3000 | 6 / 187 | 80 | 83 | 105 | 0 | 105 | 436 | 82 | 184 |
| 5000 | 11 / 313 | 140 | 137 | 177 | 0 | 107 | 511 | 118 | 269 |

Times are milliseconds, over a 90 s window after a 60 s ramp and a 30 s settle,
with 3000 people active at 3000 Crews and above. CPU is the server process
(100 % is one core; scrypt runs on threads); *write tx/s* counts write
transactions.

### Sizing one node

One server process serves 3000 Crews with 3000 people active, and 5000 Crews,
within a 350 ms p99 and no errors, at about one core. Give it 4 vCPU and 8 GB
(the loop's core, scrypt and checkpoint threads, TLS if the server terminates
it, and headroom for every Crew redialling at once after a restart), an
open-file limit of at least 65536 (a Crew holds one socket, each viewer stream
one more), and the store on a local SSD. Past about 5000 Crews or 3000 active
people the loop's core is the ceiling.

### One node per database

The store is one SQLite file, which serves one node. What one process keeps in
memory, so a second process would not see it:

| In memory | Why it is per process |
|---|---|
| Host connections (`relay.hub`) | the WebSocket itself |
| Viewer streams | ride the host connection |
| Runner long-poll wakes | an `asyncio.Event` |
| Sign-in rate limits, pending sign-ins, the SAML replay set | dictionaries |
| The Crew activity buffer | written every 5 s |
| Lease session channels and command streams (`pools.session_channel`, `pools.streams`) | splice two WebSockets |

Two processes may still share the file on one host for a moment (an old and a
new server overlapping during a restart). The reconciler runs only while its
process holds `leader_leases`, so such an overlap reconciles once; the other
process takes over 90 s after the holder stops.
