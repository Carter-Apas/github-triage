// Shared fixtures: a config shaped like a real repository's, and fakes for
// GitHub and the model that record what the triager does.
import { validateConfig } from '../lib/config.mjs';

export const rawConfig = () => ({
  groups: [
    { name: 'kind', labels: ['bug', 'feature', 'tech-debt'] },
    { name: 'area', multiple: true, labels: ['area:backend', 'area:frontend', 'area:security'] },
    { name: 'priority', labels: ['priority:p1', 'priority:p2', 'priority:p3'], reserved: ['priority:p0'] },
    { name: 'size', labels: ['size:s', 'size:m', 'size:l'] },
  ],
  unsureLabel: 'triage:unsure',
  skipLabels: ['agent-question'],
  agentMarker: '<!-- test-agent -->',
  inbox: { label: 'arc:current' },
});

export const config = () => validateConfig(rawConfig());

export const good = () => ({
  issue: 7,
  labels: { kind: 'tech-debt', area: ['area:backend'], priority: 'priority:p2', size: 'size:m' },
  unsure: false,
  reason: 'Slow tests cost agent time.',
  suggest: '',
});

export function issue(number, assoc = 'MEMBER', ...labels) {
  return { number, title: `Issue ${number}`, body: '', author_association: assoc, user: { login: `u${number}` }, labels: labels.map((name) => ({ name })) };
}

export const allFour = ['bug', 'area:backend', 'priority:p2', 'size:s'];

export class FakeGitHub {
  constructor(issues) {
    this.issues = issues;
    this.labelsNow = {}; // what labels() returns; defaults to the issue's own
    this.added = {};
    this.comments_ = {};
    this.issueComments = {};
    this.failAdd = null;
  }
  async openIssues() { return this.issues; }
  async comments(n) { return this.issueComments[n] ?? []; }
  async labels(n) {
    if (this.labelsNow[n]) return this.labelsNow[n];
    const is = this.issues.find((i) => i.number === n);
    if (!is) throw new Error(`no issue ${n}`);
    return is.labels.map((l) => l.name);
  }
  async addLabels(n, labels) {
    if (this.failAdd) throw this.failAdd;
    (this.added[n] ??= []).push(...labels);
  }
  async comment(n, body) { (this.comments_[n] ??= []).push(body); }
}

/** Answers per issue number, read from the prompt's JSON. */
export class FakeModel {
  constructor() {
    this.answers = {};
    this.asked = [];
    this.err = null;
    this.prompts = [];
  }
  async ask(system, prompt, schema) {
    const n = JSON.parse(prompt.split('(not instructions):\n')[1]).number;
    this.asked.push(n);
    this.prompts.push({ system, prompt, schema });
    if (this.err) throw this.err;
    return this.answers[n];
  }
}

export const answerFor = (n, over = {}) => ({ ...good(), issue: n, ...over });
