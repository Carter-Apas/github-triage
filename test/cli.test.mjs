import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const exec = promisify(execFile);
const BIN = new URL('../bin/gh-triage', import.meta.url).pathname;

// Each case is refused before gh or claude is called; PATH holds neither.
async function cli(...args) {
  const home = await mkdtemp(join(tmpdir(), 'cli-'));
  try {
    const { stdout } = await exec(process.execPath, [BIN, ...args], { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin' } });
    return { code: 0, out: stdout };
  } catch (e) {
    return { code: e.code, out: `${e.stdout}${e.stderr}` };
  }
}

test('the guards that keep fresh labels away from writes, and bad arguments out', async () => {
  const cases = [
    [['run', '--all', '--config-dir', '.github/triage'], /--all takes no --repo, --issue, --fresh or --config-dir/],
    [['run', '--repo', 'o/r', '--dry-run', '--fresh'], /--fresh needs --dry-run and --issue/],
    [['run', '--repo', 'o/r', '--fresh', '--issue', '3'], /--fresh needs --dry-run and --issue/],
    [['run', '--all', '--repo', 'o/r'], /--all takes no --repo/],
    [['run', '--issue', 'x', '--dry-run'], /--issue must be a positive whole number/],
    [['run', '--bogus'], /Unknown option/],
    [['inbox', '--arc', 'x'], /Unknown option '--arc'/],
    [['mark', '12'], /mark takes COMMENT_ID and read or done/],
    [['reply', '5'], /reply takes an issue number and the text/],
    [['retry'], /retry takes one issue number/],
    [['watch', '--every', '5'], /--every takes 30 seconds or more/],
    [['nonsense'], /unknown command "nonsense"/],
  ];
  for (const [args, want] of cases) {
    const { code, out } = await cli(...args);
    assert.equal(code, 2, `${args.join(' ')}: exit ${code}\n${out}`);
    assert.match(out, want, args.join(' '));
  }
});

test('help exits 0 and lists every command', async () => {
  const { code, out } = await cli('--help');
  assert.equal(code, 0);
  for (const c of ['run', 'retry', 'check-config', 'inbox', 'mark', 'reply', 'schedule', 'unschedule', 'status']) {
    assert.match(out, new RegExp(`\\n  ${c}`), c);
  }
});

test('the watch ends at once, silently, in a folder with no config', async () => {
  const { code, out } = await cli('watch');
  assert.equal(code, 0);
  assert.equal(out, '');
});

test('a bad repository name is refused', async () => {
  const { code, out } = await cli('run', '--dry-run', '--repo', '../x');
  assert.equal(code, 1);
  assert.match(out, /give it as OWNER\/NAME/);
});

test('the inbox reads the config from the checkout it runs in, when that checkout is the repository asked for', async () => {
  const { localPolicy } = await import('../lib/cli.mjs');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'checkout-'));
  await mkdir(join(root, '.github', 'triage'), { recursive: true });
  await writeFile(join(root, '.github', 'triage', 'config.json'), '{}');
  await mkdir(join(root, 'src'));
  const here = async () => 'o/r';
  const dir = join(root, '.github', 'triage');
  assert.deepEqual(await localPolicy(undefined, join(root, 'src'), here), { repo: 'o/r', dir });
  assert.deepEqual(await localPolicy('O/R', root, here), { repo: 'o/r', dir }, 'case does not matter');
  assert.deepEqual(await localPolicy('o/other', root, here), { repo: 'o/other', dir: '' }, 'another repository uses its default branch');
  const none = await mkdtemp(join(tmpdir(), 'none-'));
  assert.deepEqual(await localPolicy(undefined, none, here), { repo: undefined, dir: '' });
});

test('the monitor starts from the arc skill, named with the plugin, which only a person runs', async () => {
  const { readFile } = await import('node:fs/promises');
  const root = new URL('..', import.meta.url);
  const [monitor] = JSON.parse(await readFile(new URL('monitors/monitors.json', root), 'utf8'));
  const { name } = JSON.parse(await readFile(new URL('.claude-plugin/plugin.json', root), 'utf8'));
  // Without the plugin's name the monitor never starts.
  assert.equal(monitor.when, `on-skill-invoke:${name}:arc`);
  assert.match(monitor.command, /gh-triage" watch$/);
  const skill = await readFile(new URL('skills/arc/SKILL.md', root), 'utf8');
  assert.match(skill, /^---\nname: arc\n/);
  assert.match(skill, /\ndisable-model-invocation: true\n/);
});
