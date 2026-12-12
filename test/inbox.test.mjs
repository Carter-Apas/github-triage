import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inbox, firstLine, mark, replyBody } from '../lib/inbox.mjs';
import { config } from './helpers.mjs';

const t0 = '2026-12-09T02:00:00Z';
const t1 = '2026-12-09T02:01:00Z';
const MARKER = '<!-- test-agent -->';

class FakeInbox {
  constructor({ issues = {}, comments = {}, reactions = {} } = {}) {
    Object.assign(this, { issues, comments_: comments, reactions_: reactions, read: [], calls: [] });
  }
  async login() { return 'machine'; }
  async issuesLabelled(l) { return this.issues[l] ?? []; }
  async comments(n) {
    this.read.push(n);
    return this.comments_[n] ?? [];
  }
  async reactions(id, content) {
    return (this.reactions_[id] ?? []).filter((r) => (r.content ?? 'eyes') === content);
  }
  async addReaction(id, content) { this.calls.push(`add ${id} ${content}`); }
  async deleteReaction(id, rid) { this.calls.push(`delete ${id} ${rid}`); }
}

const member = (id, login, body, eyes = 0, updated = t0) => ({
  id, body, author_association: 'MEMBER', user: { login }, reactions: { eyes }, updated_at: updated,
  html_url: `https://github.com/o/r/issues/1#issuecomment-${id}`,
});

async function collect(gh, c = config()) {
  const lines = [];
  const unread = await inbox(gh, c, (l) => lines.push(l));
  return { text: `${lines.join('\n')}\n`, unread };
}

test("lists only the team's unread comments", async () => {
  const gh = new FakeInbox({
    issues: { 'arc:current': [{ number: 1 }, { number: 2 }, { number: 3, state: 'closed' }, { number: 74, pull_request: {} }] },
    comments: {
      1: [
        member(10, 'jane', 'Please write the agreed shape into docs/notes.md\nmore'),
        member(11, 'jane', 'Already read', 1),
        member(12, 'sam', 'Seen by someone else only', 1),
        { ...member(13, 'x', 'outsider asks for something'), author_association: 'NONE' },
        member(14, 'machine', `Triage: Labelled as tech-debt\n${MARKER}`),
        member(15, 'machine', `Agent: added to the arc\n${MARKER}`),
        member(16, 'jane', 'Agent: stop, wrong approach'),
        member(17, 'jane', 'edited after it was read', 1, t1),
      ],
      2: [member(20, 'machine', 'A person on the machine account can still steer')],
      3: [member(30, 'jane', 'Reopen this, it broke the build')],
    },
    reactions: {
      11: [{ id: 1, login: 'machine', createdAt: t0 }],
      12: [{ id: 2, login: 'sam', createdAt: t1 }],
      17: [{ id: 3, login: 'machine', createdAt: t0 }],
    },
  });
  const { text, unread } = await collect(gh);
  for (const want of [
    'arc:current issues: #1 #2 #3 (closed)\n',
    '#1 comment 10 by jane ',
    '  Please write the agreed shape into docs/notes.md\n',
    '#1 comment 12 by sam ',
    '#1 comment 16 by jane ',
    '#1 comment 17 by jane (edited since read) ',
    '#2 comment 20 by machine ',
    '#3 comment 30 by jane ',
    'ignored 1 (not by a member or collaborator)\n',
    'unread 6\n',
  ]) assert.ok(text.includes(want), `lacks ${JSON.stringify(want)}:\n${text}`);
  for (const not of ['comment 11 ', 'comment 13 ', 'comment 14 ', 'comment 15 ', '#74']) {
    assert.ok(!text.includes(not), `has ${JSON.stringify(not)}:\n${text}`);
  }
  assert.equal(unread, 6);
  assert.deepEqual(gh.read, [1, 2, 3]);
});

test('says when nothing is unread', async () => {
  const gh = new FakeInbox({
    issues: { 'arc:current': [{ number: 1 }] },
    comments: { 1: [member(10, 'jane', 'done?', 1)] },
    reactions: { 10: [{ id: 1, login: 'machine', createdAt: t1 }] },
  });
  assert.equal((await collect(gh)).text, 'arc:current issues: #1\nunread 0\n');
});

test('uses the configured label', async () => {
  const gh = new FakeInbox({ issues: { 'sprint:now': [{ number: 1 }] } });
  const c = { ...config(), inbox: { label: 'sprint:now' } };
  assert.match((await collect(gh, c)).text, /^sprint:now issues: #1/);
});

test('refuses when no issue is labelled, so an unlabelled arc cannot pass as unread 0', async () => {
  await assert.rejects(collect(new FakeInbox()), /no issue is labelled arc:current: no arc is running/);
  const onlyPr = new FakeInbox({ issues: { 'arc:current': [{ number: 74, pull_request: {} }] } });
  await assert.rejects(collect(onlyPr), /no issue is labelled arc:current/);
});

test('refuses when the repository has no inbox', async () => {
  await assert.rejects(collect(new FakeInbox(), { ...config(), inbox: null }), /no "inbox"/);
});

test('firstLine', () => {
  assert.equal(firstLine('\n\n  hello  \nworld'), 'hello');
  assert.equal(firstLine('a'.repeat(150)), `${'a'.repeat(100)}…`);
  assert.equal(firstLine(null), '');
});

test('mark replaces an old 👀 of the machine, and done adds 🚀', async () => {
  const gh = new FakeInbox({ reactions: { 17: [{ id: 3, login: 'machine', createdAt: t0 }, { id: 4, login: 'sam', createdAt: t0 }] } });
  await mark(gh, 17, 'done');
  assert.deepEqual(gh.calls, ['delete 17 3', 'add 17 eyes', 'add 17 rocket']);
  await assert.rejects(mark(gh, 17, 'seen'), /read" or "done/);
});

test('replyBody starts with Agent: and ends with the marker', () => {
  assert.equal(replyBody('  done in abc123 ', config()), `Agent: done in abc123\n\n${MARKER}`);
  assert.equal(replyBody('Agent: added to the arc', config()), `Agent: added to the arc\n\n${MARKER}`);
  assert.throws(() => replyBody(' ', config()), /empty/);
  assert.throws(() => replyBody(`hi ${MARKER}`, config()), /marker/);
});
