# Configuring a repository

A repository that uses github-triage has two files under `.github/triage/`:

| File | Who reads it | What it holds |
| --- | --- | --- |
| `config.json` | The triager, and every agent session | Which label groups an issue needs, and the labels allowed in each. |
| `rubric.md` | The triage model only | How to choose between those labels, for this project. |

The quickest way to write them is `/github-triage:configure` in Claude Code, in the repository. It asks you for each
part below, one topic at a time, and drafts the files from your answers. Claude never starts it by itself. To write
them by hand instead, copy [`templates/config.json`](../templates/config.json) and
[`templates/rubric.md`](../templates/rubric.md) into `.github/triage/` and work through this page in order.

## 1. Before you start

Collect, in one place:

- What the project is for, who uses it, and what matters most right now, with any dates.
- The labels already in use: `gh label list --limit 200`. Reuse them where they fit. A team that already has
  `type:bug` should not get a second `bug`.
- A dozen open issues you know well, of different kinds. You will use them as examples and to test the rubric.

## 2. `config.json`

```json
{
  "$schema": "https://raw.githubusercontent.com/Carter-Apas/github-triage/main/schema/config.schema.json",
  "groups": [
    { "name": "kind", "description": "Exactly one, by who notices.", "labels": ["bug", "feature", "tech-debt"] },
    { "name": "area", "multiple": true, "description": "Every area the issue clearly serves.", "labels": ["area:api", "area:web"] },
    { "name": "priority", "description": "A first guess.", "labels": ["priority:p1", "priority:p2", "priority:p3"], "reserved": ["priority:p0"] },
    { "name": "size", "description": "Agent working time for the open items.", "labels": ["size:s", "size:m", "size:l"] }
  ],
  "unsureLabel": "triage:unsure",
  "inbox": { "label": "arc:current", "next": "arc:next", "pickUp": ["bug", "tech-debt"] }
}
```

Only `groups` is required; every other field has a default. The `$schema` line gives your editor hints and checks
as you type.

### The fields

| Field | Required | Default | What to put |
| --- | --- | --- | --- |
| `groups` | yes | | The label groups every issue needs. The triager adds one label from each group an issue lacks (several, for a group with `multiple`). Any of the four above can be dropped. |
| `groups[].name` | yes | | Lowercase letters, digits and `_`. Not `issue`, `unsure`, `reason` or `suggest`. |
| `groups[].labels` | yes | | The labels the model may choose, in full. A label belongs to one group only. |
| `groups[].multiple` | no | `false` | `true` when an issue can take several, as areas usually can. |
| `groups[].reserved` | no | none | Labels only people set, such as `priority:p0`. They fill the group, so the triager leaves it alone, but the model may never choose them. |
| `groups[].description` | no | none | One line. Agents see it as the "Meaning" column of their label table, so write it for someone filing an issue. |
| `unsureLabel` | no | none | Added when the model is unsure, so a person checks. `""` for none. |
| `skipLabels` | no | none | Issues with any of these are never triaged, such as questions that agents open for people. |
| `agentMarker` | no | `<!-- github-triage-agent -->` | A hidden HTML comment that ends every comment the plugin posts, so the inbox can tell the agent's comments from people's. Set it only to keep recognising comments posted with an older marker, and do not change it once set. |
| `model` | no | `claude-sonnet-5-5` | The model the triager runs. |
| `maxPerRun` | no | `20` | The most issues one run triages, from 1 to 100. |
| `inbox` | no | off | Turns on the arc inbox and the arc rules. Leave it out to keep them off. |
| `inbox.label` | no | `arc:current` | The label on the running arc's issues. |
| `inbox.next` | no | `arc:next` | The label on issues planned for the next arc. They move to `inbox.label` when an arc starts, and unfinished issues come back to it. |
| `inbox.pickUp` | no | none | When an arc finishes early and nothing is planned, it takes open issues with these labels, in this order. Each must be a label in a group. |

### Choosing the areas

Areas are the group that takes the most thought. Derive four to eight from what the project is for, not from its
folders. Each should have at least two open issues that clearly belong to it; an area with none is probably not
one. Prefer names a newcomer would understand.

## 3. `rubric.md`

The rubric is the triage model's whole system prompt. The model has no tools and sees nothing else: the rubric,
the issue with its members' comments, and the titles of the other open issues. Write it for a careful newcomer
to the project.

Keep the template's fixed text. Replace each `<!-- -->` placeholder, and `OWNER/NAME` at the top. Delete the
section of any group your config does not have, and add a section like Areas for any group the template lacks.
Do not describe the answer format: the triager appends it, generated from `config.json`.

| Section | What to write |
| --- | --- |
| What the project is for | Two or three short paragraphs: what it is, who uses it, and what matters most right now, in order. Name any dates that make work urgent. Priority is judged against this. |
| Areas | One row per area label: who or what it serves, and two real issues (`#12`, `#15`) as examples. |
| Tie-breakers | For each pair of areas that overlap, which one wins and when. Most disagreements in testing end up fixed here. |
| Kind | The template's three definitions usually fit. Add where this project's edge cases go, such as documentation or security work, and one real issue as an example of each kind. |
| Priority | What makes something `p1`, `p2` or `p3` here. Tie `p1` to the next thing that matters. The model never gives `p0`. |
| Size | Whether size is agent time or person time, and the line between `s`, `m` and `l`. |
| Worked example | One real issue, reasoned through group by group, ending with its answer as JSON. Pick one you know well. |

## 4. Check and try it

```bash
gh-triage check-config --config-dir .github/triage                  # errors, and labels missing on GitHub
gh-triage check-config --config-dir .github/triage --create-labels  # creates the missing ones
gh-triage rules --config-dir .github/triage                         # what agents will be told
gh-triage run --dry-run --fresh --config-dir .github/triage --issue 12 --issue 15
```

The last command triages the issues you name as if they had no labels, and writes nothing. Run it on 5 to 10
issues you know, compare each answer with what you would choose, and change the rubric where you disagree: usually
a tie-breaker or an example. Sizes are guesses; do not chase them.

`gh-triage` is on Claude's `PATH` in a session. From a terminal, run `bin/gh-triage` in the plugin's install
folder (see the [README](../README.md#commands)).

## 5. Schedule

On one machine and as the user the job should run as, run `/github-triage:schedule` in Claude Code, in a checkout
of the repository. The scheduled job reads both files from that checkout on every run, so later edits apply on the
next run without a merge. Commit them too, so the rest of the team's sessions get the same rules. The
[schedule skill](../skills/schedule/SKILL.md) lists what it checks, including why that user needs the plugin
installed at user scope.
