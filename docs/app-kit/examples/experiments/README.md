# Experiments — project widget example

A default project app: propose a hypothesis about a project ("caching the config read
halves startup time") and an agent tests it with one small, reversible experiment,
then records a verdict on the project's page. It shows the
`contributes.projectWidgets` seam
([manifest-reference](../../manifest-reference.md#contributesprojectwidgets--widgets-on-a-project)),
`useProjectSpace()`, `ctx.turns` and `ctx.storage`.

| Piece | What it does |
|---|---|
| `scoreboard` widget (overview card) | A donut of supported, refuted, inconclusive and running experiments, and the latest three with their headline change |
| `gallery` widget (overview card) | The latest experiments as picture tiles: the screenshot each saved, or its headline measurement and sparkline |
| `lab` widget (project tab) | Propose a hypothesis; pick an experiment and read its report: a before-and-after slider, more screenshots, measurement cards, line and bar charts, the steps it ran, findings, method, result and next step |
| `GET /api/apps/experiments/projects/{project}/experiments` | The project's experiments |
| `POST /api/apps/experiments/projects/{project}/experiments` with `{"hypothesis": "...", "repos": [...]}` | Starts an experiment; at most two run at once per project |
| `GET /api/apps/experiments/projects/{project}/experiments/{id}/images/{file}` | One image the experiment saved |
| `experimenter` agent + `run-experiment` skill | Runs the experiment in a scratch copy, never the working tree, saves screenshots in the experiment's capture folder, and ends with a JSON report |

## The report

The skill asks the agent to end with one JSON object. `backend/report.py` checks and
caps every field: `verdict`, `title`, `confidence` (0 to 100), `method`, `result`,
`next`, `findings`, `metrics` (`baseline` and `variant` with a unit and which
direction is `better`), `charts` (`line` or `bar`, up to four series), `steps` (a
timeline with `ok`, `fail` or `info` outcomes) and `images`.

Images are files, never data in the reply. Each experiment gets
`<data_dir>/captures/<project>/<id>/`, the prompt names it, and when the turn ends
`backend/captures.py` keeps only plain PNG, JPEG, WebP or GIF files there, checked by
their first bytes, at most 5 MB each, never a link. A path the agent writes in its
reply is never opened. The capture folders of experiments past the 50 kept are
deleted.

All three widgets declare `"defaultEnabled": true`. The widgets are hand-written ES
modules under `ui/widgets/`, so the app installs as it is, with no build step. Every
tool the experimenter asks for passes the host's tool gate under the app's identity,
and a call the gate neither grants nor denies goes to your approval prompt.

## Install

```bash
kirocrew app install ./experiments
```

Then trust and enable the app from the App Store, and open a project from
**Projects** in the sidebar.
