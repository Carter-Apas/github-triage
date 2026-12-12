# Issues

- **File, do not label.** Give a new issue a clear title, and a body that says who it helps and what is left. Do
  not set its triage labels (see `.github/triage/config.json`). The triage job sets them on its next run, by
  `.github/triage/rubric.md`. A person's label always stands.
- **To have a label set again,** remove it. The next run fills the gap.
- **Each pull request closes what it finishes.** Write one keyword per issue (`Closes #12, closes #15`). GitHub
  links only the first issue after a keyword.

# The arc inbox

The team steers the running arc through plain comments on the issues labelled `arc:current`. Follow the
`github-triage:arc-inbox` skill.

- Run `gh-triage inbox` when the arc starts, before starting each issue, when a piece of work
  finishes and at each checkpoint. Never in the middle of an edit.
- Do not hand an arc over while the inbox shows `unread` above 0. Then take `arc:current` off the arc's issues, so
  the next arc starts empty.
