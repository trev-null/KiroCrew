# UI Review — project widget example

A default project app: it reviews the user interface of a project's repositories and
keeps the findings on the project's page. It shows the `contributes.projectWidgets`
seam ([manifest-reference](../../manifest-reference.md#contributesprojectwidgets--widgets-on-a-project)),
`useProjectSpace()`, `ctx.turns` and `ctx.storage`.

| Piece | What it does |
|---|---|
| `findings` widget (overview card) | The latest review's summary and top three findings, and a **Run UI review** button |
| `history` widget (project tab) | Every review, newest first, with an optional focus for the next one |
| `GET /api/apps/ui-review/projects/{project}/reviews` | The project's reviews |
| `POST /api/apps/ui-review/projects/{project}/reviews` with `{"repos": [...], "focus": "..."}` | Starts a review; answers at once with the queued review |
| `ui-reviewer` agent + `ui-review` skill | Reads the repositories, changes nothing, and ends with a JSON list of findings |

Both widgets declare `"defaultEnabled": true`, so a project shows them as soon as
the app is enabled. Hiding one on a project's **Apps** tab hides it there only.

The widgets are hand-written ES modules under `ui/widgets/`, so the app installs as
it is, with no build step. A review runs in the background as one of the app's own
agent turns: every tool the reviewer asks for passes the host's tool gate under the
app's identity, and a call the gate neither grants nor denies goes to your approval
prompt.

## Install

```bash
kirocrew app install ./ui-review
```

Then trust and enable the app from the App Store, and open a project from
**Projects** in the sidebar.
