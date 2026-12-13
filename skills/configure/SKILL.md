---
name: configure
description: Write a repository's github-triage config and rubric. Asks you, one topic at a time, for what goes in .github/triage/config.json and rubric.md, drafts both from your answers and the repository's own docs and issues, creates the labels, and tries the rubric on real issues. Scheduling the job is separate (/github-triage:schedule). Run it with /github-triage:configure.
disable-model-invocation: true
---

# Write a repository's triage config and rubric

The result is two files under `.github/triage/` in the repository, and the labels they name created on GitHub. Scheduling the job that applies them is a separate step,
`/github-triage:schedule`, often done by someone else on another machine.

| File | What it holds |
| --- | --- |
| `config.json` | The label groups and the labels allowed in each. The triager refuses any other label. |
| `rubric.md` | How to choose between those labels, for this project. The triage model reads it as its system prompt. Coding agents never load it. |

Nothing goes in `CLAUDE.md`. In a repository with a config, this plugin gives every session the agent rules at its
start: file issues without labelling them, a label table generated from `config.json`, and the arc rules when the
inbox is on. `gh-triage rules` prints them.

The command-line tool is `gh-triage`. It is on your `PATH` while this plugin is enabled. `gh-triage --help` lists
everything it does. [`docs/configuring.md`](../../docs/configuring.md) explains every field and section; read it
before step 3.

## How to ask

The person knows the project; you know the format. Your job is to turn what they know into the two files.

- **One topic at a time.** Ask the questions below in order, each on its own. Never send the whole list.
- **Propose, then ask.** Before each question, draft an answer from what you read in step 2, with the issue numbers
  that support it, and ask the person to confirm or correct it. Correcting a draft is quicker than writing one.
- **Offer choices when there are few.** Use a multiple-choice question for yes/no and pick-one questions, with your
  proposal first.
- **Never decide for them.** Where the person has no view, use the default named in the question and say so.
- **Keep a running draft.** After each answer, update the files in `.github/triage/` and say what changed, so an
  interrupted setup can resume from them.

## 1. Check the machine

Run `gh auth status`, `claude --version` and `node --version` (20.11 or later). If `gh` lacks the `repo` scope,
or anything is missing, say what to install and stop.

Find the repository with `gh repo view --json nameWithOwner,defaultBranchRef`. If `.github/triage/config.json`
already exists, this is a change to existing files: read them, ask which part the person wants to change, and go
to that question. If only `config.json` exists, go straight to step 4 for the rubric.

## 2. Learn the project

Read what says what the project is for and who it serves: `README.md`, any vision or roadmap document, and
`CLAUDE.md` if there is one. Then read the open issues and the labels in use:

```bash
gh issue list --state open --limit 100 --json number,title,labels,body
gh label list --limit 200
```

Note the labels the team already uses for kind, priority, area or size. Reuse them where they fit. A team that
already has `type:bug` should not get a second `bug`.

Tell the person in five lines or fewer what you understood the project to be, and which labels it already uses.
Ask them to correct anything wrong before you go on.

## 3. The questions for `config.json`

Copy `${CLAUDE_PLUGIN_ROOT}/templates/config.json` to `.github/triage/config.json` first, then fill it in as the
answers come.

1. **Which label groups should every issue get?** Fills `groups`.
   Propose kind, area, priority and size, adapted to the labels already in use. Any group can be dropped; a team
   may want only kind and area. A group's `name` is lowercase letters, digits and `_`, and may not be `issue`,
   `unsure`, `reason` or `suggest`.
2. **For each group: which labels, one or several per issue, and which only people may set?** Fills each group's
   `labels`, `multiple` and `reserved`.
   Propose the existing labels where they fit. Typical: kind takes one of `bug`, `feature`, `tech-debt`; area
   takes several; priority takes one of `priority:p1` to `p3`, with `priority:p0` reserved for people; size takes
   one of `size:s`, `m`, `l`.
3. **What are the project's areas?** Fills the area group's `labels`.
   Propose four to eight, derived from what the project is for, each with two real issues that belong to it. An
   area that no open issue belongs to is probably not one.
4. **In one line, what does each group mean?** Fills each group's `description`.
   It becomes the "Meaning" column of the label table every agent sees, so write it for an agent filing an issue.
5. **Should an issue the model is unsure about get a label, so a person checks it?** Fills `unsureLabel`.
   Default `triage:unsure`. An empty string turns it off.
6. **Which labels mean "never triage this issue"?** Fills `skipLabels`.
   For example questions that agents open for people. Default none.
7. **Do they want the arc inbox?** Fills `inbox`.
   With it, a person starts each arc of agent work, the team steers it through comments on its issues, and agents
   are told how issues move between arcs. Without it, leave `inbox` out. If yes, ask:
   - The label on the running arc's issues. Fills `inbox.label`; default `arc:current`.
   - The label on issues planned for the next arc. Fills `inbox.next`; default `arc:next`.
   - When an arc finishes early and nothing is planned, which labels it should take, in order. Fills
     `inbox.pickUp`, such as `["bug", "tech-debt"]`. Each must be a label in a group. Default none.

Leave everything else out, so it takes its default, unless the person raises it: `model` (`claude-sonnet-5-5`),
`maxPerRun` (20 issues a run) and `agentMarker`. Set `agentMarker` only when the repository's agents already end
their comments with a hidden marker of their own, so those comments are still recognised as the agent's.

## 4. The questions for `rubric.md`

Copy `${CLAUDE_PLUGIN_ROOT}/templates/rubric.md` to `.github/triage/rubric.md`, replace `OWNER/NAME`, then fill
each section. Keep the template's fixed text; replace only the `<!-- -->` placeholders. Delete the section of any
group the config does not have, and add a section like Areas for any group the template lacks.

1. **What is the project for, who uses it, and what matters most right now?** Fills "What the project is for".
   Draft two or three short paragraphs from the README and roadmap. Ask for any dates that make work urgent.
2. **For each area: who or what it serves, and two issues that belong to it?** Fills the Areas table.
   Use the areas from question 3, and real issue numbers.
3. **Which areas overlap, and which wins when an issue fits both?** Fills "Tie-breakers".
   Propose the pairs you expect to collide, each with an issue that could go either way.
4. **Do the kind definitions fit this project?** Fills the Kind table.
   Show the template's three. Ask for any project-specific edge, such as where documentation or security work
   goes, and add one real issue as an example of each kind.
5. **What makes something `p1`, `p2` or `p3` here?** Fills the Priority table.
   Tie `p1` to the next thing that matters from question 1. `p0` stays people-only.
6. **Is size measured in agent time or person time, and where are the lines?** Fills the Size section.
   Defaults: within an hour, within a day, more than that.
7. **Which issue should be the worked example?** Fills "Worked example".
   Ask for one the person knows well. Reason through it group by group, end with its answer as JSON, and ask them
   to check the reasoning.

Do not describe the answer format in the rubric. The triager appends it, generated from `config.json`.

## 5. Check the files

```bash
gh-triage check-config --config-dir .github/triage
```

Fix anything it reports. It lists any label that does not exist on GitHub yet. **Ask** before creating them, then
run it again with `--create-labels`. Then run `gh-triage rules --config-dir .github/triage` and show the person
what agents will be told.

## 6. Try the rubric on real issues

Pick 5 to 10 issues the person knows well, of different kinds. Run the rubric on them as if they had no labels.
This writes nothing:

```bash
gh-triage run --dry-run --fresh --config-dir .github/triage --issue 12 --issue 15 --issue 31
```

Show the person each result beside the issue's current labels. **Ask** where they disagree, change the rubric
(usually a tie-breaker or an example), and run it again. Stop when they are content. Sizes are guesses; do not
chase them.

## 7. Share it with the team

The scheduled job reads `config.json` and `rubric.md` from the checkout it was scheduled from, but the rest of
the team's sessions get the rules from their own checkouts, so the files belong in the repository.

- **Ask** whether to enable the plugin for everyone who works in the repository:
  `claude plugin install github-triage@github-triage --scope project`. It records the plugin in the repository's
  `.claude/settings.json`, which goes in the same pull request. Anyone who starts Claude Code there without the
  plugin is shown the command to install it; once they have, their sessions get the rules.
- If `CLAUDE.md` (or `AGENTS.md`) already tells agents how to label issues or run arcs, **ask** whether to remove
  that. The plugin now gives the rules, and two sources drift apart.

Commit the files on a branch and open a pull request, if the person wants that.

## 8. Next: schedule it

The job still has to be scheduled on one machine before any issue is labelled. Tell the person to run
`/github-triage:schedule` there, in a checkout of the repository, as the user the job should run as.

## Afterwards

- To change the rubric, edit `.github/triage/rubric.md` in the scheduled checkout. The next run uses it.
- To have an issue triaged again, remove the label it should reconsider.
- An issue whose answer is refused three runs in a row is left alone. `gh-triage retry N` clears it.
