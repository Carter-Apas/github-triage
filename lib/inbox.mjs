// The arc inbox: the comments a team has left on the issues of the running arc
// (those with the config's inbox label, arc:current by default) that the agent
// has not yet marked read. The plugin's monitor runs "gh-triage watch" for
// the whole session and hands the agent each new one; "unread 0" from
// "gh-triage inbox" is its check before handing the arc over.
//
// Everything posts from the machine's own GitHub account, so the author cannot
// tell an agent's comment from a person's. Agent comments end with the config's
// hidden marker instead, and a 👀 from the machine's account, added after the
// comment's last edit, means "read".

import { trusted, isPullRequest } from './triage.mjs';

/**
 * @typedef {{login(): Promise<string>, issuesLabelled(label: string): Promise<import('./triage.mjs').Issue[]>,
 *   comments(n: number): Promise<import('./triage.mjs').Comment[]>,
 *   reactions(commentId: number, content: string): Promise<{id: number, login: string, createdAt: string}[]>,
 *   addReaction(commentId: number, content: string): Promise<void>,
 *   deleteReaction(commentId: number, reactionId: number): Promise<void>,
 *   comment(n: number, body: string): Promise<void>}} InboxGitHub
 */

function inboxConfig(config) {
  if (!config.inbox) throw new Error('this repository has no "inbox" in .github/triage/config.json, so arcs are not steered from issues');
  return config.inbox;
}

export const fromAgent = (body, config) => (body ?? '').includes(config.agentMarker);

/** A comment's first non-empty line, cut to 100 characters. */
export function firstLine(body) {
  for (let l of (body ?? '').split('\n')) {
    l = l.trim();
    if (!l) continue;
    const chars = [...l];
    return chars.length > 100 ? `${chars.slice(0, 100).join('')}…` : l;
  }
  return '';
}

/** A comment's identity until its next edit. */
const version = (c) => `${c.id}@${c.updated_at}`;

/**
 * The arc's issues, open or closed, and every comment on them by a team member
 * that is not an agent's own and has no 👀 from the machine's account since its
 * last edit. known, when given, remembers the comments found read, so a caller
 * that asks again and again does not fetch their reactions each time.
 * @param {InboxGitHub} gh
 * @param {Set<string>} [known]
 */
export async function unreadComments(gh, config, known = new Set()) {
  const { label } = inboxConfig(config);
  const login = await gh.login();
  const issues = (await gh.issuesLabelled(label)).filter((is) => !isPullRequest(is));
  const unread = [];
  let ignored = 0;
  for (const is of issues) {
    for (const c of await gh.comments(is.number)) {
      if (fromAgent(c.body, config)) continue;
      if (!trusted(c.author_association)) {
        ignored++;
        continue;
      }
      if (known.has(version(c))) continue;
      let edited = false;
      if ((c.reactions?.eyes ?? 0) > 0) {
        const mine = (await gh.reactions(c.id, 'eyes')).find((r) => r.login === login);
        if (mine && Date.parse(mine.createdAt) >= Date.parse(c.updated_at)) {
          known.add(version(c));
          continue;
        }
        edited = Boolean(mine);
      }
      unread.push({ issue: is.number, id: c.id, by: c.user.login, edited, url: c.html_url, body: c.body, version: version(c) });
    }
  }
  return { label, issues, unread, ignored };
}

/**
 * Prints the arc's issues, then each unread comment. No labelled issue is an
 * error, so an arc whose issues were never labelled cannot pass the handover
 * check as "unread 0".
 * @param {InboxGitHub} gh
 * @returns {Promise<number>} the unread count
 */
export async function inbox(gh, config, out) {
  const { label, issues, unread, ignored } = await unreadComments(gh, config);
  if (!issues.length) throw new Error(`no issue is labelled ${label}: no arc is running, or its issues are not labelled yet`);
  out(`${label} issues: ${issues.map((is) => `#${is.number}${is.state === 'closed' ? ' (closed)' : ''}`).join(' ')}`);
  for (const c of unread) {
    out(`#${c.issue} comment ${c.id} by ${c.by}${c.edited ? ' (edited since read)' : ''} ${c.url}`);
    out(`  ${firstLine(c.body)}`);
  }
  if (ignored) out(`ignored ${ignored} (not by a member or collaborator)`);
  out(`unread ${unread.length}`);
  return unread.length;
}

/**
 * One check of the watch: the line to hand the agent for the unread comments
 * it has not been told of yet, or '' when there is none. told remembers what
 * was announced, so a comment is announced once, and again only after an edit.
 * It is one line however many comments, because each line a monitor prints
 * wakes the agent.
 * @param {InboxGitHub} gh
 * @param {{told: Set<string>, known: Set<string>}} memory
 */
export async function watchOnce(gh, config, memory) {
  if (!config.inbox) return '';
  const { label, unread } = await unreadComments(gh, config, memory.known);
  const fresh = unread.filter((c) => !memory.told.has(c.version));
  if (!fresh.length) return '';
  for (const c of fresh) memory.told.add(c.version);
  const items = fresh.map((c) => `#${c.issue} comment ${c.id} by ${c.by}${c.edited ? ' (edited)' : ''}: ${JSON.stringify(firstLine(c.body))}`);
  const n = fresh.length === 1 ? '1 new team comment' : `${fresh.length} new team comments`;
  return `github-triage: ${n} on the running arc's ${label} issues. ${items.join('; ')}. Finish the edit you are in, then handle ${fresh.length === 1 ? 'it' : 'each'} by the github-triage:arc-inbox skill.`;
}

/**
 * Marks a comment read (👀) or done (👀 and 🚀). A 👀 older than the
 * comment's last edit is replaced, so the comment stops showing as edited.
 */
export async function mark(gh, commentId, what) {
  if (!['read', 'done'].includes(what)) throw new Error('mark takes "read" or "done"');
  const login = await gh.login();
  for (const r of (await gh.reactions(commentId, 'eyes')).filter((r) => r.login === login)) {
    await gh.deleteReaction(commentId, r.id);
  }
  await gh.addReaction(commentId, 'eyes');
  if (what === 'done') await gh.addReaction(commentId, 'rocket');
}

/** Posts an agent reply: "Agent:" first, the hidden marker last. */
export function replyBody(text, config) {
  const t = text.trim();
  if (!t) throw new Error('the reply is empty');
  if (t.includes(config.agentMarker)) throw new Error('write the reply without the marker; it is added for you');
  return `${/^Agent:/.test(t) ? t : `Agent: ${t}`}\n\n${config.agentMarker}`;
}
