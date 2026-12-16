// The gh-triage command line.

import { parseArgs } from 'node:util';
import { readFile, stat, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConfig, allLabels, CONFIG_DIR, CONFIG_FILE, RUBRIC_FILE } from './config.mjs';
import { GhRepo, currentRepo, checkRepo } from './github.mjs';
import { ClaudeCli } from './model.mjs';
import { triage, summaryLine } from './triage.mjs';
import { inbox, mark, replyBody, watchOnce, firstLine } from './inbox.mjs';
import * as notify from './notify.mjs';
import * as state from './state.mjs';
import * as schedule from './schedule.mjs';
import { renderRules, sessionContext, findRepoRoot } from './rules.mjs';

export const USAGE = `usage: gh-triage <command> [options]

Triage:
  run [--repo R] [--dry-run] [--issue N]... [--fresh] [--config-dir D] [--max N] [--model M]
        Label open issues that lack a configured label group. --dry-run writes
        nothing. --fresh (with --dry-run and --issue) ignores the issues' current
        triage labels. --config-dir reads config.json and rubric.md from a local
        folder instead of the default branch.
  run --all              Triage every scheduled repository (what the schedule runs),
                         by the config and rubric in its checkout on this machine.
  retry N [--repo R]     Clear issue N's refusal count so it is asked about again.
  check-config [--repo R] [--config-dir D] [--create-labels]
        Check the config, and that every label it names exists on GitHub.

Agents:
  rules [--config-dir D]               The issue rules agents are given at session start,
                                       generated from this checkout's config.

Arc inbox (repositories whose config has "inbox"; read from the checkout here,
or from R's default branch when this is not a checkout of R):
  inbox [--repo R]                     Unread team comments on the running arc's issues.
  mark COMMENT_ID read|done [--repo R] Mark a comment read (👀), or read and done (👀 🚀).
  reply N TEXT... [--repo R]           Post an agent reply on issue N.
  ask N TEXT... [--repo R]             Post an agent question on issue N, and send it to
                                       this machine's notification destinations.
  watch [--every SECONDS] [--once]     What the plugin's monitor runs once /github-triage:arc starts it:
                                       checks the inbox of the checkout here (default every
                                       120 seconds) and prints one line when new comments
                                       arrive, which Claude Code hands to the agent.

Schedule (this machine):
  schedule [--repo R] [--every MINUTES]   Add the repository checked out here to the
                                          schedule (default every 30). The job reads
                                          its config and rubric from this checkout, so
                                          edits apply on the next run.
  unschedule [--repo R | --all]           Take R, or everything, off the schedule.
  status                                  What is scheduled, and the latest runs.

Notifications (this machine). The triage job sends issue.triaged for each issue
it labels, and "ask" sends question.asked:
  notify add ADDRESS [--type webhook|teams] [--event E]... [--repo R]
        Send R's events to ADDRESS: as plain JSON (webhook, the default), or as
        a card for a Teams workflow (teams). --event limits it to issue.triaged
        or question.asked; the default is both.
  notify list [--repo R]               The destinations, numbered, without their addresses.
  notify remove NUMBER | --all [--repo R]
  notify test [--repo R]               Send a test event to every destination.

R defaults to the repository of the current directory.
`;

class UsageError extends Error {}

const out = (line) => process.stdout.write(`${line}\n`);
const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

function parse(args, options, { positionals = false } = {}) {
  try {
    return parseArgs({ args, options, allowPositionals: positionals, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}

async function repoOf(v) {
  if (v) {
    checkRepo(v);
    return v;
  }
  return currentRepo();
}

function positiveInt(v, what) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`${what} must be a positive whole number, not ${JSON.stringify(v)}`);
  return n;
}

/** The repository's config and rubric: from its default branch, or from a local folder. */
export async function loadPolicy(gh, configDir) {
  const read = configDir
    ? (f) => readFile(join(configDir, f.split('/').pop()), 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
    : (f) => gh.readFile(f);
  const where = configDir ? `in ${configDir}` : `on the default branch of ${gh.repo}`;
  const [configText, rubric] = await Promise.all([read(CONFIG_FILE), read(RUBRIC_FILE)]);
  if (configText === null) throw new Error(`no ${CONFIG_FILE} ${where}; run /github-triage:configure in Claude Code to create one`);
  if (rubric === null || !rubric.trim()) throw new Error(`no ${RUBRIC_FILE} ${where}`);
  return { config: parseConfig(configText), rubric };
}

async function triageRepo(repo, o, p, log) {
  const gh = new GhRepo(repo);
  const { config, rubric } = await loadPolicy(gh, o.configDir);
  const refusals = o.dryRun ? {} : await state.loadRefusals(p, repo);
  try {
    const s = await triage({
      gh,
      model: new ClaudeCli({ model: o.model ?? config.model }),
      config,
      rubric,
      dryRun: o.dryRun,
      max: o.max,
      only: o.only,
      fresh: o.fresh,
      refusals,
      log,
      onLabelled: ({ issue, added, answer }) => notify.announce(p, repo, notify.triagedEvent(repo, issue, added, answer), { log }),
    });
    log(summaryLine(s));
  } finally {
    if (!o.dryRun) await state.saveRefusals(p, repo, refusals);
  }
}

async function rotateLog(p) {
  const st = await stat(p.log).catch(() => null);
  if (st && st.size > 1024 * 1024) await rename(p.log, `${p.log}.1`);
}

async function cmdRun(args) {
  const { values: v } = parse(args, {
    repo: { type: 'string' },
    all: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    issue: { type: 'string', multiple: true },
    fresh: { type: 'boolean' },
    'config-dir': { type: 'string' },
    max: { type: 'string' },
    model: { type: 'string' },
  });
  const o = {
    dryRun: Boolean(v['dry-run']),
    only: (v.issue ?? []).map((n) => positiveInt(n.replace(/^#/, ''), '--issue')),
    fresh: Boolean(v.fresh),
    configDir: v['config-dir'],
    max: v.max === undefined ? undefined : positiveInt(v.max, '--max'),
    model: v.model,
  };
  if (o.fresh && !(o.dryRun && o.only.length)) throw new UsageError('--fresh needs --dry-run and --issue');
  const p = state.paths();

  if (!v.all) {
    const repo = await repoOf(v.repo);
    if (o.dryRun) {
      await triageRepo(repo, o, p, out);
      return 0;
    }
    // A run that writes keeps clear of the scheduled one, which would
    // otherwise comment on the same issues.
    const release = await state.acquireLock(p.lock);
    if (!release) throw new Error('a scheduled run is going; try again in a few minutes');
    try {
      await triageRepo(repo, o, p, out);
    } finally {
      await release();
    }
    return 0;
  }
  if (v.repo || o.only.length || o.configDir || o.fresh) throw new UsageError('--all takes no --repo, --issue, --fresh or --config-dir');
  await mkdir(p.state, { recursive: true });
  await rotateLog(p);
  const release = await state.acquireLock(p.lock);
  if (!release) {
    out(`${now()} another run is still going`);
    return 0;
  }
  let failed = 0;
  try {
    const repos = await state.loadRepos(p);
    if (!repos.length) out(`${now()} no repositories are scheduled`);
    for (const { repo, dir } of repos) {
      out(`== ${now()} ${repo}`);
      try {
        if (!dir) out(`${repo} reads its config from the default branch; run "gh-triage schedule" in its checkout to read it from there`);
        await triageRepo(repo, { ...o, configDir: dir ? join(dir, CONFIG_DIR) : undefined }, p, (l) => out(`${repo} ${l}`));
      } catch (e) {
        failed++;
        out(`${repo} failed: ${e.message}`);
      }
    }
  } finally {
    await release();
  }
  return failed ? 1 : 0;
}

async function cmdRetry(args) {
  const { values: v, positionals } = parse(args, { repo: { type: 'string' } }, { positionals: true });
  if (positionals.length !== 1) throw new UsageError('retry takes one issue number');
  const n = positiveInt(positionals[0].replace(/^#/, ''), 'the issue');
  const repo = await repoOf(v.repo);
  const p = state.paths();
  const release = await state.acquireLock(p.lock);
  if (!release) throw new Error('a scheduled run is going; try again in a few minutes');
  try {
    const counts = await state.loadRefusals(p, repo);
    delete counts[n];
    await state.saveRefusals(p, repo, counts);
  } finally {
    await release();
  }
  out(`#${n} will be asked about on the next run`);
  return 0;
}

async function cmdCheckConfig(args) {
  const { values: v } = parse(args, {
    repo: { type: 'string' },
    'config-dir': { type: 'string' },
    'create-labels': { type: 'boolean' },
  });
  const gh = new GhRepo(await repoOf(v.repo));
  const { config, rubric } = await loadPolicy(gh, v['config-dir']);
  out(`config ok: ${config.groups.map((g) => `${g.name} (${g.labels.length}${g.multiple ? ', several' : ''})`).join(', ')}; rubric ${rubric.length} characters`);
  out(`inbox: ${config.inbox ? `on, label ${config.inbox.label}` : 'off'}`);
  const told = await notify.loadDestinations(state.paths(), gh.repo).then((l) => (l.length ? l.map(notify.describe).join('; ') : 'none'), (e) => `broken (${e.message})`);
  out(`notifications from this machine: ${told}`);
  const existing = new Set((await gh.repoLabels()).map((l) => l.toLowerCase()));
  const missing = allLabels(config).filter((l) => !existing.has(l.toLowerCase()));
  if (!missing.length) {
    out(`every label exists on ${gh.repo}`);
    return 0;
  }
  if (!v['create-labels']) {
    out(`missing on ${gh.repo}: ${missing.join(', ')}`);
    out('run again with --create-labels to create them');
    return 1;
  }
  for (const l of missing) {
    await gh.createLabel(l);
    out(`created ${l}`);
  }
  return 0;
}

/**
 * The .github/triage folder of the checkout at or above start, when that
 * checkout is repo's (or repo is not given), with the repository it belongs to.
 * dir is '' when there is no such checkout.
 */
export async function localPolicy(repo, start, current = currentRepo) {
  const root = await findRepoRoot(start);
  if (!root) return { repo, dir: '' };
  const here = await current();
  if (repo && repo.toLowerCase() !== here.toLowerCase()) return { repo, dir: '' };
  return { repo: here, dir: join(root, CONFIG_DIR) };
}

/** The repository and its config, read from the checkout here, or from the default branch elsewhere. */
async function inboxRepo(v) {
  if (v.repo) checkRepo(v.repo);
  const local = await localPolicy(v.repo, process.cwd());
  const gh = new GhRepo(local.repo ?? (await currentRepo()));
  const { config } = await loadPolicy(gh, local.dir || undefined);
  return { gh, config };
}

async function cmdInbox(args) {
  const { values: v } = parse(args, { repo: { type: 'string' } });
  const { gh, config } = await inboxRepo(v);
  await inbox(gh, config, out);
  return 0;
}

async function cmdMark(args) {
  const { values: v, positionals } = parse(args, { repo: { type: 'string' } }, { positionals: true });
  if (positionals.length !== 2) throw new UsageError('mark takes COMMENT_ID and read or done');
  const id = positiveInt(positionals[0], 'the comment id');
  const gh = new GhRepo(await repoOf(v.repo));
  await mark(gh, id, positionals[1]);
  out(`comment ${id} marked ${positionals[1]}`);
  return 0;
}

async function cmdReply(args) {
  const { values: v, positionals } = parse(args, { repo: { type: 'string' } }, { positionals: true });
  if (positionals.length < 2) throw new UsageError('reply takes an issue number and the text');
  const n = positiveInt(positionals[0].replace(/^#/, ''), 'the issue');
  const { gh, config } = await inboxRepo(v);
  await gh.comment(n, replyBody(positionals.slice(1).join(' '), config));
  out(`replied on #${n}`);
  return 0;
}

/**
 * Posts a question as an agent reply, then sends it to the machine's
 * notification destinations, so the people it waits on are told. The comment
 * stands whether or not anybody was told, and the output says which.
 */
async function cmdAsk(args) {
  const { values: v, positionals } = parse(args, { repo: { type: 'string' } }, { positionals: true });
  if (positionals.length < 2) throw new UsageError('ask takes an issue number and the question');
  const n = positiveInt(positionals[0].replace(/^#/, ''), 'the issue');
  const { gh, config } = await inboxRepo(v);
  const text = positionals.slice(1).join(' ');
  const body = replyBody(text, config);
  const issue = await gh.issue(n);
  const comment = await gh.comment(n, body);
  out(`asked on #${n}`);
  const r = await notify.announce(state.paths(), gh.repo, notify.questionEvent(gh.repo, issue, text, comment), { log: out });
  if (!r.total) out('nobody was notified: this machine has no notification destination for the repository (gh-triage notify add ADDRESS)');
  else if (!r.sent && !r.failed) out('nobody was notified: no destination on this machine takes question.asked');
  return 0;
}

async function cmdNotify(args) {
  const [sub, ...rest] = args;
  const { values: v, positionals } = parse(rest, {
    repo: { type: 'string' },
    type: { type: 'string' },
    event: { type: 'string', multiple: true },
    all: { type: 'boolean' },
  }, { positionals: true });
  if (!['add', 'list', 'remove', 'test'].includes(sub)) throw new UsageError('notify takes add, list, remove or test');
  const only = (flags) => {
    for (const f of ['type', 'event', 'all']) if (v[f] !== undefined && !flags.includes(f)) throw new UsageError(`notify ${sub} takes no --${f}`);
  };
  const p = state.paths();
  const hint = 'add one with: gh-triage notify add ADDRESS';

  if (sub === 'add') {
    only(['type', 'event']);
    if (positionals.length !== 1) throw new UsageError('notify add takes one address');
    let d;
    try {
      d = notify.checkDestination({ type: v.type ?? 'webhook', url: positionals[0], events: v.event });
    } catch (e) {
      throw new UsageError(e.message);
    }
    const repo = await repoOf(v.repo);
    const list = await notify.loadDestinations(p, repo);
    await notify.saveDestinations(p, repo, [...list, d]);
    out(`${repo} notifies ${notify.describe(d)}`);
    out(`the address is kept in ${p.notify}, on this machine only`);
    return 0;
  }
  if (sub === 'remove') {
    only(['all']);
    if (v.all ? positionals.length : positionals.length !== 1) throw new UsageError('notify remove takes a number from "notify list", or --all');
    const repo = await repoOf(v.repo);
    const list = await notify.loadDestinations(p, repo);
    let keep = [];
    if (!v.all) {
      const i = positiveInt(positionals[0], 'the number');
      if (i > list.length) throw new Error(`${repo} has ${list.length} ${list.length === 1 ? 'destination' : 'destinations'}; see gh-triage notify list`);
      keep = list.filter((_, at) => at !== i - 1);
    }
    await notify.saveDestinations(p, repo, keep);
    out(`${repo} has ${keep.length} ${keep.length === 1 ? 'destination' : 'destinations'} left`);
    return 0;
  }
  only([]);
  if (positionals.length) throw new UsageError(`notify ${sub} takes no argument`);
  const repo = await repoOf(v.repo);
  const list = await notify.loadDestinations(p, repo);
  if (!list.length) {
    out(`${repo} has no notification destination on this machine; ${hint}`);
    return sub === 'test' ? 1 : 0;
  }
  if (sub === 'list') {
    list.forEach((d, i) => out(`${i + 1}. ${notify.describe(d)}`));
    return 0;
  }
  const r = await notify.send(list, notify.testEvent(repo), { log: out });
  out(`test sent to ${r.sent} of ${list.length}`);
  return r.failed ? 1 : 0;
}

/**
 * The plugin's monitor. Claude Code starts it when a person first runs the arc
 * skill in a session (monitors/monitors.json names the skill) and hands the
 * agent each line it prints, waking an idle one, so it prints only when there
 * is something to act on. In a folder with no config it ends at once; with no
 * inbox, or no arc running, it stays quiet. The config is read again on every
 * check, so an edit applies without a new session.
 */
async function cmdWatch(args) {
  const { values: v } = parse(args, { every: { type: 'string' }, once: { type: 'boolean' } });
  const seconds = positiveInt(v.every ?? '120', '--every');
  if (seconds < 30) throw new UsageError('--every takes 30 seconds or more');
  const root = await findRepoRoot(process.cwd());
  if (!root) return 0;
  process.stdout.on('error', () => process.exit(0)); // the session is gone
  const memory = { told: new Set(), known: new Set() };
  let gh;
  let failures = 0;
  for (;;) {
    try {
      const config = parseConfig(await readFile(join(root, CONFIG_FILE), 'utf8'));
      if (config.inbox) {
        gh ??= new GhRepo(await currentRepo());
        const line = await watchOnce(gh, config, memory);
        if (line) out(line);
      }
      if (failures >= WATCH_FAILURES) out('github-triage: the arc inbox watch is working again.');
      failures = 0;
    } catch (e) {
      // One outage is not worth waking the agent for; a lasting one is, once.
      if (++failures === WATCH_FAILURES) {
        out(`github-triage: the arc inbox watch cannot check for comments (${firstLine(e.message)}). It keeps trying. Until it says it works again, run "gh-triage inbox" between pieces of work.`);
      }
    }
    if (v.once) return failures ? 1 : 0;
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}

const WATCH_FAILURES = 3;

async function cmdSchedule(args) {
  const { values: v } = parse(args, { repo: { type: 'string' }, every: { type: 'string' } });
  const minutes = positiveInt(v.every ?? '30', '--every');
  schedule.checkInterval(minutes);
  // The job reads the config and rubric from this checkout on every run.
  const dir = await findRepoRoot(process.cwd());
  if (!dir) throw new Error(`no ${CONFIG_FILE} here or above; run this in the repository's checkout, or /github-triage:configure to create one`);
  const repo = await currentRepo();
  if (v.repo && v.repo.toLowerCase() !== repo.toLowerCase()) throw new Error(`this checkout is ${repo}, not ${v.repo}; run it in a checkout of ${v.repo}`);
  const p = state.paths();
  // Only a repository whose config and rubric are valid can be scheduled.
  await loadPolicy(new GhRepo(repo), join(dir, CONFIG_DIR));
  const tools = await schedule.findTools();
  // Asked from the home folder, as the job will be.
  const list = JSON.parse((await schedule.run(tools.claude, ['plugin', 'list', '--json'], { cwd: p.home })).stdout);
  if (!schedule.resolvePluginRoot(list)) {
    throw new Error('the plugin must be installed for this user to run on a schedule (not for one project, and not a session-only --plugin-dir): claude plugin install github-triage@<marketplace>');
  }
  await state.saveRepos(p, [...(await state.loadRepos(p)), { repo, dir }]);
  const { job } = await schedule.install({ p, minutes, tools });
  out(`${repo} is scheduled every ${minutes} minutes (${job})`);
  out(`it reads ${join(dir, CONFIG_DIR)}, so edits there apply on the next run`);
  out(`runs log to ${p.log}`);
  return 0;
}

async function cmdUnschedule(args) {
  const { values: v } = parse(args, { repo: { type: 'string' }, all: { type: 'boolean' } });
  const p = state.paths();
  let list = await state.loadRepos(p);
  if (v.all) list = [];
  else {
    const repo = await repoOf(v.repo);
    if (!list.some((e) => e.repo === repo)) out(`${repo} was not scheduled`);
    list = list.filter((e) => e.repo !== repo);
  }
  await state.saveRepos(p, list);
  if (!list.length) {
    await schedule.uninstall({ p });
    out('nothing is scheduled; the job is removed');
  } else out(`still scheduled: ${list.map((e) => e.repo).join(', ')}`);
  return 0;
}

async function cmdRules(args) {
  const { values: v } = parse(args, { 'config-dir': { type: 'string' } });
  const dir = v['config-dir'] ?? join(await findRepoRoot(process.cwd()) || process.cwd(), '.github', 'triage');
  const text = await readFile(join(dir, 'config.json'), 'utf8').catch((e) => {
    if (e.code === 'ENOENT') throw new Error(`no config.json in ${dir}; run /github-triage:configure in Claude Code to create one`);
    throw e;
  });
  process.stdout.write(renderRules(parseConfig(text)));
  return 0;
}

/**
 * The plugin's SessionStart hook. It reads the hook's JSON from stdin for the
 * session's folder and prints the rules for that repository, or nothing. It
 * never fails a session start.
 */
async function cmdSessionStart() {
  let dir = process.cwd();
  try {
    let input = '';
    if (!process.stdin.isTTY) for await (const chunk of process.stdin) input += chunk;
    const cwd = input.trim() ? JSON.parse(input).cwd : '';
    if (typeof cwd === 'string' && cwd) dir = cwd;
  } catch {
    // Without readable input, the process's own folder is the session's.
  }
  try {
    process.stdout.write(await sessionContext(dir));
  } catch (e) {
    process.stderr.write(`github-triage: ${e.message}\n`);
  }
  return 0;
}

async function cmdStatus() {
  const p = state.paths();
  const repos = await state.loadRepos(p);
  const job = await schedule.installed({ p });
  out(`scheduled repositories:${repos.length ? '' : ' none'}`);
  for (const { repo, dir } of repos) out(`  ${repo}: ${dir ? join(dir, CONFIG_DIR) : 'default branch (schedule it again in its checkout)'}`);
  out(`job: ${job ? (process.platform === 'darwin' ? `LaunchAgent ${schedule.AGENT_LABEL}` : job.trim()) : 'not installed'}`);
  const log = await readFile(p.log, 'utf8').catch(() => '');
  const tail = log.trimEnd().split('\n').slice(-15);
  out(`log: ${p.log}`);
  if (log) for (const l of tail) out(`  ${l}`);
  return 0;
}

const COMMANDS = {
  run: cmdRun,
  retry: cmdRetry,
  'check-config': cmdCheckConfig,
  inbox: cmdInbox,
  mark: cmdMark,
  reply: cmdReply,
  ask: cmdAsk,
  notify: cmdNotify,
  watch: cmdWatch,
  schedule: cmdSchedule,
  unschedule: cmdUnschedule,
  status: cmdStatus,
  rules: cmdRules,
  'session-start': cmdSessionStart,
};

export async function main(argv) {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(USAGE);
    return cmd ? 0 : 2;
  }
  const fn = COMMANDS[cmd];
  if (!fn) {
    process.stderr.write(`gh-triage: unknown command "${cmd}"\n${USAGE}`);
    return 2;
  }
  try {
    return await fn(args);
  } catch (e) {
    process.stderr.write(`gh-triage ${cmd}: ${e.message}\n`);
    if (e instanceof UsageError) process.stderr.write(USAGE);
    return e instanceof UsageError ? 2 : 1;
  }
}

