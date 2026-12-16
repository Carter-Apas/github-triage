// Notifications: the plugin announces what it did (an issue triaged, a question
// asked) to the destinations this machine holds for the repository, and knows
// nothing of who listens. Each destination has a type, and each type is one
// connector below, which sends the event in the shape its service expects.
// "webhook" posts the event itself as JSON, for a receiver that formats it;
// "teams" posts it as a card to a Teams workflow. A new channel is a new
// connector; nothing else changes.
//
// The code sends, never the agent's judgment: the triager announces every
// issue it labels, and "gh-triage ask" announces every question it posts.
//
// An address is a secret (whoever holds it can post), so destinations live in
// a file on the machine, never in the repository's config. A send that fails
// is logged and never fails the work it reports.

import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import * as state from './state.mjs';

/** The events a destination can ask for. "test" goes to every destination. */
export const EVENTS = ['issue.triaged', 'question.asked'];

const TIMEOUT_MS = 10_000;

// Node gives each of a host's addresses 250 ms to connect before it tries the
// next. A distant host takes longer than that (a Power Automate address in
// Europe, reached from New Zealand, takes 275 ms), so every address is given up
// on and the send fails with ETIMEDOUT while curl gets through. Two attempts of
// this length still fit in TIMEOUT_MS.
const CONNECT_ATTEMPT_MS = 4_000;

/** One line of a longer text, cut to 200 characters. */
function oneLine(text) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > 200 ? `${chars.slice(0, 200).join('')}…` : chars.join('');
}

const issueOf = (repo, is) => ({
  number: is.number,
  title: is.title ?? '',
  url: is.html_url ?? `https://github.com/${repo}/issues/${is.number}`,
});

/** The triage job labelled an issue. added: the labels it added. */
export function triagedEvent(repo, is, added, answer) {
  const issue = { ...issueOf(repo, is), author: is.user?.login ?? '' };
  return {
    event: 'issue.triaged',
    repository: repo,
    text: `Issue #${issue.number} triaged: ${issue.title} [${added.join(', ')}] ${issue.url}`,
    issue,
    labels: added,
    reason: answer.reason ?? '',
    suggest: answer.suggest ?? '',
    unsure: Boolean(answer.unsure),
  };
}

/** An agent asked the team a question on an issue. comment: the posted comment, when GitHub returned it. */
export function questionEvent(repo, is, question, comment = {}) {
  const issue = issueOf(repo, is);
  const url = comment.html_url ?? issue.url;
  return {
    event: 'question.asked',
    repository: repo,
    text: `Question on #${issue.number} ${issue.title}: ${oneLine(question)} ${url}`,
    issue,
    question,
    comment: { url },
  };
}

/** What "gh-triage notify test" sends, to prove a destination receives. */
export function testEvent(repo) {
  return { event: 'test', repository: repo, text: `github-triage can reach this destination for ${repo}.` };
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** An address a person typed, checked: https, or plain http to this machine for trying it. */
function checkAddress(d) {
  let u;
  try {
    u = new URL(d.url);
  } catch {
    throw new Error('a destination needs a full address, such as https://example.com/hook');
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.includes(u.hostname))) {
    throw new Error('a destination address must start with https://');
  }
  return { url: u.href };
}

/**
 * Posts a JSON body to an address. A network failure, a 429 or a 5xx answer is
 * tried once more. It rejects when the body was not accepted, with a message
 * that does not contain the address.
 */
async function postJson(url, body, fetch) {
  setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_MS);
  const post = async () => {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'github-triage' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      // fetch's own message may carry the address; its cause's code does not.
      const why = e.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} seconds` : (e.cause?.code ?? 'the request failed');
      return { ok: false, again: true, why };
    }
    await res.body?.cancel().catch(() => {});
    return { ok: res.ok, again: res.status >= 500 || res.status === 429, why: `HTTP ${res.status}` };
  };
  let r = await post();
  if (!r.ok && r.again) r = await post();
  if (!r.ok) throw new Error(r.why);
}

const HEADINGS = { 'issue.triaged': 'Issue triaged', 'question.asked': 'Agent question', test: 'Test from github-triage' };

/**
 * An event as an Adaptive Card: what happened, the issue, the question or the
 * triage reason, the labels, and a button that opens it on GitHub.
 */
export function teamsCard(event) {
  const text = (t, more = {}) => ({ type: 'TextBlock', text: t, wrap: true, ...more });
  const body = [text(HEADINGS[event.event] ?? event.event, { weight: 'Bolder', color: 'Accent' })];
  if (event.issue) body.push(text(`#${event.issue.number} ${event.issue.title}`, { weight: 'Bolder', size: 'Large' }));
  if (event.event === 'question.asked') body.push(text(event.question));
  else if (event.event === 'issue.triaged') {
    body.push(text(event.reason));
    if (event.suggest) body.push(text(`Suggestion: ${event.suggest}`));
    if (event.unsure) body.push(text('The triage job was unsure. Please check the labels.', { color: 'Attention' }));
    body.push({
      type: 'FactSet',
      facts: [
        { title: 'Labels', value: event.labels.join(', ') },
        ...(event.issue.author ? [{ title: 'Opened by', value: event.issue.author }] : []),
      ],
    });
  } else body.push(text(event.text));
  body.push(text(event.repository, { isSubtle: true, size: 'Small' }));
  const url = event.comment?.url ?? event.issue?.url;
  return {
    type: 'AdaptiveCard',
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    version: '1.4',
    body,
    ...(url ? { actions: [{ type: 'Action.OpenUrl', title: event.event === 'question.asked' ? 'Answer on GitHub' : 'Open on GitHub', url }] } : {}),
  };
}

/**
 * A connector checks a destination of its type, names it without giving its
 * secret away, and sends one event to it in the shape its service expects.
 * send rejects when the event was not delivered, with a message that does not
 * contain the address.
 */
export const CONNECTORS = {
  // The event itself, as JSON, for a receiver that does its own formatting.
  webhook: {
    check: checkAddress,
    describe: (d) => `webhook ${new URL(d.url).host}`,
    send: (d, event, { fetch }) => postJson(d.url, event, fetch),
  },
  // A Teams workflow started by "When a Teams webhook request is received":
  // a message that holds one Adaptive Card, the shape Microsoft's own webhook
  // templates post as they are.
  teams: {
    check: checkAddress,
    describe: (d) => `teams ${new URL(d.url).host}`,
    send: (d, event, { fetch }) =>
      postJson(d.url, {
        type: 'message',
        attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: teamsCard(event) }],
      }, fetch),
  },
};

/** A checked destination, from what a person typed or the file holds. */
export function checkDestination(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('a destination must be an object');
  const connector = Object.hasOwn(CONNECTORS, raw.type) ? CONNECTORS[raw.type] : null;
  if (!connector) throw new Error(`unknown destination type ${JSON.stringify(raw.type)}; the types are: ${Object.keys(CONNECTORS).join(', ')}`);
  const d = { type: raw.type, ...connector.check(raw) };
  if (raw.events !== undefined) {
    if (!Array.isArray(raw.events) || !raw.events.length) throw new Error('"events" must list at least one event, or be left out for every event');
    for (const e of raw.events) {
      if (!EVENTS.includes(e)) throw new Error(`unknown event ${JSON.stringify(e)}; the events are: ${EVENTS.join(', ')}`);
    }
    d.events = [...new Set(raw.events)];
  }
  return d;
}

/** A destination as shown to a person: its type and host, never its address. */
export function describe(d) {
  return `${CONNECTORS[d.type].describe(d)} (${d.events ? d.events.join(', ') : 'every event'})`;
}

/** This machine's destinations for a repository. */
export async function loadDestinations(p, repo) {
  const all = await state.loadNotify(p);
  const list = all[repo.toLowerCase()] ?? [];
  if (!Array.isArray(list)) throw new Error(`${p.notify}: "${repo.toLowerCase()}" must be a list of destinations`);
  return list.map((d) => {
    try {
      return checkDestination(d);
    } catch (e) {
      throw new Error(`${p.notify}: ${e.message}`);
    }
  });
}

export async function saveDestinations(p, repo, list) {
  const all = await state.loadNotify(p);
  if (list.length) all[repo.toLowerCase()] = list;
  else delete all[repo.toLowerCase()];
  await state.saveNotify(p, all);
}

/**
 * Sends an event to each destination that takes it.
 * @returns {Promise<{sent: number, failed: number}>}
 */
export async function send(destinations, event, { fetch = globalThis.fetch, log = () => {} } = {}) {
  let sent = 0;
  let failed = 0;
  for (const d of destinations) {
    if (event.event !== 'test' && d.events && !d.events.includes(event.event)) continue;
    const connector = CONNECTORS[d.type];
    try {
      await connector.send(d, event, { fetch });
      sent++;
    } catch (e) {
      failed++;
      log(`${event.event} not delivered to ${connector.describe(d)}: ${e.message}`);
    }
  }
  return { sent, failed };
}

/**
 * Announces an event to the repository's destinations on this machine. It
 * never rejects: a broken destinations file or a failed send is logged, and
 * the work the event reports stands.
 * @returns {Promise<{sent: number, failed: number, total: number}>} total: the destinations set, whatever events they take
 */
export async function announce(p, repo, event, { fetch, log = () => {} } = {}) {
  try {
    const destinations = await loadDestinations(p, repo);
    const r = await send(destinations, event, { fetch, log });
    if (r.sent) log(`${event.event}${event.issue ? ` #${event.issue.number}` : ''} sent to ${r.sent} ${r.sent === 1 ? 'destination' : 'destinations'}`);
    return { ...r, total: destinations.length };
  } catch (e) {
    log(`${event.event} not sent: ${e.message}`);
    return { sent: 0, failed: 0, total: 0 };
  }
}
