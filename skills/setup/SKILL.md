---
name: setup
description: Set up github-triage for a GitHub repository, so new issues are labelled by the repository's own rubric on a schedule. Drafts .github/triage/config.json and rubric.md from the repository's docs and issues, creates the labels, tries the rubric on real issues, and schedules it. Use when someone wants issue triage, automatic issue labelling, or to adopt this plugin in a repository.
---

# Set up issue triage for a repository

The result is two files under `.github/triage/` in the repository, merged to its default branch, and a schedule
on this machine. After that, a new issue is labelled within the interval with nobody acting.

| File | What it holds |
| --- | --- |
| `config.json` | The label groups and the labels allowed in each. The triager refuses any other label. |
| `rubric.md` | How to choose between those labels, for this project. The triage model reads it as its system prompt. Coding agents never load it. |

Nothing goes in `CLAUDE.md`. In a repository with a config, this plugin gives every session the agent rules at its
start: file issues without labelling them, a label table generated from `config.json`, and the arc inbox rules when
the inbox is on. `gh-triage rules` prints them.

The command-line tool is `gh-triage`. It is on your `PATH` while this plugin is enabled. `gh-triage --help` lists
everything it does.

Work through the steps in order. Talk with the person at each point marked **Ask**. Do not decide those yourself.

## 1. Check the machine

Run `gh auth status`, `claude --version` and `node --version` (20.11 or later). If `gh` lacks the `repo` scope,
or anything is missing, say what to install and stop.

Find the repository with `gh repo view --json nameWithOwner,defaultBranchRef`. If `.github/triage/config.json`
already exists, this is a change to an existing setup: read both files and go to the step the person wants.

## 2. Learn the project

Read what says what the project is for and who it serves: `README.md`, any vision or roadmap document, and
`CLAUDE.md` if there is one. Then read the open issues and the labels in use:

```bash
gh issue list --state open --limit 100 --json number,title,labels,body
gh label list --limit 200
```

Note the labels the team already uses for kind, priority, area or size. Reuse them where they fit. A team that
already has `type:bug` should not get a second `bug`.

## 3. Agree the label groups

**Ask** which groups every issue should get. Propose the common four, adapted to what you found:

- **kind**: one of `bug`, `feature`, `tech-debt`.
- **area**: one or more of the project's own areas (several allowed). Derive them from the project's purpose,
  four to eight of them, each with real issues as examples.
- **priority**: one of `priority:p1` to `p3`, with `priority:p0` reserved for people.
- **size**: one of `size:s`, `m`, `l`.

A group can be dropped. A team may want only kind and area. Ask also:

- Is there a label for "a person should check this"? (default `triage:unsure`)
- Which labels mean "never triage this issue"? (for example questions that agents open to people)
- Do they want the **arc inbox**, so a team steers an agent's work through comments on the issues labelled
  `arc:current`? If not, leave `inbox` out. If so, ask which labels an arc that finishes early should take when
  nothing is labelled `arc:next`, in order (such as `["bug", "tech-debt"]`), and set them as `inbox.pickUp`.

## 4. Draft the files

Copy the templates and fill them in:

- `${CLAUDE_PLUGIN_ROOT}/templates/config.json` to `.github/triage/config.json`. Choose an `agentMarker` that
  names the repository, such as `<!-- myrepo-agent -->`. The schema in its `$schema` line gives editor hints.
- `${CLAUDE_PLUGIN_ROOT}/templates/rubric.md` to `.github/triage/rubric.md`. Fill every section from what you read
  in step 2. Use real issue numbers in the examples. Write the tie-breakers for the pairs of areas that overlap.
- Give each group a one-line `description`. It becomes the "Meaning" column of the label table agents see.

Do not describe the answer format in the rubric. The triager appends it, generated from `config.json`.

Check the config: `gh-triage check-config --config-dir .github/triage`. It lists any label that does not exist
on GitHub yet. **Ask** before creating them, then run it again with `--create-labels`.

## 5. Try the rubric on real issues

Pick 5 to 10 issues the person knows well, of different kinds. Run the rubric on them as if they had no labels.
This writes nothing:

```bash
gh-triage run --dry-run --fresh --config-dir .github/triage --issue 12 --issue 15 --issue 31
```

Show the person each result beside the issue's current labels. **Ask** where they disagree, change the rubric
(usually a tie-breaker or an example), and run it again. Stop when they are content. Sizes are guesses; do not
chase them.

## 6. Merge the files

The schedule reads `config.json` and `rubric.md` from the default branch only, so nobody's unmerged edit runs
unattended.

If `CLAUDE.md` (or `AGENTS.md`) already tells agents how to label issues, **ask** whether to remove that: the
plugin now gives the rules, and two sources drift apart. Run `gh-triage rules` to show the person what agents will
be told.

Commit the two files on a branch and open a pull request, if the person wants that.

## 7. Schedule it

Once the files are on the default branch, schedule the repository on this machine:

```bash
gh-triage schedule --repo OWNER/NAME --every 30
```

It needs the plugin installed for this user, through `claude plugin install`. A plugin installed for one project,
or loaded for one session with `--plugin-dir`, is not enough. On macOS it installs a LaunchAgent, and on Linux a
crontab line. On Linux the interval must be 5, 6, 10, 12, 15, 20, 30 or 60 minutes. The first run starts within
the interval (on macOS straight away). Check with `gh-triage status`.

On Linux, if `gh` keeps its token in the system keyring, cron cannot read it. Look at the first runs in the log,
and if `gh` fails, sign in with `gh auth login --insecure-storage`.

Nothing runs while the machine is off or asleep. The next run catches up.

## Afterwards

- To change the rubric, edit `.github/triage/rubric.md` and merge. The next run uses it.
- To have an issue triaged again, remove the label it should reconsider.
- An issue whose answer is refused three runs in a row is left alone. `gh-triage retry N` clears it.
- `gh-triage unschedule --repo OWNER/NAME` stops it for one repository; `--all` removes the job.
