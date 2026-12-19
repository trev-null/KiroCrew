# Experiments — project widget example

A default project app: propose a hypothesis about a project ("caching the config read
halves startup time") and an agent tests it with one small, reversible experiment,
then records a verdict on the project's page. It shows the
`contributes.projectWidgets` seam
([manifest-reference](../../manifest-reference.md#contributesprojectwidgets--widgets-on-a-project)),
`useProjectSpace()`, `ctx.turns` and `ctx.storage`.

| Piece | What it does |
|---|---|
| `scoreboard` widget (overview card) | Supported, refuted and running counts, and the latest three verdicts |
| `lab` widget (project tab) | Propose a hypothesis; read each experiment's method, result and next step |
| `GET /api/apps/experiments/projects/{project}/experiments` | The project's experiments |
| `POST /api/apps/experiments/projects/{project}/experiments` with `{"hypothesis": "...", "repos": [...]}` | Starts an experiment; at most two run at once per project |
| `experimenter` agent + `run-experiment` skill | Runs the experiment in a scratch copy, never the working tree, and ends with a JSON verdict |

Both widgets declare `"defaultEnabled": true`. The widgets are hand-written ES
modules under `ui/widgets/`, so the app installs as it is, with no build step. Every
tool the experimenter asks for passes the host's tool gate under the app's identity,
and a call the gate neither grants nor denies goes to your approval prompt.

## Install

```bash
kirocrew app install ./experiments
```

Then trust and enable the app from the App Store, and open a project from
**Projects** in the sidebar.
