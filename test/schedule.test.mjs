import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, readFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  resolvePluginRoot, shimScript, editCrontab, cronLine, launchAgentPlist, install, uninstall, checkInterval, CRON_TAG, AGENT_LABEL,
} from '../lib/schedule.mjs';
import { paths, acquireLock, loadRepos, saveRepos, LOCK_MAX_AGE_MS } from '../lib/state.mjs';

const exec = promisify(execFile);

test('resolvePluginRoot finds the plugin installed for this user, preferring the installed copy', () => {
  const u = (o) => ({ id: 'github-triage@m', enabled: true, scope: 'user', ...o });
  assert.equal(resolvePluginRoot([u({ installPath: '/c/1.0.0' })]), '/c/1.0.0');
  assert.equal(resolvePluginRoot([u({ readFromFolder: '/src', installPath: '/c' })]), '/c', 'never a checkout someone edits');
  assert.equal(resolvePluginRoot([u({ readFromFolder: '/src' })]), '/src');
  assert.equal(resolvePluginRoot([u({ enabled: false, installPath: '/c' })]), '');
  assert.equal(resolvePluginRoot([u({ scope: 'project', installPath: '/c' })]), '', 'cron does not start in the project');
  assert.equal(resolvePluginRoot([u({ id: 'github-triage-extra@m', installPath: '/x' })]), '');
  assert.equal(resolvePluginRoot([{ id: 'other@builtin', enabled: true }]), '');
  assert.equal(resolvePluginRoot(null), '');
});

test('editCrontab replaces only its own line', () => {
  const mine = `*/30 * * * * /s/run.sh ${CRON_TAG}`;
  assert.equal(editCrontab('', mine), `${mine}\n`);
  assert.equal(editCrontab(`0 1 * * * backup\n*/10 * * * * old ${CRON_TAG}\n`, mine), `0 1 * * * backup\n${mine}\n`);
  assert.equal(editCrontab(`0 1 * * * backup\n${mine}\n`, ''), '0 1 * * * backup\n');
  assert.equal(editCrontab(`${mine}\n`, ''), '');
});

test('cronLine and the plist check the interval', () => {
  assert.equal(cronLine('/s/run.sh', 30), `*/30 * * * * '/s/run.sh' ${CRON_TAG}`);
  assert.equal(cronLine('/s/run.sh', 60), `0 * * * * '/s/run.sh' ${CRON_TAG}`);
  assert.equal(cronLine("/a b/50%/it's", 15), `*/15 * * * * '/a b/50\\%/it'\\''s' ${CRON_TAG}`);
  for (const bad of [1, 45, 59, 90, 7.5]) assert.throws(() => cronLine('/s', bad), /cron can keep evenly/, String(bad));
  assert.throws(() => checkInterval(3, 'darwin'), /5 to 1440/);
  assert.doesNotThrow(() => checkInterval(45, 'darwin'));
  const plist = launchAgentPlist('/Users/a b/run.sh', 30, '/l&og');
  assert.match(plist, /<integer>1800<\/integer>/);
  assert.match(plist, /<string>\/Users\/a b\/run.sh<\/string>/);
  assert.match(plist, /\/l&amp;og/);
  assert.match(plist, new RegExp(AGENT_LABEL.replaceAll('.', '\\.')));
});

async function fakeTools(dir, pluginList) {
  const bin = join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  const claude = join(bin, 'claude');
  await writeFile(claude, `#!/bin/sh\n[ "$1 $2 $3" = "plugin list --json" ] || exit 9\ncat <<'JSON'\n${JSON.stringify(pluginList)}\nJSON\n`);
  await chmod(claude, 0o755);
  return { node: process.execPath, claude, gh: join(bin, 'gh') };
}

test('the shim finds the plugin each run and runs it with absolute paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'shim-'));
  const plugin = join(dir, "plug'in");
  await mkdir(join(plugin, 'bin'), { recursive: true });
  await writeFile(join(plugin, 'bin', 'gh-triage'), "console.log('ran with', process.argv.slice(2).join(' '), 'XDG', process.env.XDG_CONFIG_HOME, 'GH', process.env.GH_CONFIG_DIR ?? 'unset', 'PATH', process.env.PATH)\n");
  const state = join(dir, 'state');
  const tools = await fakeTools(dir, [{ id: 'github-triage@m', enabled: true, scope: 'user', installPath: plugin }]);
  const shim = join(dir, 'run.sh');
  await writeFile(shim, shimScript({ ...tools, state, env: { XDG_CONFIG_HOME: join(dir, "x'cfg"), GH_CONFIG_DIR: '' } }));
  await chmod(shim, 0o755);
  // cron's bare environment
  await exec(shim, [], { env: { HOME: dir, PATH: '/usr/bin:/bin' } });
  const log = await readFile(join(state, 'runs.log'), 'utf8');
  assert.match(log, /^ran with run --all XDG .*x'cfg GH unset PATH /, 'the folders it was scheduled with reach the triager; empty ones are left out');
  assert.ok(log.includes(join(dir, 'bin')), 'claude and gh are on the PATH it gives the triager');

  await writeFile(tools.claude, '#!/bin/sh\necho "[]"\n');
  await assert.rejects(exec(shim, [], { env: { HOME: dir, PATH: '/usr/bin:/bin' } }));
  assert.match(await readFile(join(state, 'runs.log'), 'utf8'), /not installed and enabled for this user; nothing run/);
});

test('install and uninstall on Linux edit the crontab', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cron-'));
  const p = paths({ HOME: dir });
  let tab = '0 1 * * * backup\n';
  const runner = async (bin, args, o) => {
    assert.equal(bin, 'crontab');
    if (args[0] === '-l') return { code: 0, stdout: tab };
    tab = o.input;
    return { code: 0, stdout: '' };
  };
  const tools = { node: '/n/node', claude: '/c/claude', gh: '/g/gh' };
  await install({ p, minutes: 15, tools, platform: 'linux', runner, env: {} });
  assert.equal(tab, `0 1 * * * backup\n*/15 * * * * '${join(p.state, 'run.sh')}' ${CRON_TAG}\n`);
  const shimText = await readFile(join(p.state, 'run.sh'), 'utf8');
  assert.ok(shimText.includes(`export XDG_STATE_HOME='${join(dir, '.local', 'state')}'`));
  assert.ok(shimText.includes(`export XDG_CONFIG_HOME='${join(dir, '.config')}'`));
  await assert.rejects(install({ p, minutes: 45, tools, platform: 'linux', runner }), /cron can keep evenly/);
  assert.ok((await stat(join(p.state, 'run.sh'))).mode & 0o100, 'the shim is executable');
  await uninstall({ p, platform: 'linux', runner });
  assert.equal(tab, '0 1 * * * backup\n');
  await assert.rejects(stat(join(p.state, 'run.sh')));
});

test('install and uninstall on macOS load a LaunchAgent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'launchd-'));
  const p = paths({ HOME: dir });
  const calls = [];
  const runner = async (bin, args) => {
    calls.push(`${bin} ${args.join(' ')}`);
    return { code: 0, stdout: '' };
  };
  const tools = { node: '/n/node', claude: '/c/claude', gh: '/g/gh' };
  const { job } = await install({ p, minutes: 30, tools, platform: 'darwin', runner, uid: 501, env: {} });
  assert.equal(job, join(dir, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`));
  assert.match(await readFile(job, 'utf8'), /<integer>1800<\/integer>/);
  assert.deepEqual(calls, [`launchctl bootout gui/501/${AGENT_LABEL}`, `launchctl bootstrap gui/501 ${job}`]);
  await uninstall({ p, platform: 'darwin', runner, uid: 501 });
  await assert.rejects(stat(job));
});

test('the lock keeps a second run out and is taken over from a dead run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lock-'));
  const lock = join(dir, 'lock');
  const release = await acquireLock(lock);
  assert.ok(release);
  assert.equal(await acquireLock(lock), null, 'a live run holds it');
  await release();
  await writeFile(lock, `999999999 ${Date.now()}`);
  const again = await acquireLock(lock);
  assert.ok(again, 'a dead run does not hold it');
  await again();
  await writeFile(lock, `${process.pid} ${Date.now() - LOCK_MAX_AGE_MS - 1}`);
  const old = await acquireLock(lock);
  assert.ok(old, 'a lock older than the limit is taken over, even with a live pid');
  await writeFile(lock, `${process.ppid} ${Date.now()}`); // another run took it over
  await old();
  assert.equal(await readFile(lock, 'utf8').then(() => 'kept'), 'kept', 'a release does not remove a lock another run took over');
});

test('a bootstrap that fails while launchd removes the old job is retried', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'launchd-retry-'));
  const p = paths({ HOME: dir });
  let boots = 0;
  const runner = async (bin, args) => {
    if (args[0] === 'bootstrap' && ++boots < 2) throw new Error('Bootstrap failed: 5: Input/output error');
    return { code: 0, stdout: '' };
  };
  await install({ p, minutes: 30, tools: { node: '/n', claude: '/c', gh: '/g' }, platform: 'darwin', runner, uid: 501, env: {}, retryMs: 1 });
  assert.equal(boots, 2);
});

test('the scheduled repositories are kept sorted and unique, each with its checkout', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'repos-'));
  const p = paths({ HOME: dir });
  assert.deepEqual(await loadRepos(p), []);
  await saveRepos(p, [{ repo: 'b/r', dir: '/old' }, { repo: 'a/r', dir: '/a' }, { repo: 'b/r', dir: '/new' }]);
  assert.deepEqual(await loadRepos(p), [{ repo: 'a/r', dir: '/a' }, { repo: 'b/r', dir: '/new' }], 'scheduling again moves the checkout');
  assert.equal(p.repoState('a/r'), join(dir, '.local', 'state', 'github-triage', 'a__r'));
});

test('a repository scheduled before checkouts were recorded loads with no checkout', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'repos-'));
  const p = paths({ HOME: dir });
  await mkdir(p.config, { recursive: true });
  await writeFile(p.repos, JSON.stringify(['a/r', { repo: 'b/r', dir: '/b' }]));
  assert.deepEqual(await loadRepos(p), [{ repo: 'a/r', dir: '' }, { repo: 'b/r', dir: '/b' }]);
  await writeFile(p.repos, JSON.stringify([{ repo: 'a/r' }]));
  await assert.rejects(loadRepos(p), /must be a JSON array/);
});
