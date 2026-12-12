// Running the triager on a schedule, on this machine, with nobody in a session.
//
// An installed plugin lives in a folder whose name holds its version, and old
// versions are deleted some days after an update, so the schedule never points
// at it. It runs a small shim instead, which asks `claude plugin list --json`
// for the plugin's current folder on every run. On Linux the shim is started by
// cron; on macOS by a LaunchAgent, which runs inside the login session where the
// keychain holding the gh and claude sign-ins is open.

import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdir, rm, chmod, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';

export const PLUGIN = 'github-triage';
export const CRON_TAG = '# github-triage';
export const AGENT_LABEL = 'com.github-triage.run';

/**
 * The folder of the github-triage plugin installed and enabled for this user,
 * given the parsed output of `claude plugin list --json`, or '' when there is
 * none. It prefers the installed copy to a source folder, so the schedule runs
 * the version that was installed, never a checkout someone is editing. A
 * project-scope install does not count: cron does not start in the project.
 * Self-contained: the shim runs its source text.
 */
export function resolvePluginRoot(list) {
  const p = (Array.isArray(list) ? list : []).find(
    (x) => x && typeof x.id === 'string' && x.id.startsWith('github-triage@') && x.enabled && x.scope === 'user',
  );
  return (p && (p.installPath || p.readFromFolder)) || '';
}

function sh(s) {
  return `'${String(s).replaceAll("'", "'\\''")}'`;
}

/**
 * The shim. Every path in it is absolute, because cron and launchd start it with
 * a bare PATH and without the shell setup that puts node or claude on it.
 */
export function shimScript({ node, claude, gh, state, env = {} }) {
  const dirs = [...new Set([dirname(node), dirname(claude), dirname(gh)])].join(':');
  // The folders the triager and gh were set up with, which cron's bare
  // environment would otherwise lose.
  const exports = Object.entries(env)
    .filter(([, v]) => v)
    .map(([k, v]) => `export ${k}=${sh(v)}\n`)
    .join('');
  const resolver = `const l=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write((${resolvePluginRoot.toString()})(l))`;
  return `#!/bin/bash
# Installed by "gh-triage schedule". Runs the github-triage plugin's triager over
# the repositories in ~/.config/github-triage/repos.json. Remove it with
# "gh-triage unschedule --all".
set -u
export PATH=${sh(`${dirs}:/usr/bin:/bin`)}
${exports}state=${sh(state)}
mkdir -p "$state"
root=$(${sh(claude)} plugin list --json 2>/dev/null | ${sh(node)} -e ${sh(resolver)})
if [ -z "$root" ] || [ ! -f "$root/bin/gh-triage" ]; then
  echo "$(date -u +%FT%TZ) the github-triage plugin is not installed and enabled for this user; nothing run" >>"$state/runs.log"
  exit 1
fi
exec ${sh(node)} "$root/bin/gh-triage" run --all >>"$state/runs.log" 2>&1
`;
}

/** The crontab with this tool's line replaced, or removed when line is ''. */
export function editCrontab(current, line) {
  const kept = current.split('\n').filter((l) => l.trim() !== '' && !l.includes(CRON_TAG));
  if (line) kept.push(line);
  return kept.length ? `${kept.join('\n')}\n` : '';
}

// The intervals cron can keep evenly. Every 45 minutes, written */45, would fire at :00 and :45.
export const CRON_MINUTES = [5, 6, 10, 12, 15, 20, 30, 60];

export function checkInterval(minutes, platform = process.platform) {
  if (platform === 'darwin') {
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) throw new Error('--every takes whole minutes from 5 to 1440');
  } else if (!CRON_MINUTES.includes(minutes)) {
    throw new Error(`--every takes one of ${CRON_MINUTES.join(', ')} minutes, which cron can keep evenly`);
  }
}

export function cronLine(shim, minutes) {
  checkInterval(minutes, 'linux');
  const when = minutes === 60 ? '0 * * * *' : `*/${minutes} * * * *`;
  // cron hands the line to sh, and treats % as a newline.
  return `${when} ${sh(shim).replaceAll('%', '\\%')} ${CRON_TAG}`;
}

function xml(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function launchAgentPlist(shim, minutes, log) {
  checkInterval(minutes, 'darwin');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(shim)}</string></array>
  <key>StartInterval</key><integer>${minutes * 60}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

export function run(bin, args, { input, ok = [0], cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, { cwd }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      if (!ok.includes(code)) reject(new Error(`${bin} ${args.join(' ')}: ${(stderr || err?.message || '').trim()}`));
      else resolve({ code, stdout, stderr });
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

async function which(cmd, runner) {
  const { stdout } = await runner('/bin/sh', ['-c', `command -v ${cmd}`], { ok: [0, 1, 127] });
  const path = stdout.trim();
  if (!path.startsWith('/')) throw new Error(`${cmd} is not on PATH; install it first`);
  return path;
}

/**
 * Where node, claude and gh live. node is resolved through its links, because
 * version managers (fnm, nvm) point at per-shell folders that cron never sees.
 * claude and gh keep their stable link, so their own updates are followed.
 */
export async function findTools({ runner = run } = {}) {
  return {
    node: await realpath(process.execPath),
    claude: await which('claude', runner),
    gh: await which('gh', runner),
  };
}

/**
 * Installs or refreshes the shim and the job that runs it.
 * @param {{p: ReturnType<typeof import('./state.mjs').paths>, minutes: number, platform?: string,
 *   tools: {node: string, claude: string, gh: string}, runner?: typeof run, uid?: number}} o
 */
export async function install(o) {
  const { p, minutes, tools, platform = process.platform, runner = run, env = process.env } = o;
  checkInterval(minutes, platform);
  const shim = join(p.state, 'run.sh');
  await mkdir(p.state, { recursive: true });
  const keep = {
    XDG_CONFIG_HOME: dirname(p.config),
    XDG_STATE_HOME: dirname(p.state),
    GH_CONFIG_DIR: env.GH_CONFIG_DIR,
    GH_HOST: env.GH_HOST,
  };
  await writeFile(shim, shimScript({ ...tools, state: p.state, env: keep }));
  await chmod(shim, 0o755);
  if (platform === 'darwin') {
    const plist = join(p.home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`);
    await mkdir(dirname(plist), { recursive: true });
    await writeFile(plist, launchAgentPlist(shim, minutes, p.log));
    const domain = `gui/${o.uid ?? process.getuid()}`;
    await runner('launchctl', ['bootout', `${domain}/${AGENT_LABEL}`], { ok: [0, 3, 5, 36, 113] });
    // A bootstrap straight after a bootout can fail while launchd is still
    // removing the old job.
    for (let attempt = 1; ; attempt++) {
      try {
        await runner('launchctl', ['bootstrap', domain, plist]);
        break;
      } catch (e) {
        if (attempt === 3) throw e;
        await new Promise((r) => setTimeout(r, o.retryMs ?? 1000));
      }
    }
    return { shim, job: plist };
  }
  const { stdout } = await runner('crontab', ['-l'], { ok: [0, 1] });
  await runner('crontab', ['-'], { input: editCrontab(stdout, cronLine(shim, minutes)) });
  return { shim, job: 'crontab' };
}

export async function uninstall(o) {
  const { p, platform = process.platform, runner = run } = o;
  if (platform === 'darwin') {
    const plist = join(p.home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`);
    await runner('launchctl', ['bootout', `gui/${o.uid ?? process.getuid()}/${AGENT_LABEL}`], { ok: [0, 3, 5, 36, 113] });
    await rm(plist, { force: true });
  } else {
    const { stdout } = await runner('crontab', ['-l'], { ok: [0, 1] });
    if (stdout.includes(CRON_TAG)) await runner('crontab', ['-'], { input: editCrontab(stdout, '') });
  }
  await rm(join(p.state, 'run.sh'), { force: true });
}

/** What is installed: the job's text, or '' when none. */
export async function installed(o) {
  const { p, platform = process.platform, runner = run } = o;
  if (platform === 'darwin') {
    return readFile(join(p.home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`), 'utf8').catch(() => '');
  }
  const { stdout } = await runner('crontab', ['-l'], { ok: [0, 1] });
  return stdout.split('\n').filter((l) => l.includes(CRON_TAG)).join('\n');
}
