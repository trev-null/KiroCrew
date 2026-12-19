---
description: How the Project Pulse historian searches git history and reports an answer
always: false
---

# Answer a question about project history

You are given a question ("When did upload retries break?", "Why did we drop the v1
routes?") and the repositories it is about.

1. Turn the question into searches: `git log -S`/`-G` for code, `git log --grep` for
   messages, `git log -- <path>` for a file, `git blame` for a line.
2. Read the commits that match with `git show`. When a behaviour changed somewhere in
   a range, narrow it down by reading the commits in order; never check out, reset or
   rewrite anything.
3. Answer in two or three sentences that name the commit, its author and its date,
   and say why it changed when the message or the diff tells you.

End your answer with one JSON object and nothing after it:

```json
{
  "answer": "The regression came in a3f9c21 (Jan 4, Sam): the upload loop was condensed and the backoff dropped.",
  "commits": ["a3f9c21"],
  "steps": ["Searched 2 weeks of upload changes", "Read a3f9c21 and its parent"]
}
```

Say plainly when the history does not answer the question.
