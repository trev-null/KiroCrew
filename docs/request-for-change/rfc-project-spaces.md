---
title: Project spaces -- a folder-backed project page with app-contributed widgets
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

# RFC: Project spaces

- Status: `draft`. Acceptance requested from a maintainer. Nothing of it is on
  main at `cb92d48181`. A reference implementation exists on a fork branch
  (`trev-null/KiroCrew` `claude/project-thread-9pr60a` at `19d5102b7`), with its
  spec `docs/system-specs/modules/project-spaces.md`.
- Upstream code read at `cb92d48181`.
- Related: [rfc-crew-projects](rfc-crew-projects.md) (`draft`) proposes a Project as
  a synced bundle of context sources. This document proposes something narrower
  and asks, in section 11, how the two should relate before either is built.

## 1. Summary

A **project space** ("Projects" in the dashboard) is a page over things that
already exist: a chat folder, the repositories the work happens in, the threads
filed under that folder, the Bots that work there, and widgets that installed apps
contribute. Free-form chats keep working as they do; a project is a more guided
way into the same chats.

The one new platform seam is `contributes.projectWidgets`: an app can put up to six
widgets on a project's overview or under its Apps tab, and read the project it is
in with `useProjectSpace()`. The default widgets are installable example apps under
`docs/app-kit/examples/`, never built-in apps.

## 2. Motivation

### 2.1 Current state

Verified at `cb92d48181`:

- Chats are grouped only by folders. A folder may carry a `project_dir`, which a
  session in it starts in. Nothing names a set of repositories, gathers the
  threads about them, or shows the state of the work at a glance.
- `/projects` and `/api/projects` are the Task Runner's, and `/api/workspaces` is
  the agent workspaces'. There is no Project store on main
  ([rfc-crew-projects](rfc-crew-projects.md)'s index row: PR #7181 closed, PR
  #11678 closed unmerged).
- Apps can contribute pages, panel tabs and other contribution points
  ([rfc-app-contribution-points](rfc-app-contribution-points.md)), but nothing that
  belongs to one project.

### 2.2 What people asked for

A developer working across a few repositories wants one place that says "this work
happens here", lists the threads and Bots on it, and shows live checks (a UI
review, an experiment's verdict, recent commits and who wrote them) without
opening a chat.

## 3. Goals

1. A project is a thin record over a chat folder. Moving a chat into or out of the
   folder in the sidebar moves it into or out of the project, so the sidebar,
   search and every chat feature keep working unchanged.
2. Deleting a project never deletes a folder or a thread.
3. Any app can contribute project widgets through the App Kit, with the same
   signing, containment and permission rules as a panel tab.
4. Core ships no app. The default widgets are examples a person installs.

## 4. Non-goals

- A synced or portable project. Nothing here crosses installs; that is
  [rfc-crew-projects](rfc-crew-projects.md)'s ground.
- Scoping memory, steering, skills, MCP servers or governance to a project.
- Per-project permissions, or sharing a project in a Shared Crew.
- Scheduled or automatic triggers for the example apps.

## 5. Design

### 5.1 Model and store

One record per project in `<data home>/project_spaces.json`: `id`, `name`,
`description`, `folder_id` (the project folder, whose `project_dir` is the first
repository), `repos[]` (up to 12, each with a child folder), `apps[]`,
`hidden_widgets[]`, `bots[]`, timestamps. At most 200 projects. Threads are not
stored: a thread belongs to a project when its slot is filed in the project folder
or a descendant. The file is written whole under a lock with `atomic_write`; a read
is lenient, and a write refuses to replace a file it could not read.

### 5.2 Routes

`GET`, `POST`, `PATCH` and `DELETE` under `/api/project-spaces`, plus
`POST /api/project-spaces/{id}/repos`, all `project_spaces.*` actions at the
`UNSTABLE` tier. Create validates each repository directory as a folder's
`project_dir` is validated, makes the folders, and removes them again if the write
fails. Writes are the owner's; an app credential is refused `project_app_refused`.
Every write is a SEL audit row. The code name is *project space* because the short
names are taken (2.1); the dashboard says Projects, and the embedding catalogue
calls the Task Runner's page *Task Runner* so the two are not confused.

### 5.3 The widget seam

`contributes.projectWidgets` (`apps/manifest_project_widgets.py`): up to six
widgets per app, each `{id, title, description?, icon?, entry, size, placement,
defaultEnabled}`. `placement` is `overview` (a card) or `tab` (under the project's
Apps tab, so the page's own tabs never grow). The contribution is browser-only;
every `entry` is covered by the manifest signature and the `ui/` containment check.
A widget mounts in the ordinary `AppHost` with no session key, inside a
`ProjectSpaceContext`, and reads `{id, name, description, folderId, repos,
placement}` from `useProjectSpace()`, a copy that carries no Bot names and no other
app's settings. It calls its own backend through `useAppApi()` under its declared
permissions. A malformed declaration is skipped with a warning, so one app cannot
take a project page down. The seam raises the App Kit SDK level by one.

### 5.4 The example apps

Under `docs/app-kit/examples/`, each installable as it is: **UI Review** (an agent
reviews the project's repositories through `ctx.turns`), **Experiments** (an agent
tests one hypothesis with a small reversible experiment and keeps a report, with
screenshots kept only if they are plain image files by their bytes), and **Project
Pulse** (read-only, time-bounded git reads: recent commits, the share of recent
lines written with agents, branches in flight, and an agent that answers questions
about history). Every agent tool they run passes the host's tool gate under the
app's identity.

### 5.5 Frontend

`website/src/pages/projectSpaces/`, routed at `/project-spaces/*`: a list, a
create dialog, and a project page with Overview, Threads, Apps, Bots and Settings.
Every string is in every catalog.

## 6. Backward compatibility

Compatible. New file, new routes, a new optional manifest key and a new page. No
existing route, key or validator changes. An app that does not declare
`projectWidgets` is unaffected. Removes nothing.

## 7. Security considerations

- **The store is agent-reachable today, and must not be.** In the fork,
  `project_spaces.json` sits in the data home with no sandbox disposition, so it is
  `VISIBLE`: an agent shell can write it. Its `repos[]` are directories an app's
  agent and Project Pulse's git reads then run in, and its `apps[]` decide which
  apps' widgets mount. This is the class that ended
  [rfc-crew-projects](rfc-crew-projects.md)'s PR #7181: authority read back from
  state an agent shell can write. Phase 1 must make the file a `READONLY` crew-home
  leaf, add it to the disposition pin in `test_sandbox_governance_mask.py`, and
  re-validate every `repos[]` entry on read, not only on the create route.
- **Git in a repository the person named.** Project Pulse runs `git` in the
  project's repositories. A repository's own `.git/config` can name programs git
  runs (`core.fsmonitor`, `core.pager`, hooks on some commands). Its reads must run
  with those disabled (`-c core.fsmonitor=false`, no pager, read-only commands
  only), and a test should plant such a config and show nothing runs.
- **Widgets.** A widget is app UI under the same signing, containment and
  permission rules as a panel tab. It sees the project's name, description,
  folder and repository paths, and nothing else.
- **Captured images.** Only files in the experiment's own capture folder whose
  first bytes are PNG, JPEG, WebP or GIF, at most 5 MB, never a link, are kept and
  served, so a path in the agent's reply is never opened.

## 8. Migration plan

| Phase | Ships | Exit criteria |
|---|---|---|
| 0 | This document and its index row. | Accepted, or section 11 answered. |
| 1 | Store, routes and the project page, with no widgets. | A project's threads equal the folder subtree's (including a folder cycle); deleting a project leaves every folder and thread; an app credential's write is refused; the sandbox cannot write `project_spaces.json`; a hand-planted `repos[]` entry that fails `project_dir` validation is dropped on read. |
| 2 | `contributes.projectWidgets`, `useProjectSpace()`, the SDK level. | An entry outside `ui/` or not covered by the signature is refused; a malformed declaration renders the rest of the page; the level mirror tests pass. |
| 3 | The example apps. | Each installs from `docs/app-kit/examples/` and passes `test_project_widget_example_apps.py`; Project Pulse runs nothing a planted `.git/config` names. |

## 9. Alternatives considered

- **Build the bundle Project first.** [rfc-crew-projects](rfc-crew-projects.md)
  carries sync, sources, memory and MCP by name; its first implementation took
  twelve review rounds and closed. A page over folders delivers the guided view now
  and can later be backed by a bundle (section 11, question 1).
- **Store threads on the project.** Rejected: a second membership list would drift
  from the sidebar's folders.
- **Ship the widgets as built-in apps.** Rejected by the No built-in apps rule.

## 10. Testing

`test/test_project_spaces_api.py`, `test/test_manifest_project_widgets.py`,
`test/test_project_widget_example_apps.py` and `website/src/test/projectSpaces.test.ts`
on the fork branch, plus the sandbox and git-config tests section 7 requires, which
the fork does not yet have.

## 11. Open questions

1. **How does this relate to [rfc-crew-projects](rfc-crew-projects.md)?** Three
   options: (a) project spaces is the "project view" that document names, and a
   synced bundle later backs it; (b) the two stay separate features with different
   names; (c) this waits for that document's thin Project. The fork assumes (a).
2. **The name.** The dashboard would have a Projects page beside the Task Runner's
   `/projects`. Is "Projects" right, or should the page be named for what it is
   (for example "Workspaces", which is also taken)?
3. **Example apps' home.** Should UI Review, Experiments and Project Pulse live
   under `docs/app-kit/examples/`, or in their own repositories in the official
   registry from the start?
