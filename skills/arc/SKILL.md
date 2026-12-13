---
name: arc
description: Start an arc, or resume the one that is running, in a repository whose .github/triage/config.json has an "inbox". Running it starts the watch that hands this session the team's comments on the arc's issues. Run it with /github-triage:arc.
disable-model-invocation: true
---

# Start or resume an arc

A person ran this skill, which is what starts an arc. Running it also started the plugin's monitor for this
session: it checks the arc's issues every two minutes and hands you each new team comment as a monitor event, even
while you are idle. Only the session where this skill ran is told.

The labels below are the defaults, `arc:current` and `arc:next`. Use the ones in this session's issue rules, which
come from the repository's `.github/triage/config.json`. If the rules have no "Arcs and the arc inbox" section,
the config has no `inbox`: tell the person to add one (`/github-triage:configure`), and stop.

## 1. See whether an arc is running

```bash
gh-triage inbox
```

- **It lists `arc:current` issues:** an arc is running. **Ask** whether to resume it. If so, go to "Resume".
  If the person wants a new arc instead, the running one has to be closed first, by the rules for the close of an
  arc. Do not relabel anything until they say so.
- **It says no issue is labelled:** no arc is running. Go on to step 2.

## 2. Choose the arc's issues

```bash
gh issue list --label arc:next --state open
```

- Show the person the list, and **ask** whether this is the arc. They may add or drop issues.
- If nothing carries `arc:next`, **ask** what the arc is for. When the rules give a pick-up order, offer the issues
  it names.

## 3. Move them into the arc

For each issue, add `arc:current` and take off `arc:next`:

```bash
gh api -X POST "repos/{owner}/{repo}/issues/N/labels" -f "labels[]=arc:current"
gh api -X DELETE "repos/{owner}/{repo}/issues/N/labels/arc:next"
```

The monitor's next check then reports every unread team comment on them. Handle each by the
`github-triage:arc-inbox` skill before starting the issue it is on.

## 4. Branch and start

**Ask** whether the arc branches off the default branch or off the previous arc's open pull request. Then start
work, by the arc rules in this session's issue rules.

## Resume

Use this when the session that ran the arc was closed, or the arc was handed to you.

1. Relabel nothing.
2. Handle every comment `gh-triage inbox` showed as unread, by the `github-triage:arc-inbox` skill.
3. Find where the arc stands: its branch and pull request, and the repository's working notes.
4. Tell the person what is done and what is left, then carry on.
