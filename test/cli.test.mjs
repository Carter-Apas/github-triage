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
    [['ask', '5'], /ask takes an issue number and the question/],
    [['notify'], /notify takes add, list, remove or test/],
    [['notify', 'add', '--repo', 'o/r'], /notify add takes one address/],
    [['notify', 'add', 'http://example.com/x', '--repo', 'o/r'], /must start with https/],
    [['notify', 'add', 'https://example.com/x', '--repo', 'o/r', '--type', 'pigeon'], /unknown destination type "pigeon"/],
    [['notify', 'add', 'https://example.com/x', '--repo', 'o/r', '--event', 'issue.opened'], /unknown event "issue.opened"/],
    [['notify', 'list', '--all'], /notify list takes no --all/],
    [['notify', 'remove', '--repo', 'o/r'], /notify remove takes a number/],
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
  for (const c of ['run', 'retry', 'check-config', 'inbox', 'mark', 'reply', 'ask', 'notify add', 'notify list', 'notify remove', 'notify test', 'schedule', 'unschedule', 'status']) {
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

test('a destination is added, listed without its address, tested and removed', async () => {
  const { createServer } = await import('node:http');
  const got = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got.push({ method: req.method, type: req.headers['content-type'], body: JSON.parse(body) });
      res.writeHead(202).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const address = `http://127.0.0.1:${server.address().port}/hook?sig=s3cret`;
  const home = await mkdtemp(join(tmpdir(), 'cli-'));
  const run = async (...args) => {
    try {
      const { stdout } = await exec(process.execPath, [BIN, 'notify', ...args, '--repo', 'o/r'], { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin' } });
      return { code: 0, out: stdout };
    } catch (e) {
      return { code: e.code, out: `${e.stdout}${e.stderr}` };
    }
  };
  try {
    assert.deepEqual(await run('test'), { code: 1, out: 'o/r has no notification destination on this machine; add one with: gh-triage notify add ADDRESS\n' });
    const added = await run('add', address, '--event', 'question.asked');
    assert.equal(added.code, 0, added.out);
    assert.ok(!added.out.includes('s3cret'), 'the address is not echoed');
    const port = server.address().port;
    assert.deepEqual(await run('list'), { code: 0, out: `1. webhook 127.0.0.1:${port} (question.asked)\n` });
    assert.deepEqual(await run('test'), { code: 0, out: 'test sent to 1 of 1\n' });
    assert.deepEqual(got, [{ method: 'POST', type: 'application/json', body: { event: 'test', repository: 'o/r', text: 'github-triage can reach this destination for o/r.' } }]);
    assert.match((await run('remove', '2')).out, /o\/r has 1 destination; see gh-triage notify list/);
    assert.deepEqual(await run('remove', '1'), { code: 0, out: 'o/r has 0 destinations left\n' });
    assert.match((await run('list')).out, /no notification destination/);
  } finally {
    server.close();
  }
});
