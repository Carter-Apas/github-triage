# Notifications

The plugin can tell a chat when something needs a person. It sends two events:

| Event | Sent when | Sent by |
| --- | --- | --- |
| `issue.triaged` | The triage job labels an issue. | The scheduled job, or `gh-triage run`. Never a dry run. |
| `question.asked` | An agent asks the team a question on an issue. | `gh-triage ask N TEXT`. |

The plugin's code sends them, every time. No agent decides whether to notify.

```mermaid
flowchart LR
  T[Triage job] -- issue.triaged --> D[Destinations on this machine]
  A[gh-triage ask] -- question.asked --> D
  D -- card --> M[Teams workflow]
  D -- plain JSON --> W[Any webhook]
```

A destination has a type, which decides the shape of what is sent:

| Type | Sends | Use it for |
| --- | --- | --- |
| `teams` | Each event as a card. | A Teams chat or channel. See [Teams](#teams). |
| `webhook` (the default) | The event itself, as JSON. | Anything that formats its own message. See [What a webhook receives](#what-a-webhook-receives). |

## Set it up

You need an address that accepts a JSON `POST`. [Teams](#teams) shows how to get one for a chat.

```bash
gh-triage notify add 'https://example.com/hook?sig=...' --type teams
gh-triage notify test
```

Run these in the repository's checkout, or add `--repo OWNER/NAME`. `notify test` sends a `test` event and reports
whether the address accepted it.

| Command | Does |
| --- | --- |
| `gh-triage notify add ADDRESS` | Sends this repository's events to the address. Add `--type teams` for a Teams workflow. Add `--event question.asked` or `--event issue.triaged` to send only that one. |
| `gh-triage notify list` | Lists the destinations, numbered. It shows each host, never the full address. |
| `gh-triage notify remove NUMBER` | Removes one. `--all` removes every one. |
| `gh-triage notify test` | Sends a `test` event to every destination. |

### Each machine has its own list

An address is a password: anyone who has it can post. So it is kept on the machine, in
`~/.config/github-triage/notify.json`, readable only by you. It is never in the repository.

Add the address on every machine that should send:

- The machine that runs the scheduled job sends `issue.triaged`.
- Each machine where an agent works on an arc sends `question.asked`.

A machine with no destination sends nothing. `gh-triage ask` says so when that happens, and
`gh-triage check-config` shows what the machine has.

## Teams

This works on a standard Power Automate licence.

1. Create an automated cloud flow with the trigger **When a Teams webhook request is received**.
2. Set **Who can trigger the flow** to **Anyone**.
3. Add **Post card in a chat or channel**, and choose the chat or channel.
4. Set **Adaptive Card** to the expression `triggerBody()?['attachments']?[0]?['content']`.
5. Save, copy the address from the trigger, and add it:

```bash
gh-triage notify add '<address>' --type teams
gh-triage notify test
```

Microsoft's template "Send webhook alerts to a chat" builds the same flow and also works.

Each card shows what happened, the issue's number and title, the question or the triage reason, and a button that
opens it on GitHub. A triage card also lists the labels added and who opened the issue.

The body is a Teams message that holds one card:

```json
{
  "type": "message",
  "attachments": [
    { "contentType": "application/vnd.microsoft.card.adaptive", "contentUrl": null, "content": { "type": "AdaptiveCard", "version": "1.4", "body": [], "actions": [] } }
  ]
}
```

## What a webhook receives

One `POST` per event, with `Content-Type: application/json`. Every event has `event`, `repository` and `text`.
`text` is a one-line summary, ready to post as it is.

### `issue.triaged`

```json
{
  "event": "issue.triaged",
  "repository": "acme/shop",
  "text": "Issue #12 triaged: Checkout fails on Safari [bug, priority:p1, size:s] https://github.com/acme/shop/issues/12",
  "issue": { "number": 12, "title": "Checkout fails on Safari", "url": "https://github.com/acme/shop/issues/12", "author": "sam" },
  "labels": ["bug", "priority:p1", "size:s"],
  "reason": "A buyer meets it on the obvious path.",
  "suggest": "",
  "unsure": false
}
```

`labels` holds the labels this run added. `reason`, `suggest` and `unsure` are what the triage comment says.

### `question.asked`

```json
{
  "event": "question.asked",
  "repository": "acme/shop",
  "text": "Question on #12 Checkout fails on Safari: Should the fix cover Safari 16? https://github.com/acme/shop/issues/12#issuecomment-1",
  "issue": { "number": 12, "title": "Checkout fails on Safari", "url": "https://github.com/acme/shop/issues/12" },
  "question": "Should the fix cover Safari 16?",
  "comment": { "url": "https://github.com/acme/shop/issues/12#issuecomment-1" }
}
```

### `test`

```json
{ "event": "test", "repository": "acme/shop", "text": "github-triage can reach this destination for acme/shop." }
```

## What to expect

- **New issues are announced after triage.** The plugin learns of an issue at the next scheduled run, up to 30
  minutes after it is opened.
- **Issues the job skips are not announced.** That covers issues by people outside the team and issues with a
  skip label.
- **A failed send never blocks the work.** An answer of 200 to 299 counts as delivered. A network failure, a 429
  or a 5xx answer is tried once more. After that the failure is written to the run log, or printed by `ask`, and
  the labels or the comment stand. Nothing sends it again later.
- **The address is never printed** in output or logs. Only its host is.

## Adding another kind of destination

A destination has a `type`, and each type is one connector in [`lib/notify.mjs`](../lib/notify.mjs). A connector is three functions:

| Function | Does |
| --- | --- |
| `check(destination)` | Checks what a person typed, and returns the fields to keep. |
| `describe(destination)` | Names the destination without giving its secret away. |
| `send(destination, event, { fetch })` | Delivers one event in the shape the service expects, and rejects when it was not delivered. |

Add an entry to `CONNECTORS`, and `gh-triage notify add ADDRESS --type <name>` accepts it. Nothing else changes.
