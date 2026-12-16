# github-triage

A Claude Code plugin that labels new GitHub issues by your repository's own rubric, every 30 minutes, with nobody
running anything.

- **Your rules, in your repository.** You list the labels in `.github/triage/config.json` and write how to choose
  between them in `.github/triage/rubric.md`. The plugin holds no project knowledge.
- **It only ever adds.** It fills the label groups an issue lacks and leaves one short comment. A label a person
  set always stands.
- **It runs on your Claude subscription,** through `claude -p` on your own machine. No API key, no GitHub Action.
- **Optional arc inbox.** A team can steer an agent's work through plain comments on issues, and see each one
  marked 👀 when read and 🚀 when done. You start an arc with `/github-triage:arc`; from then on the plugin watches
  the issues and hands the agent each new comment, even while it is idle.
- **Optional notifications.** The plugin posts a card to Teams, or JSON to any webhook, when the job triages an
  issue and when an agent asks the team a question. See [`docs/notifications.md`](docs/notifications.md).

## Install

```bash
claude plugin marketplace add Carter-Apas/github-triage
claude plugin install github-triage@github-triage
```

Install it for your user (the default scope), so the schedule can find it. You need `gh` (signed in), `claude` and
Node 20.11 or later.

Claude is billed to your subscription, unless `ANTHROPIC_API_KEY` is set where the job runs. Then it uses the API.

## Set up a repository

Two separate steps, each a command you run in Claude Code. Claude never starts either by itself.

**1. Write the config and rubric**, once per repository, in the repository:

```text
/github-triage:configure
```

Claude reads the project, then asks you one topic at a time for what goes in `.github/triage/config.json` and
`rubric.md`, proposing an answer from the project's docs and issues for each. It drafts both files from your
answers, creates the labels, and tries the rubric on issues you know. The [configure skill](skills/configure/SKILL.md)
lists every question. To write the files by hand instead, [`docs/configuring.md`](docs/configuring.md) explains
every field of the config and every section of the rubric. Commit them so the team shares them.

**2. Schedule the job**, on one machine, as the user it should run as, from the repository's checkout:

```text
/github-triage:schedule
```

Claude checks the machine, the plugin install and the files in the checkout, creates any missing labels, and
schedules the job. If the repository has no files yet, you can paste a config and rubric instead, and it writes
them into the checkout and checks them first. The [schedule skill](skills/schedule/SKILL.md) lists every step.

The job reads `.github/triage/` from that checkout on every run, whatever branch is checked out, so an edit to the
rubric or labels applies on the next run with no merge. If you move the checkout, run `gh-triage schedule` again
from its new place.

## What agents are told

In a repository with `.github/triage/config.json`, the plugin starts every Claude Code session with the
repository's issue rules. Elsewhere it adds nothing.

- File issues without labelling them; the triage job does that.
- A label table generated from `config.json`: each group, its labels, one or several, and its `description`.
- The issues-are-the-backlog rule, and closing what a pull request finishes.
- The arc rules and the arc inbox, when the config turns the inbox on: who starts an arc, moving `arc:next`
  issues to `arc:current`, what to take when nothing is next (`inbox.pickUp`), branching and stacked pull
  requests, and what happens to unfinished issues at the close.

`gh-triage rules` prints exactly what agents get. Nothing goes in your `CLAUDE.md`.

## What a run does

```mermaid
flowchart LR
  A[Open issues] --> B{Lacks a label group?}
  B -- no --> Z[Left alone]
  B -- yes --> C[claude -p, no tools]
  C --> D{Answer valid?}
  D -- no --> R[Refused, counted]
  D -- yes --> E[Missing labels added]
  E --> F[One comment]
```

## What it trusts

- **Only the team's words reach the model.** Issues and comments by anyone other than the repository's owner,
  members and collaborators are left out.
- **The model can only choose from your lists.** It runs with no tools, no settings, no MCP servers and no
  skills, from an empty folder, held to a JSON Schema built from your config. The triager then checks every value
  again. A label outside the lists, a reserved label such as `priority:p0`, a mention, a link or markup refuses
  the whole answer, and nothing is written.
- **The rules in your checkout run.** The scheduled job reads the config and rubric from the checkout it was
  scheduled from, as they are on disk, committed or not.
- **A broken issue does not cost a call forever.** An answer refused three runs in a row is left alone until
  `gh-triage retry N`. A GitHub or Claude outage stops the run, uncounted, and the next run tries again.

## Commands

`gh-triage` is on Claude's `PATH` while the plugin is enabled, so in a session you can ask Claude to run any of
these. It is not on your terminal's `PATH`. From a terminal, run `bin/gh-triage` in the folder that
`claude plugin list --json` gives as the plugin's `installPath`.

| Command | Does |
| --- | --- |
| `gh-triage run --dry-run` | Shows what a run would label, and writes nothing. |
| `gh-triage run --dry-run --fresh --issue N` | Triages issue N as if it had no labels. Add `--config-dir .github/triage` to try the rubric in your checkout. |
| `gh-triage check-config [--create-labels]` | Checks the config, and that its labels exist on GitHub. |
| `gh-triage rules` | Prints the issue rules agents are given at session start. |
| `gh-triage schedule [--every 30]` | Schedules the repository checked out in the current folder on this machine, reading its config and rubric from that checkout. One job serves every scheduled repository, so `--every` sets the interval for all of them: 5, 6, 10, 12, 15, 20, 30 or 60 minutes on Linux, any whole number from 5 to 1440 on macOS. |
| `gh-triage status` | Shows what is scheduled and the latest runs. |
| `gh-triage unschedule [--all]` | Stops it. |
| `gh-triage retry N` | Asks about a refused issue again. |
| `gh-triage inbox` | Unread team comments on the running arc's issues (labelled `arc:current`). Like `reply`, it reads the config and rubric from the checkout it runs in. |
| `gh-triage mark ID read\|done`, `gh-triage reply N TEXT` | Answer the inbox. |
| `gh-triage ask N TEXT` | Posts an agent's question on issue N, and sends it to this machine's notification destinations. |
| `gh-triage notify add ADDRESS`, `notify list`, `notify remove NUMBER`, `notify test` | Choose where this machine sends the repository's [notifications](docs/notifications.md). |
| `gh-triage watch [--every 120]` | What the plugin's monitor runs: checks the inbox every 120 seconds and prints a line for new comments. Claude Code starts it when you run `/github-triage:arc`; you do not run it. |

## How comments reach the agent

You start an arc by running this in Claude Code, in a repository whose config has an `inbox`:

```text
/github-triage:arc
```

Claude moves the `arc:next` issues to `arc:current`, or resumes the arc that is running, and asks you where to
branch. Claude never runs it by itself. The [arc skill](skills/arc/SKILL.md) lists every step.

Running the skill also starts the plugin's monitor in that session. It runs `gh-triage watch`, which checks the
`arc:current` issues every two minutes. A check that finds
nothing prints nothing, so it costs the agent no tokens. When a team member comments, the monitor prints one line
naming the comment, and Claude Code hands it to the agent, waking it if it is idle. The agent then reads, answers
and marks the comment by the [arc-inbox skill](skills/arc-inbox/SKILL.md).

- Each comment is announced once, and again if it is edited.
- Only the session where you ran `/github-triage:arc` is told. Other sessions open in the repository are left
  alone.
- The monitor ends with its session and does not come back when you reopen or resume it. Run `/github-triage:arc`
  again and choose to resume: the first check reports everything unread.
- Nothing watches in a headless session (`claude -p`).
- The monitor reads `config.json` from the checkout on every check.

## Where things live on your machine

| What | Where |
| --- | --- |
| Scheduled repositories and their checkouts | `~/.config/github-triage/repos.json` |
| Notification addresses, readable only by you | `~/.config/github-triage/notify.json` |
| Run log | `~/.local/state/github-triage/runs.log` |
| Refusal counts | `~/.local/state/github-triage/<owner>__<repo>/refusals.json` |
| The job | macOS: `~/Library/LaunchAgents/com.github-triage.run.plist`. Linux: a crontab line tagged `# github-triage`. |

On macOS the job is a LaunchAgent rather than cron, because it runs inside your login session, where the keychain
holding the `gh` and `claude` sign-ins is open. Nothing runs while the machine is off or asleep. The next run
catches up.

On a Linux desktop, `gh` may keep its token in the system keyring, which cron cannot open. Sign in with
`gh auth login --insecure-storage`, or set `GH_TOKEN` in your crontab. Check the first runs in the log.

## Labels match exactly

A group counts as filled only by a label listed in the config (case does not matter). A person's label that is
not in the list, such as an old `area:retired`, does not fill the group, so the triager adds one from the list.

## Develop

```bash
node --test test/*.test.mjs
claude --plugin-dir .          # try the skills in a session
```

The plugin has no dependencies.
