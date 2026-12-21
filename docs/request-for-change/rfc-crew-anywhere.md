---
title: Crew Anywhere -- branding a hosted Crew and embedding its components in another console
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

# RFC: Crew Anywhere -- Branding and Embedding

- Status: `draft`. Acceptance requested from a maintainer. Nothing of it is on
  main at `cb92d48181`. A reference implementation exists on a fork
  (`trev-null/KiroCrew` at `d22a597e6`), described by its specs
  `docs/system-specs/modules/white-label.md` and `embedding.md` and the operator
  guide `src/kiro_crew/docs/embedding.md`; this document proposes how it would land
  upstream, in the phases of section 9.
- Upstream code read at `cb92d48181`. The fork's code is cited by symbol at
  `d22a597e6`.
- Two halves, one name. **Branding** changes how a Crew's dashboard looks.
  **Embedding** lets another web console frame chosen dashboard components. Each
  half ships and can be refused on its own. Section 6.3 is the one place they
  meet [rfc-private-shared-crews](rfc-private-shared-crews.md).

## 1. Summary

An operator who runs a Crew for other people, an internal platform team or a
Private Shared Crews server, wants it to look like their product and to show up
inside the consoles their people already use. Today they can do neither without
forking the frontend.

- **Branding** (`dashboard.white_label`): an owner sets a product name, short
  name, logo, favicon, brand colour, support link and a "Powered by Kiro Crew"
  credit, can lock the theme, and can hide navigation entries they do not offer.
  The served `index.html` and `manifest.json` are patched before the dashboard
  holds a token, so the tab, icon and installed app show the brand from the first
  paint.
- **Embedding** (`dashboard.embedding`, off by default): an owner lists the
  origins that may frame the Crew and the components they may show (`chat`,
  `sessions`, `settings`, `projects`, `channels`). The embedding product's
  backend holds a host key, mints a short-lived link per page load, and frames
  `/embed/<component>`. The frame and the host talk over a versioned
  `postMessage` protocol, `kirocrew-embed/1`, wrapped by a small SDK
  (`packages/kirocrew-embed`).

## 2. Motivation

### 2.1 Current state

Verified at `cb92d48181`:

- The product name is compiled in. An edition may change it with
  `setProductName` (`website/src/i18n/index.ts`), but only at build time, through
  the extension root (`website/src/extensions.ts`). A gateway operator has no
  runtime setting for name, logo, favicon or colour.
- A theme pack can change colours and the favicon
  ([themes](../system-specs/modules/themes.md)), but not the name, the served
  manifest, or which pages a person sees.
- Every response carries `frame-ancestors 'self'` and `X-Frame-Options: DENY`
  except for the trusted ancestors [security.md](../system-specs/modules/security.md)
  names. No external console can frame any part of the dashboard.
- The IDE plugins and the desktop app already frame dashboard routes from a
  trusted parent, so the routes themselves work inside a frame.

### 2.2 What people asked for

A platform team wants Kiro Crew to sit inside its engineering portal: a chat
beside a service's page, a session list on a team dashboard, settings in its admin
console. It wants that portal's sign-in to be the only sign-in, and the frame to
match the portal's look. It also wants the standalone dashboard it hosts to carry
its own name and help desk.

## 3. Goals

1. An owner can rebrand a Crew at runtime, with no rebuild, and every change shows
   at the next request.
2. A Crew whose Branding is inactive serves its shell and manifest byte for byte as
   built.
3. An external console can frame a listed component, for its own signed-in user,
   without ever holding a long-lived Crew credential.
4. Embedding cannot reach the owner-admin surface, cannot outlive the owner's
   decision to stop it, and never widens framing for a request it did not sign.
5. The host can theme the frame and react to it (size, navigation, turn state)
   through a documented, versioned protocol.

## 4. Non-goals

- Branding as access control. `hidden_surfaces` hides entries from the rail,
  search and direct navigation; every route behind it still answers whoever its own
  checks admit. Governance decides what a person may do.
- A per-person identity for an embedded viewer. An embedded session runs as the
  Crew's owner, narrowed (section 6.2). `embed_principal` names the host's user for
  display and audit only.
- Framing arbitrary routes. Only the five catalogue components are embeddable.
- SVG logos. The asset read is unauthenticated and SVG can carry script.
- An LLM-facing tool for either half. Both mint or change operator configuration.

## 5. Terminology

| Term | Meaning |
|---|---|
| Branding | The `dashboard.white_label` section and what it paints. |
| Host | The embedding product: its backend (holds a host key) and its page (holds a frame). |
| Host key | `kce_<id>_<secret>`, shown once, stored as a SHA-256, scoped to the host's origins. |
| Link token | A 5-minute token in the frame's first URL, exchanged for an HttpOnly session cookie. |
| Component | One of `chat`, `sessions`, `settings`, `projects`, `channels`. |

## 6. Design

### 6.1 Branding

- **Config.** `config/sections_white_label.py` owns the section: a lenient loader
  (a bad value reads as the stock one and logs once) and a strict owner-write
  validator (a bad value is a 400 naming the field). Nothing is `restart=True`.
- **Routes.** `GET` and `PUT /api/white-label` and the asset routes are the
  owner's (`require_owner_dashboard_request`). The asset `GET` is public so the
  sign-in screen and an embedded frame can show the logo; it is a method-scoped
  token-auth bypass for `GET` and `HEAD` only.
- **Assets.** PNG, JPEG, WebP or ICO, sniffed from the bytes, at most 1 MiB,
  stored content-addressed under `<data home>/white_label/`, served with
  `nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`. The
  directory is a `READONLY` sandbox leaf, so an agent cannot replace what every
  visitor sees before sign-in.
- **Pre-boot patch.** `white_label/shell.py` rewrites the title, theme colour,
  icons and a `kirocrew-product-name` meta in `index.html`, and the name, icons and
  colour in `manifest.json`. The patch is identical for every caller, so the shell
  stays request-independent (`test_served_shell_is_auth_independent`).
- **Name precedence.** An edition's compiled `setProductName` wins, then the
  runtime meta, then the stock name. `UPSTREAM_PRODUCT_NAME` never changes, for
  attribution.
- **Brand accent.** While a theme colour is set and `brand_accent` is on, the
  dashboard paints it as its accent in light and dark, with a contrast floor; High
  Contrast keeps its own.
- **Theme lock.** `PUT /api/config/theme` refuses a change to mode, schedule or
  colour with 409 `theme_locked` while `lock_theme` is on.
- **UI.** Settings > Branding (owner only) with a live preview and a navigation
  checklist from the surface registry.

### 6.2 Embedding

- **Off by default.** With `dashboard.embedding.enabled` false nothing can be
  minted, every embed session ends at its next request, and no response gains a
  frame ancestor. Only a literal `true` turns it on.
- **Minting.** `POST /api/embed/tokens` takes an owner dashboard session or a host
  key. It answers a link token and an `embed_url`. The claims are the frame's
  origin, the allowed components, an optional display principal and the minting
  host.
- **Scope.** `policy.enforce_embed_scope` runs in every middleware branch that
  admits a token. It re-checks the claims against the live config, refuses the
  owner-admin surface with 403 `embed_scope` (embedding, host keys, tokens,
  white label, secrets, security, governance writes, Shared Crew access, instances,
  config writes), and only then publishes the frame origin.
- **Framing.** `frame-ancestors` gains exactly one origin, only for a request
  whose signed claims carry it and only while the live config still allows it. No
  wildcard, never the CSRF `allowed_origins` set.
- **Cookies.** Embed cookies are `SameSite=None; Secure; Partitioned` over HTTPS,
  so a third-party frame can send them in a browser that partitions storage. Non-
  embed cookies are unchanged. Cross-site embedding requires HTTPS.
- **Revocation.** Turning embedding off, removing an origin, disabling a component
  or deleting a host ends every affected session at its next request or refresh,
  with no token list to revoke. The whole chain has a hard TTL ceiling.
- **Frame.** `website/src/embed/EmbedShell.tsx` reads `/api/embed/context` once,
  renders only an allowed component, and opens the host channel only to a
  serialized `https://` origin. Without an embed token the frame is what the IDE
  plugins already use, unchanged.
- **Protocol `kirocrew-embed/1`.** The frame posts only to `window.parent` with
  the token's origin as target, and accepts only messages from that parent and
  origin that parse exactly. Host to frame: `init`, `theme.set`, `navigate`,
  `composer.prefill` (stages text, never sends). Frame to host: `ready`,
  `resize`, `navigated`, `session.changed`, `turn.state`, `error`,
  `token.expiring`. Theme overrides never touch the person's stored theme, and the
  owner can refuse them (`allow_theme_overrides`).
- **SDK.** `packages/kirocrew-embed` mounts a frame, carries the protocol and
  refreshes the link before it expires. `embedProtocolParity.test.ts` pins its copy
  of the catalogue and protocol to the frame's.
- **CLI.** `kirocrew embed` manages hosts and mints for an operator. It is not
  LLM-facing; the routes refuse every embed session and every teammate.

### 6.3 With a Private Shared Crews server

*Superseded: the Private Shared Crews server no longer hosts Crews
([rfc-private-shared-crews](rfc-private-shared-crews.md), section 11), so `join`
and the server's relay are gone, and since 2026-12-21 the server has no
organization branding at all: no product name, colour, logo or mascot, no
Branding settings section and no `branding` key (a config that still holds one
loads with a warning). Nothing writes `managed_fields` any more. Kept as
history; a gateway's own Branding (6.1) and Embedding (6.2) are unchanged.*

Both halves work on a hosted Crew through the server rather than the Crew's own
routes ([rfc-private-shared-crews](rfc-private-shared-crews.md)):

- **Organization branding.** The server's `branding` section is validated with the
  Crew's own field rules and written into every hosted Crew by `join`, which lists
  each field in `managed_fields`. An owner write to a managed field is refused 409
  `white_label_managed`; the panel shows those fields read-only. A Crew not hosted
  that way has an empty list.
- **Relay-verified grants.** A hosted Crew is embedded through the server's relay,
  not a link token. The server's ES256 access token carries `embed_origin` and
  `embed_components`; the relay client reads them only from a token that verified
  (`relay_client.access_token.embed_grant`) and stamps them beside the caller, and
  `policy.enforce_relay_embed` applies the same rules as section 6.2 against the
  Crew's own live config. A client-sent copy of the stamp never survives.

## 7. Backward compatibility

Compatible. With no `dashboard.white_label` the served shell and manifest are byte
for byte as built and every reader sees the stock value. With
`dashboard.embedding` absent or off, no route mints, no response gains a frame
ancestor, and no cookie changes. An older gateway that sends no `white_label` in
its branding answer is the stock dashboard to a newer frontend. A frame without an
embed token behaves as the IDE plugins' frame does today. Removes nothing.

## 8. Security considerations

| Threat | Control |
|---|---|
| Clickjacking | One extra ancestor, only from verified claims, only while the live config allows it; every other response keeps `'self'` and `X-Frame-Options: DENY`. |
| Host key leak | Shown once, SHA-256 at rest in a `HIDDEN` crew-home leaf (`embedding/`), constant-time compare, scoped to the host's origins, dies with the host. |
| Token in the URL | A 5-minute link, exchanged for an HttpOnly cookie on first request and stripped from the address; `Referrer-Policy: strict-origin-when-cross-origin`. |
| Scope escalation from the frame or the host page | `embed_scope` refusal in every admitting branch; an embed session cannot mint another. |
| Stale grant | Live re-check on every request and refresh; TTL ceiling. |
| Agent self-service | No MCP tool, no LLM-facing CLI; host store masked; branding assets read-only to the sandbox. |
| A brand asset as an attack | Sniffed bytes, no SVG, 1 MiB cap, `sandbox` CSP on the read. |
| Mistaking cosmetics for control | `hidden_surfaces` is documented, named and tested as cosmetic. |

The `embedding/` host store and the `white_label/` assets are new crew-home
leaves; `test_sandbox_governance_mask.py` places each in exactly one disposition.

## 9. Migration plan

| Phase | Ships | Exit criteria |
|---|---|---|
| 0 | This document and its index row. | Accepted, or the open questions answered. |
| 1 | Branding: config, routes, assets, the shell and manifest patch, the runtime name, Settings > Branding. | With Branding inactive the shell and manifest equal the built files byte for byte; an SVG upload is 415; a teammate's `PUT` is 403; the sandbox cannot write `white_label/`. |
| 2 | Brand accent and theme lock. | The accent meets the contrast floor in both modes for every `#rrggbb`; High Contrast is untouched; a locked theme refuses a mode change and accepts the same values re-sent. |
| 3 | Embedding: config, catalogue, owner mint, scope, framing, cookies, revocation, `/embed/*`, protocol. | An owner-admin route is 403 `embed_scope` from an embed session in every middleware branch; removing the origin ends the session at the next request; no response outside an embed session gains a frame ancestor. |
| 4 | Host keys, `kirocrew embed`, the SDK package. | A host key mints only for its own origins; deleting the host ends its sessions; the SDK's protocol copy equals the frame's (parity test). |
| 5 | *Superseded with 6.3: no server writes managed branding or mints relay-verified grants.* Organization-managed branding and relay-verified grants. | A managed field refuses an owner write with 409; a forged `x-kiro-relay-embed` header from a client never reaches the policy. |

Phases 1 and 3 are independent of each other.

## 10. Alternatives considered

- **An edition per customer.** Editions already rename the product at build time,
  but an operator would need a build pipeline per brand. Branding is runtime
  operator configuration, the same class as `/api/theme/boot`.
- **A theme pack carrying the name.** Theme packs are per-person looks; a product
  name is per-Crew, before sign-in, and must reach the served manifest.
- **Embedding with the owner's dashboard token.** Rejected: it hands a long-lived
  owner credential to a third party's browser, and nothing could narrow or revoke
  it per host.
- **Web components instead of frames.** They would run the dashboard's code in the
  host's origin and give the host page its DOM, storage and token. A frame keeps
  the origin boundary.

## 11. Open questions

1. **Can an operator turn the credit off?** `show_powered_by` lets an owner hide
   "Powered by Kiro Crew" when the product is renamed. Should upstream keep the
   switch, keep the credit always on, or keep it on the sign-in screen and About
   panel and allow it off elsewhere?
2. **Should runtime naming be an edition seam?** The fork makes it operator config
   below the edition's compiled name. The alternative is a platform-context seam,
   so an edition decides whether runtime naming is allowed at all.
3. **An embedded session runs as the owner.** Once per-person execution lands
   ([rfc-per-person-execution](rfc-per-person-execution.md)), should a host mint be
   able to name a member principal, so a host's user acts as themselves in the Crew
   rather than as a narrowed owner? Until then, is a narrowed owner session the
   right default for the chat component, which runs tools?
4. **The SDK package.** Who publishes `kirocrew-embed`, under which npm name, and
   on what versioning tie to the protocol version?
5. **The name.** "Crew Anywhere" is the umbrella; the code keeps descriptive
   names (`white_label`, `embedding`). Is a user-facing umbrella name wanted at all,
   or should the dashboard say only "Branding" and "Embedding"?

## 12. Testing and verification

Backend: `test_white_label_config.py`, `test_white_label_assets.py`,
`test_white_label_shell.py`, `test_white_label_routes.py`;
`test_embedding_config.py`, `test_embedding_tokens.py`, `test_embedding_routes.py`,
`test_embedding_hosts.py`, `test_embedding_cli.py`, `test_embed_sdk.py`, and for
section 6.3 `test_kiro_relay_embed_grant.py` and `test_private_crews_relay_embed.py`.
Frontend: the brand accent's contrast and parity tests, `embedProtocolParity.test.ts`,
and the frame's host-channel tests. Each phase's PR carries a browser run: a mock
console on another origin frames a component, themes it, and loses it when the
owner removes the origin.
