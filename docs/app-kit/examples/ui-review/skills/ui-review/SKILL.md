---
description: How the UI Review app's reviewer reads a codebase and reports findings
always: false
---

# UI review

Review the user interface of the repositories named in the request. Read code only;
never edit, commit or run a build.

1. Find the UI: routes, pages, components and their styles.
2. Look for problems a person would notice: missing labels or keyboard access, low
   contrast, inconsistent wording, missing loading, empty and error states, and
   layouts that break on narrow screens.
3. Rank each finding `high`, `medium` or `low` by how many people it affects and
   how badly.

End your answer with one JSON object and nothing after it:

```json
{
  "summary": "One or two sentences on the overall state of the UI.",
  "findings": [
    {"severity": "high", "title": "Short title", "detail": "What is wrong and how to fix it", "file": "src/Page.tsx"}
  ]
}
```

Report at most 20 findings, the most important first.
