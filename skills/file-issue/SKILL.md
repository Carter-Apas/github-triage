---
name: file-issue
description: File a GitHub issue in a repository that uses github-triage (it has .github/triage/config.json), leaving the triage labels to the scheduled triager. Use when opening, filing or creating an issue, or deferring work to the backlog, in such a repository.
---

# File an issue

The repository's triage job labels new issues by its own rubric. Your part is an issue it can judge.

1. **Search first.** `gh issue list --state open --search "<words>"`. If an open issue covers the same theme, add
   to it (a comment, or an item in its checklist) instead of opening another.
2. **Write a clear title** that says what is wrong or wanted, not where you noticed it.
3. **Write a body** that says who it helps, what is wrong or missing, and what is left to do. Use a checklist for
   several items. Include anything only you know: logs, the commit, what you ruled out.
   Group minor work on one theme into one issue a team could pick up. Do not open an issue for each small item.
4. **Do not set the triage labels.** `.github/triage/config.json` lists them. The next run sets them, and leaves
   one short comment saying why. Other labels, such as an arc's, are fine.

```bash
gh issue create --title "..." --body-file body.md
```

If the person wants to see how it will be labelled before it is filed, open it, then run
`gh-triage run --dry-run --issue N`.
