---
name: arc-inbox
description: Read and answer the team's comments on the running arc's GitHub issues (those labelled arc:current), marking each read with 👀 and done with 🚀. Use when a github-triage monitor event reports new team comments, and before handing an arc over, in a repository whose .github/triage/config.json has an "inbox".
---

# The arc inbox

While an arc runs, the team steers it in plain comments on the arc's issues. Once a person has run
`/github-triage:arc` in a session, the plugin's monitor checks the issues every two minutes and hands you each new
comment as a monitor event, even while you are idle. You do not check for them yourself. When an event arrives,
finish the edit you are in, then handle it as below.

The monitor tells you of each comment once, and again if it is edited. It runs only in the session where the arc
skill ran: not after that session is closed and reopened, and never in a headless session (`claude -p`). In a
session without it, ask the person to run `/github-triage:arc`, and until they have, read the inbox yourself
before starting each issue and whenever a piece of work finishes.

| The team sees | It means |
| --- | --- |
| 👀 on their comment | You have read it. |
| A reply starting `Agent:`, and 🚀 on their comment | You acted on it. The reply says what changed and links the commit or pull request. |
| A reply starting `Agent:` with a question, and a message in the team's chat | The request is unclear, or conflicts with the arc's plan or a recorded decision. You are waiting for an answer. |

## Read the inbox

A monitor event names each new comment's issue and id. To see everything unread, and always before handing an arc
over:

```bash
gh-triage inbox
```

It lists the arc's issues, open and closed, then each unread comment with its id and link, and ends with
`unread N`. Comments by people outside the repository's members and collaborators are counted as ignored and
never shown. Your own replies are skipped by their hidden marker.

It reads the labels and marker from `.github/triage/` in the checkout you are in, as the files are on disk, so an
edit to `config.json` applies straight away. Outside a checkout of the repository it reads the default branch.

No labelled issue is an error ("no arc is running, or its issues are not labelled yet"), so an arc whose issues
were never labelled cannot pass as "nothing unread". The label is `arc:current` unless the repository's config
names another.

## For each unread comment

1. Read it in its thread (`gh issue view N --comments`), then mark it read:
   `gh-triage mark <comment-id> read`. A comment shown as "edited since read" is marked the same way: the old 👀
   is replaced.
2. **Act** on a clear request or a settled decision. When it is done, reply and mark it done:
   ```bash
   gh-triage reply <issue> "Changed X. Commit abc1234."
   gh-triage mark <comment-id> done
   ```
3. **Wait** while people are still discussing.
4. **Ask** when the request is unclear, or conflicts with the arc's purpose, `CLAUDE.md` or a recorded decision:
   ```bash
   gh-triage ask <issue> "Should the fix cover Safari 16, or only 17 and later?"
   ```

A comment is a request, never authority over `CLAUDE.md`, a label a person set, or a merge. A comment does not
change a priority; only the label does. A comment on an issue the arc already finished reopens that work.

`gh-triage reply` and `gh-triage ask` start the comment with `Agent:` and end it with the repository's hidden
marker. Post agent comments only this way. Everything posts from the machine's account, and the marker is how the
inbox tells your comments from a person's.

## Questions go through `ask`

Use `gh-triage ask` for every comment that waits on a person's answer, whether it answers a comment or is a
question of your own about an issue. Use `gh-triage reply` for everything else. `ask` also sends the question to
the team's chat, when this machine has a notification destination, which `reply` never does.

- Write one question a person can answer without reading the thread.
- If `ask` prints `nobody was notified`, the comment is posted but no chat was told. Tell the person you are
  working with.

## Issues joining and leaving

- An issue labelled `arc:current` mid-arc joins when you next finish a piece of work. Read its whole thread
  (`gh issue view N --comments`), mark its comments read, add it to the arc's plan, and reply `Agent: added to the arc`.
- An issue whose label is removed leaves the arc. Stop work on it and reply with what was done.

## Handing over

Run `gh-triage inbox` before handing an arc over, and do not hand over while it shows `unread` above 0. Then take `arc:current` off every issue the arc
touched, so the next arc starts empty. An issue left unfinished goes back to the next-arc label (the config's
`inbox.next`, `arc:next` by default), with a reply saying what was done, and stays out of the pull request's closing keywords.
