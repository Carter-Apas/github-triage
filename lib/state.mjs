// Files the triager keeps on this machine, at paths cron can find without Claude
// Code: the repositories to triage on a schedule and their checkouts, each repository's refusal
// counts and run log, the lock that keeps two runs apart, and the addresses each
// repository's notifications go to.

import { readFile, writeFile, mkdir, open, unlink, rename, stat, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

export function paths(env = process.env) {
  const home = env.HOME || homedir();
  const config = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'github-triage');
  const state = join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'github-triage');
  return {
    home,
    config,
    repos: join(config, 'repos.json'),
    notify: join(config, 'notify.json'),
    state,
    lock: join(state, 'lock'),
    log: join(state, 'runs.log'),
    repoState: (repo) => join(state, repo.replace('/', '__')),
  };
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`reading ${path}: ${e.message}`);
  }
}

async function writeJson(path, value, { mode } = {}) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  // writeFile's mode is cut down by the umask and ignored for a file that exists.
  if (mode !== undefined) await chmod(tmp, mode);
  await rename(tmp, path);
}

/**
 * Every repository's notification destinations, by lower-case OWNER/NAME. The
 * addresses are secrets, so only this user can read the file.
 * @returns {Promise<Record<string, unknown>>}
 */
export async function loadNotify(p) {
  const all = await readJson(p.notify, {});
  if (all === null || typeof all !== 'object' || Array.isArray(all)) throw new Error(`${p.notify} must be a JSON object of OWNER/NAME to a list of destinations`);
  return all;
}

export const saveNotify = (p, all) => writeJson(p.notify, all, { mode: 0o600 });

/**
 * The scheduled repositories, each with the checkout on this machine whose
 * .github/triage folder the job reads. An entry written before checkouts were
 * recorded is a bare OWNER/NAME, and comes back with dir ''.
 * @returns {Promise<{repo: string, dir: string}[]>}
 */
export async function loadRepos(p) {
  const list = await readJson(p.repos, []);
  const entry = (r) => (typeof r === 'string' ? { repo: r, dir: '' } : r);
  const ok = (r) => r && typeof r.repo === 'string' && typeof r.dir === 'string';
  if (!Array.isArray(list) || !list.map(entry).every(ok)) throw new Error(`${p.repos} must be a JSON array of {"repo": "OWNER/NAME", "dir": "/path/to/checkout"}`);
  return list.map(entry);
}

/** Saves the list, one entry per repository: a later entry replaces an earlier one. */
export function saveRepos(p, list) {
  const byRepo = new Map(list.map((e) => [e.repo, { repo: e.repo, dir: e.dir }]));
  return writeJson(p.repos, [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo)));
}

const refusalsFile = (p, repo) => join(p.repoState(repo), 'refusals.json');
export const loadRefusals = (p, repo) => readJson(refusalsFile(p, repo), {});
export const saveRefusals = (p, repo, counts) => writeJson(refusalsFile(p, repo), counts);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * Longest a run may hold the lock. Past this it is taken over even when its pid
 * looks alive, because after a reboot the pid may belong to another process.
 */
export const LOCK_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Takes the run lock, or returns null when another live run holds it. A lock
 * left by a run that died, or older than LOCK_MAX_AGE_MS, is taken over.
 * @returns {Promise<null | (() => Promise<void>)>} the release function
 */
export async function acquireLock(path, { now = Date.now() } = {}) {
  await mkdir(dirname(path), { recursive: true });
  const mine = `${process.pid} ${now}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await open(path, 'wx');
      await fh.writeFile(mine);
      await fh.close();
      return async () => {
        // Only remove the lock if it is still this run's.
        if ((await readFile(path, 'utf8').catch(() => '')) === mine) await unlink(path).catch(() => {});
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const held = await readFile(path, 'utf8').catch(() => '');
      const [pidText, sinceText] = held.split(' ');
      const pid = Number.parseInt(pidText, 10);
      const since = Number.parseInt(sinceText, 10);
      if (!(pid > 0 && since > 0)) {
        // No pid yet: the run that made it may still be writing it.
        const fresh = await stat(path).then((st) => now - st.mtimeMs < 10_000, () => false);
        if (fresh) return null;
      } else if (alive(pid) && now - since < LOCK_MAX_AGE_MS) {
        return null;
      }
      // Take it over, unless another run did so since it was read.
      if ((await readFile(path, 'utf8').catch(() => '')) !== held) return null;
      await unlink(path).catch(() => {});
    }
  }
  return null;
}
