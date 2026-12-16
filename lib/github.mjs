// GitHub through the `gh` CLI and the machine's own sign-in. REST only: older
// gh versions fail some `gh issue` commands on the retired Projects (classic) API.

import { execFile } from 'node:child_process';

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function checkRepo(repo) {
  const ok = REPO.test(repo ?? '') && !repo.split('/').some((part) => /^\.+$/.test(part));
  if (!ok) throw new Error(`repository ${JSON.stringify(repo)}: give it as OWNER/NAME`);
}

/** Runs gh, resolving to stdout. stdin, when given, is sent as JSON. */
export function runGh(args, { input, bin = 'gh' } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const what = args.find((a) => a.startsWith('repos/') || a === 'user') ?? args.join(' ');
        reject(new Error(`gh ${args[0]} ${what}: ${(stderr || err.message).trim()}`));
      } else resolve(stdout);
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {}); // an early exit is reported by the callback
      child.stdin.end(JSON.stringify(input));
    }
  });
}

/**
 * Splits `gh api --paginate` output, which prints one JSON array per page with
 * nothing between them, into one array.
 */
export function joinPages(text) {
  const all = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        const page = JSON.parse(text.slice(start, i + 1));
        if (!Array.isArray(page)) throw new Error('gh api page is not an array');
        all.push(...page);
      }
    }
  }
  if (depth !== 0) throw new Error('gh api output is cut short');
  return all;
}

export class GhRepo {
  constructor(repo, { run = runGh } = {}) {
    checkRepo(repo);
    this.repo = repo;
    this.run = run;
  }

  async get(path) {
    return JSON.parse(await this.run(['api', `repos/${this.repo}/${path}`]));
  }

  async list(path) {
    const sep = path.includes('?') ? '&' : '?';
    return joinPages(await this.run(['api', '--paginate', `repos/${this.repo}/${path}${sep}per_page=100`]));
  }

  async send(method, path, input) {
    const args = ['api', '-X', method, `repos/${this.repo}/${path}`];
    if (input !== undefined) args.push('--input', '-');
    return this.run(args, { input });
  }

  /** A file's text on the default branch, or null when it does not exist. */
  async readFile(path) {
    try {
      const f = await this.get(`contents/${path}`);
      if (f.type !== 'file' || f.encoding !== 'base64') throw new Error(`${path} is not a file`);
      return Buffer.from(f.content, 'base64').toString('utf8');
    } catch (e) {
      if (/HTTP 404|Not Found/.test(e.message)) return null;
      throw e;
    }
  }

  openIssues() {
    return this.list('issues?state=open');
  }

  issuesLabelled(label) {
    return this.list(`issues?state=all&labels=${encodeURIComponent(label)}`);
  }

  comments(n) {
    return this.list(`issues/${n}/comments`);
  }

  async labels(n) {
    return (await this.list(`issues/${n}/labels`)).map((l) => l.name);
  }

  async addLabels(n, labels) {
    await this.send('POST', `issues/${n}/labels`, { labels });
  }

  /** Posts a comment, and resolves to it as GitHub returned it ({} when it returned none). */
  async comment(n, body) {
    const out = await this.send('POST', `issues/${n}/comments`, { body });
    try {
      const c = JSON.parse(out);
      return c !== null && typeof c === 'object' ? c : {};
    } catch {
      return {};
    }
  }

  issue(n) {
    return this.get(`issues/${n}`);
  }

  async repoLabels() {
    return (await this.list('labels')).map((l) => l.name);
  }

  async createLabel(name) {
    await this.send('POST', 'labels', { name });
  }

  async login() {
    if (!this._login) {
      const u = JSON.parse(await this.run(['api', 'user']));
      if (!u.login) throw new Error('gh api user returned no login');
      this._login = u.login;
    }
    return this._login;
  }

  async reactions(commentId, content) {
    const rs = await this.list(`issues/comments/${commentId}/reactions?content=${encodeURIComponent(content)}`);
    return rs.map((r) => ({ id: r.id, login: r.user?.login ?? '', createdAt: r.created_at }));
  }

  async addReaction(commentId, content) {
    await this.send('POST', `issues/comments/${commentId}/reactions`, { content });
  }

  async deleteReaction(commentId, reactionId) {
    await this.send('DELETE', `issues/comments/${commentId}/reactions/${reactionId}`);
  }
}

/** The repository of the current directory, as OWNER/NAME. */
export async function currentRepo(run = runGh) {
  const out = await run(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  const repo = out.trim();
  checkRepo(repo);
  return repo;
}
