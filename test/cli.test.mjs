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
    const { stdout } = await exec(process.execPath, [BIN, ...args], { env: { HOME: home, PATH: '/usr/bin:/bin' } });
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

test('a bad repository name is refused', async () => {
  const { code, out } = await cli('run', '--dry-run', '--repo', '../x');
  assert.equal(code, 1);
  assert.match(out, /give it as OWNER\/NAME/);
});
