# Project Spaces Module

## Overview

A project space ("Projects" in the dashboard) is a named, structured home for
software work: it names the repositories the work happens in, holds the threads and
folders that work produces, shows the installed apps' widgets on an overview page,
and lists the Bots that work there. Free-form chats keep working as they do; a
project is the more guided way to organise the same chats.

The code name is *project space* because two older surfaces already own the short
names: `/projects` and `/api/projects` are the Task Runner's, and `/api/workspaces`
is the agent workspaces'. The dashboard labels the feature **Projects**.

| Piece | Where |
|---|---|
| Store | `src/kiro_crew/project_spaces/store.py` |
| HTTP routes | `src/kiro_crew/dashboard/project_spaces_api.py`, registered from `dashboard/routes/chat.py` |
| Widget manifest seam | `src/kiro_crew/apps/manifest_project_widgets.py` (`contributes.projectWidgets`) |
| Frontend page | `website/src/pages/projectSpaces/`, routed at `/project-spaces/*` |
| Frontend API | `website/src/api/projectSpaces.ts` |
| App SDK | `useProjectSpace()` in `website/src/app-sdk/projectSpace.ts` (App Kit seam level 105) |
| Default apps | `docs/app-kit/examples/ui-review/`, `docs/app-kit/examples/experiments/` and `docs/app-kit/examples/project-pulse/` |

## Model

A project is one record in `<data home>/project_spaces.json` under the root key
`"projects"`:

| Field | Meaning |
|---|---|
| `id` | 12 hex characters, assigned on create |
| `name` | 1 to 100 characters, required |
| `description` | Optional, up to 2,000 characters |
| `folder_id` | The project's own chat folder. Its `project_dir` is the first repository |
| `repos[]` | `{path, name, folder_id}`: up to 12 directories, each with a child chat folder of the project folder |
| `apps[]` | Names of the installed apps whose widgets the project shows (up to 32) |
| `hidden_widgets[]` | `<app>:<widget>` keys hidden on this project only |
| `bots[]` | Names of the Bots listed on the project (up to 16) |
| `created_at`, `updated_at` | Epoch seconds |

Threads are not stored on the project. A thread belongs to a project when its chat
slot is filed in the project folder or one of its descendants, so moving a chat in
or out of the folder in the sidebar moves it in or out of the project, and the
sidebar, search and every chat feature keep working unchanged. A new thread from the
project page is an ordinary chat slot created with the project folder's id.

Deleting a project removes only the record. Its folders and threads stay where they
are, so nothing a person wrote is lost by tidying the project list.

## Store invariants

- The file is a `READONLY` crew-home leaf (see
  [security](security.md), "Projects list"): an agent shell can read it and can never
  write or create it, because each project's `repos[]` are directories an app's agent
  and git reads run in, and its `apps[]` decide which widgets mount. Only the routes
  below, in the gateway, write it.
- The file is written whole with `atomic_write.rewrite_in_place(restrict_to_owner=True)`
  under a sidecar `file_lock`, so two writers never interleave and a running sandbox's
  read-only bind stays on the same inode (a rename would detach it). A save a crash
  cuts short can leave a torn record, which reads as no projects; the next write then
  answers `project_write_failed` until the file is fixed. A read in the same process
  waits on the writer's lock, so it never sees a save half done.
- A read is lenient: a missing, unreadable or malformed file reads as no projects,
  and a malformed row is skipped. A write is strict: it raises rather than replace a
  file it could not read, and the route answers `project_write_failed` (500), so a
  corrupt file is never silently overwritten with an empty list.
- Every field is validated on the way in by the `clean_*` helpers, which raise
  `ProjectFieldError` with a `project_*` code the route returns as a 400.
- Every repository is re-validated on read, not only on the create route: a served
  row keeps a `repos[]` entry only when its path still passes the `project_dir`
  checks (absolute, not sensitive, an existing directory) and resolves to itself, as
  the routes stored it. The stored row keeps every entry, so a directory that is
  briefly missing comes back when it does; a write returns the served row.
- At most 200 projects; one more is a 409 `project_cap_reached`.

## Routes

All are `UNSTABLE` tier, action `project_spaces.*` in `route_access.ROUTES`.

| Route | Does |
|---|---|
| `GET /api/project-spaces` | Every project, each with `folder_present` |
| `GET /api/project-spaces/{id}` | One project |
| `POST /api/project-spaces` | Create: validates every repository directory the way a folder's `project_dir` is validated, creates the project folder and one child folder per extra repository, then writes the record. A failure after the folders were made removes them again |
| `PATCH /api/project-spaces/{id}` | Edit `name`, `description`, `apps`, `bots`, `hidden_widgets`, or `repos` (only to remove; the first repository stays) |
| `POST /api/project-spaces/{id}/repos` | Add a repository and its child folder; a duplicate path is a 409 |
| `DELETE /api/project-spaces/{id}` | Remove the record; folders and threads stay |

Writes are the owner's: an app credential is refused with `project_app_refused`,
and a dashboard caller passes `require_owner_for_dashboard_caller`. Each write is
recorded in the SEL audit log.

## Widgets (`contributes.projectWidgets`)

An app contributes up to 6 widgets:
`{id, title, description?, icon?, entry, size, placement, defaultEnabled}`.
`size` is `small`, `medium`, `large` or `full`; `placement` is `overview` (a card on
the overview grid) or `tab` (a view under the project page's Apps tab). The overview
grid is one column on a phone, two from `md` and four from `xl`; a card spans one,
two, three or four columns by size, capped at the row, and `packWidgetSpans` widens
the last card of a row that would end short, so no row leaves a blank and the cards
in a row stretch to one height. The project page keeps a fixed set of tabs whatever
the apps add: a `tab` widget opens under Apps, picked beside *Manage apps*. A
widget sizes its own layout by its own width (it is a card on the overview
and full width under Apps), never the window's. The manifest
check lives in `manifest_project_widgets.py`; the frontend mirrors it in
`pages/projectSpaces/projectWidgets.ts` and skips a bad declaration with a warning,
so one app can never take a project page down. The contribution is browser-only
(`startup_modules.BROWSER_ONLY_CONTRIBUTIONS`), and every `entry` is covered by the
manifest signature and the `ui/` path-containment check, like a panel tab's.

A widget mounts through the ordinary `AppHost` with no session key, wrapped in
`ProjectSpaceContext`. `useProjectSpace()` answers `{id, name, description,
folderId, repos, placement}`, a copy built per render that carries no Bot names and
no other app's settings, and `null` outside a project. The widget calls its own app
backend through `useAppApi()` under its declared `permissions.api`, like any page.

A project shows the widgets of the apps in its `apps` list, minus its
`hidden_widgets`. The create dialog pre-selects every installed, enabled app with a
widget that declares `defaultEnabled: true`. A Bot shows under its display name
(`crewDisplayName`) wherever the project lists it; `bots[]` keeps its name. The
embedding component list calls the Task Runner's `/projects` page *Task Runner*, so
it is not confused with this feature.

## Default apps

Kiro Crew ships no built-in app ([No built-in apps](../../../AGENTS.md#no-built-in-apps)),
so the default project apps are installable examples:

- **UI Review** (`ui-review`) runs its `ui-reviewer` agent over the project's
  repositories through `ctx.turns` and keeps each review's findings in
  `ctx.storage`. Overview card: the latest findings and a run button. Tab: every
  review.
- **Experiments** (`experiments`) takes a hypothesis, has its `experimenter` agent
  test it with one small, reversible experiment, and keeps a report: the verdict and
  confidence, baseline and variant measurements, chart series, a step timeline,
  findings, and screenshots or figures the agent saved in the experiment's capture
  folder (`<data_dir>/captures/<project>/<id>/`). Only plain image files in that
  folder (PNG, JPEG, WebP or GIF by their first bytes, at most 5 MB, never a link)
  are kept and served, so a path in the agent's reply is never opened. Overview
  cards: a verdict donut with the latest headline numbers, and a gallery of the
  latest screenshots. Tab: a list beside each experiment's report, with a
  before-and-after slider over the baseline and variant screenshots.
- **Project Pulse** (`project-pulse`) reads the project's repositories with
  read-only, time-bounded git commands. Overview cards: *Checkpoints* (recent commits
  with their agent or author and diff size), *Attribution* (the share of the last 30
  days' new lines written with agents, by agent) and *Trails* (branches in flight with
  their diff, ahead/behind and agents). Tab: *Ask history*, where its `historian`
  agent searches the history and cites commits. A commit is an agent's when its author
  or a `Co-authored-by` trailer names a known coding agent, the trailer agents write
  themselves, so no hook is needed and older history counts. A repository's own
  config is not trusted: every command runs with `core.fsmonitor=false`,
  `core.pager=cat` and an empty `diff.external` on the command line (which wins over
  every config file), `log` and `diff` add `--no-ext-diff --no-textconv`, and the
  pager, external-diff and ssh program names are removed from the environment, so a
  planted `.git/config` runs nothing.

Every agent tool these apps run passes the host's tool gate under the app's identity,
and `test/test_project_widget_example_apps.py` keeps them installable and working.

## Tests

| Test | Pins |
|---|---|
| `test/test_project_spaces_api.py` | Create with folders and rollback, field validation, app callers refused, repos edits, delete keeps folders, lenient read and strict write |
| `test/test_manifest_project_widgets.py` | The widget manifest schema, its cap, signature coverage and path containment |
| `test/test_project_widget_example_apps.py` | The default apps' manifests, widget files and routes, and Project Pulse's git reads against a real repository |
