---
name: schedule
description: Schedule the github-triage job for a repository on this machine, so its new issues are labelled every few minutes with nobody acting. For a repository whose .github/triage/config.json and rubric.md already exist, or that you paste in. Writing them from scratch is /github-triage:configure. Run it with /github-triage:schedule.
disable-model-invocation: true
---

# Schedule triage for a repository

The result is a job on this machine, run as the current user, that labels the repository's new issues every few
minutes by the config and rubric in this checkout of it, as they are on disk at each run. It does not write the config or rubric; for that,
the person runs `/github-triage:configure`.

The command-line tool is `gh-triage`. It is on your `PATH` while this plugin is enabled.

Work through the steps in order. At each point marked **Ask**, ask the person and wait. Stop at the first step
that fails, say what to do about it, and resume from that step once it is done.

## 1. Check the machine

- `gh auth status`: signed in, with the `repo` scope.
- `claude --version`, and that Claude is signed in. The job runs `claude -p` on this account's subscription, or
  on the API when `ANTHROPIC_API_KEY` is set where the job runs.
- `node --version`: 20.11 or later.
- On Linux, that cron is running: `pgrep -x cron || pgrep -x crond`. Many containers do not run it. Without it the
  job is installed but never runs.

## 2. Check the plugin is installed for this user

```bash
cd ~ && claude plugin list --json
```

The job runs from cron, outside any repository, so it only finds a github-triage plugin installed at user scope
and enabled. A project-scope install, as a repository's `.claude/settings.json` gives, does not count, and nor does
a session-only `--plugin-dir`. If there is none, **ask** before installing it:

```bash
claude plugin install github-triage@github-triage
```

## 3. Find the repository and its files

The job reads the files from the checkout it is scheduled from, so work in one. Find the repository with
`gh repo view --json nameWithOwner`. If the current folder is not a checkout of it, **ask** where the checkout is,
and run every command below from there. Then check the files:

```bash
gh-triage check-config --config-dir .github/triage
```

- **Both are there and valid:** go on to step 4.
- **The person pasted a config, or a config and a rubric:** write them to `.github/triage/config.json` and
  `.github/triage/rubric.md` in the checkout, and check them as above. Show the person any error, in their
  words, and fix it with them.
  - Every run needs a rubric. Without one, **ask** for it, or tell the person that `/github-triage:configure`
    picks up the config they have and asks only for the rubric.
- **Neither exists and nothing was pasted:** tell the person to run `/github-triage:configure` first, and stop.

## 4. Create any missing labels

`check-config` lists the labels the config names that do not exist on GitHub yet. Create them before the first run,
so every label the job applies already exists as the team chose it. **Ask** before creating them:

```bash
gh-triage check-config --config-dir .github/triage --create-labels
```

## 5. Make sure only one machine runs it

Two machines scheduling the same repository both triage it. Run `gh-triage status` to see what this machine
already runs. You cannot see other machines: **ask** whether anyone already schedules this repository elsewhere.
If so, stop.

## 6. Schedule it

**Ask** how often to run, in minutes. Default 30. On Linux it must be 5, 6, 10, 12, 15, 20, 30 or 60; on macOS any
whole number from 5 to 1440. One job serves every repository scheduled on this machine, so the interval applies
to all of them.

```bash
gh-triage schedule --every 30
```

Run it in the checkout: it records that folder, and refuses if its config or rubric is missing or invalid, or the
plugin is not installed for this user.
On macOS it installs a LaunchAgent, which runs inside the login session where the keychain is open; on Linux, a
crontab line tagged `# github-triage`.

## 7. Confirm the first run

Run `gh-triage status`. The first run starts within the interval (on macOS straight away). Once it has, read the
run log, `~/.local/state/github-triage/runs.log`, and tell the person what it labelled or why it failed.

- On Linux, if `gh` fails in the log but works in your shell, it keeps its token in a keyring cron cannot open.
  Sign in with `gh auth login --insecure-storage`, or set `GH_TOKEN` in the crontab.
- Nothing runs while the machine is off or asleep. The next run catches up.

## Afterwards

- To change the interval, run `gh-triage schedule` again with a new `--every`.
- To change the labels or rubric, edit them in the scheduled checkout. The next run uses them, whatever branch is
  checked out; nothing here needs redoing. Create any new labels with `gh-triage check-config --config-dir
  .github/triage --create-labels`.
- If the checkout moves, run `gh-triage schedule` again from its new place.
- An issue whose answer is refused three runs in a row is left alone. `gh-triage retry N` clears it.
- `gh-triage unschedule --repo OWNER/NAME` stops it for one repository; `--all` removes the job.
