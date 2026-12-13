import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { renderRules, sessionContext, findRepoRoot } from '../lib/rules.mjs';
import { validateConfig } from '../lib/config.mjs';
import { rawConfig } from './helpers.mjs';

const exec = promisify(execFile);
const BIN = new URL('../bin/gh-triage', import.meta.url).pathname;

async function repoWith(configText) {
  const root = await mkdtemp(join(tmpdir(), 'rules-'));
  await mkdir(join(root, '.github', 'triage'), { recursive: true });
  await mkdir(join(root, 'src', 'deep'), { recursive: true });
  if (configText !== undefined) await writeFile(join(root, '.github', 'triage', 'config.json'), configText);
  return root;
}

test('the label table follows the config', () => {
  const raw = rawConfig();
  raw.groups.push({ name: 'team', description: 'Which team | owns it', labels: ['team:web'] });
  const text = renderRules(validateConfig(raw));
  assert.match(text, /^\| kind \| `bug`, `feature`, `tech-debt` \| one \| {2}\|$/m);
  assert.match(text, /^\| area \| `area:backend`, `area:frontend`, `area:security` \| one or more \|/m);
  assert.match(text, /`priority:p3`, `priority:p0` \(people only\) \| one \|/);
  assert.match(text, /^\| team \| `team:web` \| one \| Which team \\\| owns it \|$/m, 'a pipe in a description cannot break the table');
  assert.match(text, /`triage:unsure` when it was unsure/);
});

test('the arc inbox rules appear only when the config has an inbox', () => {
  const withInbox = renderRules(validateConfig({ ...rawConfig(), inbox: { label: 'sprint:now', next: 'sprint:next' } }));
  assert.match(withInbox, /## Arcs and the arc inbox/);
  assert.match(withInbox, /by running `\/github-triage:arc`; never start the next one yourself/);
  assert.match(withInbox, /ask the person to run `\/github-triage:arc`/);
  assert.match(withInbox, /relabel its `sprint:next` issues `sprint:now` and take them first/);
  assert.match(withInbox, /its `sprint:now` issues/);
  assert.match(withInbox, /take `sprint:now` off the arc's issues/);
  assert.match(withInbox, /hands you each new comment as a monitor\n  event/);
  assert.match(withInbox, /Before handing an arc over, run `gh-triage inbox`/);
  assert.match(withInbox, /goes back\n {2}to `sprint:next`/);
  assert.ok(!withInbox.includes('arc:'), 'no default label leaks into a config that names its own');
  assert.match(withInbox, /stacked pull request closes its issues only once it merges into the default branch/);
  assert.ok(!withInbox.includes('finishes early'), 'no pick-up order unless the config gives one');
});

test('the pick-up order follows the config, naming priority and size only when they are groups', () => {
  const full = renderRules(validateConfig({ ...rawConfig(), inbox: { pickUp: ['bug', 'tech-debt'] } }));
  assert.match(full, /nothing carries `arc:next`, take open `bug` issues, then `tech-debt`\n {2}issues, highest priority first, as many as fit one arc by `size`\./);
  const raw = rawConfig();
  raw.groups = raw.groups.filter((g) => g.name === 'kind');
  const bare = renderRules(validateConfig({ ...raw, inbox: { pickUp: ['feature'] } }));
  assert.match(bare, /take open `feature`\n {2}issues, as many as fit one arc\./);
  const { inbox, ...noInbox } = rawConfig();
  const without = renderRules(validateConfig({ ...noInbox, unsureLabel: '' }));
  assert.ok(!without.includes('arc inbox'));
  assert.ok(!without.includes('arc:next'));
  assert.match(without, /Issues hold the backlog/);
  assert.ok(!without.includes('when it was unsure'));
  assert.match(without, /File, do not label/);
});

test('findRepoRoot looks upward from the session folder', async () => {
  const root = await repoWith(JSON.stringify(rawConfig()));
  assert.equal(await findRepoRoot(join(root, 'src', 'deep')), root);
  const bare = await mkdtemp(join(tmpdir(), 'bare-'));
  assert.equal(await findRepoRoot(bare), '');
});

test('sessionContext: rules with a config, nothing without, one line for a broken one', async () => {
  const good = await repoWith(JSON.stringify(rawConfig()));
  assert.match(await sessionContext(join(good, 'src')), /^# Issue triage \(github-triage plugin\)/);
  assert.equal(await sessionContext(await mkdtemp(join(tmpdir(), 'none-'))), '');
  const broken = await repoWith('{"groups": []');
  const line = await sessionContext(broken);
  assert.match(line, /^github-triage: this repository's triage config is broken/);
  assert.equal(line.trim().split('\n').length, 1);
});

test('the hook reads the session folder from stdin and never fails', async () => {
  const good = await repoWith(JSON.stringify(rawConfig()));
  const run = (input, cwd = tmpdir()) =>
    new Promise((resolve) => {
      const child = execFile(process.execPath, [BIN, 'session-start'], { cwd }, (err, stdout) => resolve({ code: err?.code ?? 0, stdout }));
      child.stdin.end(input);
    });
  const hit = await run(JSON.stringify({ hook_event_name: 'SessionStart', cwd: join(good, 'src') }));
  assert.equal(hit.code, 0);
  assert.match(hit.stdout, /^# Issue triage/);
  const miss = await run(JSON.stringify({ cwd: await mkdtemp(join(tmpdir(), 'none-')) }));
  assert.deepEqual(miss, { code: 0, stdout: '' });
  const garbage = await run('not json', join(good, 'src'));
  assert.equal(garbage.code, 0);
  assert.match(garbage.stdout, /^# Issue triage/, 'unreadable input falls back to the process folder');
});

test('gh-triage rules prints the same text for the checkout', async () => {
  const good = await repoWith(JSON.stringify(rawConfig()));
  const { stdout } = await exec(process.execPath, [BIN, 'rules'], { cwd: join(good, 'src', 'deep') });
  assert.equal(stdout, renderRules(validateConfig(rawConfig())));
  await assert.rejects(exec(process.execPath, [BIN, 'rules'], { cwd: await mkdtemp(join(tmpdir(), 'none-')) }), /no config\.json/);
});
