# Project Pulse — project widget example

A default project app that shows what is happening in a project's repositories:
what was committed, who wrote it (an agent or a person), which branches are in
flight, and why something changed. It shows the `contributes.projectWidgets` seam
([manifest-reference](../../manifest-reference.md#contributesprojectwidgets--widgets-on-a-project)),
`useProjectSpace()`, `ctx.turns` and `ctx.storage`.

| Piece | What it does |
|---|---|
| `checkpoints` widget (overview, large) | The latest commits across the project, each with its agent or author, repository, short sha, `+added −removed` and age |
| `attribution` widget (overview, small) | The share of the last 30 days' new lines written with agents, split by agent, against what people wrote |
| `trails` widget (overview, medium) | Branches in flight: diff against the default branch, ahead and behind, and the agents on them |
| `ask` widget (project tab) | Ask "when did X break?" or "why did we drop Y?"; the `historian` agent searches the git history and cites the commits |
| `POST /api/apps/project-pulse/projects/{project}/pulse` with `{"repos": [...]}` | One read of the repositories, shared by the three cards for 30 seconds |
| `GET` / `POST /api/apps/project-pulse/projects/{project}/questions` | The questions asked, and asking a new one |

A commit counts as an agent's when its author or a `Co-authored-by` trailer names a
known coding agent (Claude, Kiro, Codex, Copilot, Gemini, Cursor and others). The
agents write that trailer themselves, so attribution covers history made before the
app was installed, and needs no hook. Every git command is read-only and bounded by
a timeout, and runs nothing a repository's own config names (an fsmonitor, a pager,
an external diff or a diff driver); the historian is told to change nothing, and every tool it asks for
passes the host's tool gate under the app's identity.

All four widgets declare `"defaultEnabled": true`. They are hand-written ES modules
under `ui/widgets/`, so the app installs as it is, with no build step.

## Install

```bash
kirocrew app install ./project-pulse
```

Then trust and enable the app from the App Store, and open a project from
**Projects** in the sidebar. A repository that is not a git work tree is named on
the cards instead of being read.
