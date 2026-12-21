"""Private Shared Crews: the server an organization runs for its desktop clients.

People sign in with the organization's identity provider (OpenID Connect, SAML or
local accounts), and their Kiro Crew desktop clients connect to it to share the
organization's runner pools: a client leases a runner, works on it and hands it
back. The server hosts no Kiro itself. Contract:
``docs/system-specs/modules/private-crews.md``.

Modules:

* :mod:`~kiro_crew.private_crews.ids` -- identifiers and their grammars.
* :mod:`~kiro_crew.private_crews.config` -- the server's own config file.
* :mod:`~kiro_crew.private_crews.store` -- members, tokens, runners, pools, audit.
* :mod:`~kiro_crew.private_crews.oidc` and :mod:`~kiro_crew.private_crews.web_auth` --
  sign-in, sessions, API tokens.
* :mod:`~kiro_crew.private_crews.connect` -- a desktop client's connect code exchange.
* :mod:`~kiro_crew.private_crews.sandboxes` -- the runner protocol.
* :mod:`~kiro_crew.private_crews.pools` -- runner pools and their leases.
* :mod:`~kiro_crew.private_crews.api` -- the ``/api/v1`` JSON API.
* :mod:`~kiro_crew.private_crews.server` -- the web app and its lifecycle.

Nothing in the Crew gateway imports this package.
"""
