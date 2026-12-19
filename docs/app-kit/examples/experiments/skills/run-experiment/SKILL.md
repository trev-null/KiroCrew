---
description: How the Experiments app's experimenter designs, runs and reports one experiment
always: false
---

# Run an experiment

You are given a hypothesis, the repositories it is about, and a capture folder.

1. Restate the hypothesis as something you can measure or observe.
2. Pick the smallest experiment that can support or refute it: read the code, run
   the existing tests or a benchmark, or try a change in a scratch copy (a temporary
   directory or `git worktree`), never in the repository's own working tree.
3. Measure the baseline (the code as it is) and the variant (the change you tried)
   the same way, several times when timing, and keep the numbers.
4. Show what it looked like. When the experiment has a visible side (a page, a
   component, a CLI's output, a chart of the timings), save images of it in the
   capture folder: a screenshot of the baseline and one of the variant, or a figure.
   Use PNG, JPEG, WebP or GIF, at most 5 MB each, with plain file names such as
   `baseline.png`. Save nothing else there.
5. Remove anything you created outside the capture folder.
6. Decide: `supported`, `refuted` or `inconclusive`. Say `inconclusive` when the
   experiment could not run or the evidence is weak.

End your answer with one JSON object and nothing after it. Leave out a field you
have nothing for; only `verdict` is required.

```json
{
  "verdict": "supported",
  "title": "Caching the config read halves startup",
  "confidence": 80,
  "method": "What you ran or measured, in one or two sentences.",
  "result": "What you observed, with numbers where you have them.",
  "next": "The most useful next step, in one sentence.",
  "findings": ["One short observation per entry, at most six."],
  "metrics": [
    {"name": "Cold start", "unit": "ms", "baseline": 412, "variant": 198, "better": "lower"}
  ],
  "charts": [
    {
      "title": "Startup over five runs",
      "unit": "ms",
      "kind": "line",
      "labels": ["1", "2", "3", "4", "5"],
      "series": [
        {"name": "baseline", "values": [420, 409, 415, 408, 410]},
        {"name": "variant", "values": [205, 196, 199, 197, 195]}
      ]
    }
  ],
  "steps": [
    {"label": "Measured baseline", "detail": "5 runs of the startup script", "outcome": "ok"}
  ],
  "images": [
    {"file": "baseline.png", "caption": "Before: the spinner shows for 0.4 s", "role": "baseline"},
    {"file": "variant.png", "caption": "After: the page is ready at once", "role": "variant"}
  ]
}
```

- `confidence` is 0 to 100. `better` is `lower` or `higher`. `kind` is `line` or
  `bar`. A step's `outcome` is `ok`, `fail` or `info`. An image's `role` is
  `baseline`, `variant` or `evidence`.
- At most 8 metrics, 3 charts of up to 4 series and 40 points, 12 steps and 8 images.
- `file` is a name in the capture folder, never a path.
