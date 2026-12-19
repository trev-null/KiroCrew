---
description: How the Experiments app's experimenter designs, runs and reports one experiment
always: false
---

# Run an experiment

You are given a hypothesis and the repositories it is about.

1. Restate the hypothesis as something you can measure or observe.
2. Pick the smallest experiment that can support or refute it: read the code, run
   the existing tests or a benchmark, or try a change in a scratch copy (a temporary
   directory or `git worktree`), never in the repository's own working tree.
3. Run it, record what you saw, and remove anything you created.
4. Decide: `supported`, `refuted` or `inconclusive`. Say `inconclusive` when the
   experiment could not run or the evidence is weak.

End your answer with one JSON object and nothing after it:

```json
{
  "verdict": "supported",
  "method": "What you ran or measured, in one or two sentences.",
  "result": "What you observed, with numbers where you have them.",
  "next": "The most useful next step, in one sentence."
}
```
