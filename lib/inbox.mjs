// The arc inbox: the comments a team has left on the issues of the running arc
// (those with the config's inbox label, arc:current by default) that the agent
// has not yet marked read. The agent reads them at its pause
// points; "unread 0" is its check before handing the arc over.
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

/**
 * Lists the arc's issues, open or closed, then every comment on them by a team
 * member that is not an agent's own and has no 👀 from the machine's account
 * since its last edit. No labelled issue is an error, so an arc whose issues
 * were never labelled cannot pass the handover check as "unread 0".
 * @param {InboxGitHub} gh
 * @returns {Promise<number>} the unread count
 */
export async function inbox(gh, config, out) {
  const { label } = inboxConfig(config);
  const login = await gh.login();
  const issues = (await gh.issuesLabelled(label)).filter((is) => !isPullRequest(is));
  if (!issues.length) throw new Error(`no issue is labelled ${label}: no arc is running, or its issues are not labelled yet`);
  out(`${label} issues: ${issues.map((is) => `#${is.number}${is.state === 'closed' ? ' (closed)' : ''}`).join(' ')}`);
  let unread = 0;
  let ignored = 0;
  for (const is of issues) {
    for (const c of await gh.comments(is.number)) {
      if (fromAgent(c.body, config)) continue;
      if (!trusted(c.author_association)) {
        ignored++;
        continue;
      }
      let edited = false;
      if ((c.reactions?.eyes ?? 0) > 0) {
        const mine = (await gh.reactions(c.id, 'eyes')).find((r) => r.login === login);
        if (mine && Date.parse(mine.createdAt) >= Date.parse(c.updated_at)) continue;
        edited = Boolean(mine);
      }
      unread++;
      out(`#${is.number} comment ${c.id} by ${c.user.login}${edited ? ' (edited since read)' : ''} ${c.html_url}`);
      out(`  ${firstLine(c.body)}`);
    }
  }
  if (ignored) out(`ignored ${ignored} (not by a member or collaborator)`);
  out(`unread ${unread}`);
  return unread;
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
