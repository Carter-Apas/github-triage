import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { paths } from '../lib/state.mjs';
import {
  CONNECTORS, checkDestination, describe, triagedEvent, questionEvent, testEvent, teamsCard,
  loadDestinations, saveDestinations, send, announce,
} from '../lib/notify.mjs';
import { triage } from '../lib/triage.mjs';
import { config, issue, answerFor, FakeGitHub, FakeModel } from './helpers.mjs';

const SECRET = 'https://hooks.example.com/run?sig=s3cret';
const hook = (over = {}) => checkDestination({ type: 'webhook', url: SECRET, ...over });
const home = async () => paths({ HOME: await mkdtemp(join(tmpdir(), 'notify-')) });

/** A fetch that answers each call with the next status, or throws the next error. */
function fakeFetch(...answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const a = answers[Math.min(calls.length, answers.length) - 1];
    if (a instanceof Error) throw a;
    return { ok: a >= 200 && a < 300, status: a };
  };
  return { fetch, calls };
}

test('an issue.triaged event names the issue, the labels added and why', () => {
  const is = { ...issue(7), title: 'Slow tests', html_url: 'https://github.com/o/r/issues/7' };
  const e = triagedEvent('o/r', is, ['bug', 'size:s'], answerFor(7, { unsure: true, suggest: 'possible duplicate of #3' }));
  assert.deepEqual(e, {
    event: 'issue.triaged',
    repository: 'o/r',
    text: 'Issue #7 triaged: Slow tests [bug, size:s] https://github.com/o/r/issues/7',
    issue: { number: 7, title: 'Slow tests', url: 'https://github.com/o/r/issues/7', author: 'u7' },
    labels: ['bug', 'size:s'],
    reason: 'Slow tests cost agent time.',
    suggest: 'possible duplicate of #3',
    unsure: true,
  });
});

test('a question.asked event carries the question and links the comment', () => {
  const e = questionEvent('o/r', { number: 7, title: 'Slow tests' }, 'Which suite?\nThe Azure one?', { html_url: 'https://github.com/o/r/issues/7#issuecomment-1' });
  assert.equal(e.event, 'question.asked');
  assert.deepEqual(e.issue, { number: 7, title: 'Slow tests', url: 'https://github.com/o/r/issues/7' });
  assert.equal(e.question, 'Which suite?\nThe Azure one?');
  assert.deepEqual(e.comment, { url: 'https://github.com/o/r/issues/7#issuecomment-1' });
  assert.equal(e.text, 'Question on #7 Slow tests: Which suite? The Azure one? https://github.com/o/r/issues/7#issuecomment-1');
  // Without the comment GitHub returned, the issue is linked.
  assert.equal(questionEvent('o/r', { number: 7, title: 'T' }, 'Q?').comment.url, 'https://github.com/o/r/issues/7');
});

test('a destination is checked: its type, its address and its events', () => {
  assert.deepEqual(hook(), { type: 'webhook', url: SECRET });
  assert.deepEqual(hook({ events: ['question.asked', 'question.asked'] }).events, ['question.asked']);
  assert.ok(checkDestination({ type: 'webhook', url: 'http://127.0.0.1:8080/x' }), 'plain http to this machine, for trying it');
  const bad = [
    [{ type: 'slack', url: SECRET }, /unknown destination type "slack"; the types are: webhook, teams/],
    [{ type: 'constructor', url: SECRET }, /unknown destination type/],
    [{ type: 'webhook', url: 'hooks.example.com' }, /needs a full address/],
    [{ type: 'teams', url: 'http://hooks.example.com/x' }, /must start with https/],
    [{ type: 'webhook', url: 'http://hooks.example.com/x' }, /must start with https/],
    [{ type: 'webhook', url: SECRET, events: [] }, /at least one event/],
    [{ type: 'webhook', url: SECRET, events: ['issue.opened'] }, /unknown event "issue.opened"; the events are: issue.triaged, question.asked/],
    [null, /must be an object/],
  ];
  for (const [raw, want] of bad) assert.throws(() => checkDestination(raw), want, JSON.stringify(raw));
  assert.equal(describe(hook()), 'webhook hooks.example.com (every event)');
  assert.equal(describe(hook({ events: ['question.asked'] })), 'webhook hooks.example.com (question.asked)');
});

test('the webhook posts the event as JSON', async () => {
  const { fetch, calls } = fakeFetch(202);
  const event = testEvent('o/r');
  assert.deepEqual(await send([hook()], event, { fetch }), { sent: 1, failed: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, SECRET);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), event);
});

test('a send that fails is tried once more, then logged without the address', async () => {
  const again = fakeFetch(503, 200);
  assert.deepEqual(await send([hook()], testEvent('o/r'), { fetch: again.fetch }), { sent: 1, failed: 0 });
  assert.equal(again.calls.length, 2);

  const refused = fakeFetch(404);
  const lines = [];
  assert.deepEqual(await send([hook()], testEvent('o/r'), { fetch: refused.fetch, log: (l) => lines.push(l) }), { sent: 0, failed: 1 });
  assert.equal(refused.calls.length, 1, 'a refusal is not tried again');
  assert.deepEqual(lines, ['test not delivered to webhook hooks.example.com: HTTP 404']);

  const down = fakeFetch(Object.assign(new TypeError(`fetch failed for ${SECRET}`), { cause: { code: 'ENOTFOUND' } }));
  lines.length = 0;
  await send([hook()], testEvent('o/r'), { fetch: down.fetch, log: (l) => lines.push(l) });
  assert.equal(down.calls.length, 2);
  assert.deepEqual(lines, ['test not delivered to webhook hooks.example.com: ENOTFOUND']);
  assert.ok(!lines.join().includes('s3cret'));
});

test('a destination gets only the events it asked for, and every test', async () => {
  const { fetch, calls } = fakeFetch(200);
  const list = [hook({ events: ['question.asked'] })];
  const triaged = triagedEvent('o/r', issue(7), ['bug'], answerFor(7));
  assert.deepEqual(await send(list, triaged, { fetch }), { sent: 0, failed: 0 });
  await send(list, questionEvent('o/r', issue(7), 'Q?'), { fetch });
  await send(list, testEvent('o/r'), { fetch });
  assert.deepEqual(calls.map((c) => JSON.parse(c.init.body).event), ['question.asked', 'test']);
});

test('destinations are kept per repository, in a file only this user can read', async () => {
  const p = await home();
  assert.deepEqual(await loadDestinations(p, 'o/r'), []);
  await saveDestinations(p, 'O/R', [hook()]);
  await saveDestinations(p, 'o/other', [hook({ events: ['issue.triaged'] })]);
  assert.deepEqual(await loadDestinations(p, 'o/r'), [hook()], 'case does not matter');
  assert.equal((await stat(p.notify)).mode & 0o777, 0o600);
  await saveDestinations(p, 'o/r', []);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(p.notify, 'utf8'))), ['o/other']);
  assert.equal((await stat(p.notify)).mode & 0o777, 0o600, 'still private after a rewrite');
});

test('announcing never fails the work: not on a failed send, not on a broken file', async () => {
  const p = await home();
  const lines = [];
  const log = (l) => lines.push(l);
  assert.deepEqual(await announce(p, 'o/r', testEvent('o/r'), { log }), { sent: 0, failed: 0, total: 0 });
  assert.deepEqual(lines, [], 'no destination is not worth a line');

  await saveDestinations(p, 'o/r', [hook()]);
  const event = questionEvent('o/r', issue(7), 'Q?');
  assert.deepEqual(await announce(p, 'o/r', event, { fetch: fakeFetch(200).fetch, log }), { sent: 1, failed: 0, total: 1 });
  assert.deepEqual(lines, ['question.asked #7 sent to 1 destination']);

  lines.length = 0;
  assert.deepEqual(await announce(p, 'o/r', event, { fetch: fakeFetch(500).fetch, log }), { sent: 0, failed: 1, total: 1 });
  assert.deepEqual(lines, ['question.asked not delivered to webhook hooks.example.com: HTTP 500']);

  lines.length = 0;
  await mkdir(dirname(p.notify), { recursive: true });
  await writeFile(p.notify, '{"o/r": [{"type": "pigeon"}]}');
  assert.deepEqual(await announce(p, 'o/r', event, { log }), { sent: 0, failed: 0, total: 0 });
  assert.match(lines[0], /^question\.asked not sent: .*unknown destination type "pigeon"/);
});

test('a teams destination gets each event as one card', async () => {
  const { fetch, calls } = fakeFetch(202);
  const d = checkDestination({ type: 'teams', url: SECRET });
  assert.equal(describe(d), 'teams hooks.example.com (every event)');
  const question = questionEvent('o/r', { number: 7, title: 'Say "hi"' }, 'Which one:\n"a" or "b"?', { html_url: 'https://github.com/o/r/issues/7#issuecomment-1' });
  assert.deepEqual(await send([d], question, { fetch }), { sent: 1, failed: 0 });
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.type, 'message');
  assert.equal(sent.attachments.length, 1);
  assert.equal(sent.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  const card = sent.attachments[0].content;
  assert.equal(card.type, 'AdaptiveCard');
  assert.deepEqual(card.body.map((b) => b.text), ['Agent question', '#7 Say "hi"', 'Which one:\n"a" or "b"?', 'o/r'], 'quotes and line breaks survive');
  assert.deepEqual(card.actions, [{ type: 'Action.OpenUrl', title: 'Answer on GitHub', url: 'https://github.com/o/r/issues/7#issuecomment-1' }]);

  const triaged = teamsCard(triagedEvent('o/r', issue(7), ['bug', 'size:s'], answerFor(7, { unsure: true, suggest: 'possible duplicate of #3' })));
  assert.deepEqual(triaged.body.map((b) => b.text ?? b.facts), [
    'Issue triaged',
    '#7 Issue 7',
    'Slow tests cost agent time.',
    'Suggestion: possible duplicate of #3',
    'The triage job was unsure. Please check the labels.',
    [{ title: 'Labels', value: 'bug, size:s' }, { title: 'Opened by', value: 'u7' }],
    'o/r',
  ]);
  assert.equal(triaged.actions[0].title, 'Open on GitHub');

  const t = teamsCard(testEvent('o/r'));
  assert.deepEqual(t.body.map((b) => b.text), ['Test from github-triage', 'github-triage can reach this destination for o/r.', 'o/r']);
  assert.equal(t.actions, undefined);
});

test('every connector checks, describes and sends', () => {
  for (const [type, c] of Object.entries(CONNECTORS)) {
    for (const f of ['check', 'describe', 'send']) assert.equal(typeof c[f], 'function', `${type}.${f}`);
  }
});

test('the triager reports each issue it labels, once written, and never on a dry run', async () => {
  const run = async (over) => {
    const gh = new FakeGitHub([issue(7), issue(8, 'MEMBER', 'bug', 'area:backend', 'priority:p2', 'size:s'), issue(9)]);
    const model = new FakeModel();
    model.answers[7] = answerFor(7);
    const seen = [];
    await triage({ gh, model, config: config(), rubric: 'rubric', ...over, onLabelled: async (d) => seen.push({ ...d, written: Boolean(gh.comments_[d.issue.number]) }) });
    return seen;
  };
  const seen = await run({});
  assert.equal(seen.length, 1, 'not the triaged issue, nor the refused one');
  assert.equal(seen[0].issue.number, 7);
  assert.deepEqual(seen[0].added, ['area:backend', 'priority:p2', 'size:m', 'tech-debt']);
  assert.equal(seen[0].answer.reason, 'Slow tests cost agent time.');
  assert.ok(seen[0].written, 'the labels and comment are written first');
  assert.deepEqual(await run({ dryRun: true }), []);
});
