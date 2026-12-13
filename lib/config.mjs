// The per-repository triage config: which label groups an issue needs, which
// labels each group allows, and the few settings around them. It lives in the
// target repository at .github/triage/config.json, beside the rubric.

export const CONFIG_DIR = '.github/triage';
export const CONFIG_FILE = `${CONFIG_DIR}/config.json`;
export const RUBRIC_FILE = `${CONFIG_DIR}/rubric.md`;

/** Longest reason or suggestion the triager will post. */
export const MAX_TEXT = 200;

const DEFAULTS = {
  unsureLabel: '',
  skipLabels: [],
  agentMarker: '<!-- github-triage-agent -->',
  model: 'claude-sonnet-5-5',
  maxPerRun: 20,
  inbox: null,
};

export const TOP_KEYS = ['$schema', 'groups', 'unsureLabel', 'skipLabels', 'agentMarker', 'model', 'maxPerRun', 'inbox'];
export const GROUP_KEYS = ['name', 'description', 'labels', 'multiple', 'reserved'];
export const INBOX_KEYS = ['label', 'next', 'pickUp'];
const GROUP_NAME = /^[a-z][a-z0-9_]*$/;
const MARKER = /^<!-- [A-Za-z0-9][A-Za-z0-9 _.:-]* -->$/;
const RESERVED_NAMES = ['issue', 'unsure', 'reason', 'suggest'];

/**
 * @typedef {{name: string, description: string, labels: string[], multiple: boolean, reserved: string[]}} Group
 * @typedef {{groups: Group[], unsureLabel: string, skipLabels: string[], agentMarker: string,
 *   model: string, maxPerRun: number, inbox: {label: string, next: string, pickUp: string[]} | null}} Config
 */

export class ConfigError extends Error {}

function fail(msg) {
  throw new ConfigError(`${CONFIG_FILE}: ${msg}`);
}

function onlyKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail(`${where} has unknown field "${k}" (allowed: ${allowed.join(', ')})`);
  }
}

function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function labelList(v, where, { empty = false } = {}) {
  if (!Array.isArray(v) || (!empty && v.length === 0)) {
    fail(`${where} must be ${empty ? 'an' : 'a non-empty'} array of label names`);
  }
  const seen = new Set();
  for (const l of v) {
    if (typeof l !== 'string' || l.trim() !== l || l === '' || l.length > 50 || /[,\n\r]/.test(l)) {
      fail(`${where} has an invalid label name ${JSON.stringify(l)}`);
    }
    if (seen.has(l.toLowerCase())) fail(`${where} lists "${l}" twice (GitHub label names ignore case)`);
    seen.add(l.toLowerCase());
  }
  return [...v];
}

/**
 * Checks a parsed config and fills in defaults. Unknown fields are refused, so a
 * misspelt setting cannot pass unnoticed.
 * @returns {Config}
 */
export function validateConfig(raw) {
  if (!isObject(raw)) fail('must be a JSON object');
  onlyKeys(raw, TOP_KEYS, 'the config');
  const c = { ...DEFAULTS, ...raw };
  delete c.$schema;

  if (!Array.isArray(c.groups) || c.groups.length === 0) fail('"groups" must list at least one label group');
  const owner = new Map(); // label -> group name, across every group
  c.groups = c.groups.map((g, i) => {
    const where = `groups[${i}]`;
    if (!isObject(g)) fail(`${where} must be an object`);
    onlyKeys(g, GROUP_KEYS, where);
    if (typeof g.name !== 'string' || !GROUP_NAME.test(g.name)) {
      fail(`${where}.name must be lower-case letters, digits and underscores, starting with a letter`);
    }
    if (RESERVED_NAMES.includes(g.name)) fail(`${where}.name may not be ${RESERVED_NAMES.join(', ')}`);
    const group = {
      name: g.name,
      description: g.description ?? '',
      labels: labelList(g.labels, `${where}.labels`),
      multiple: g.multiple ?? false,
      reserved: labelList(g.reserved ?? [], `${where}.reserved`, { empty: true }),
    };
    if (typeof group.description !== 'string') fail(`${where}.description must be a string`);
    if (typeof group.multiple !== 'boolean') fail(`${where}.multiple must be true or false`);
    for (const l of [...group.labels, ...group.reserved]) {
      const key = l.toLowerCase();
      if (owner.has(key)) fail(`label "${l}" is in both "${owner.get(key)}" and "${group.name}" (GitHub label names ignore case)`);
      owner.set(key, group.name);
    }
    return group;
  });
  const names = c.groups.map((g) => g.name);
  if (new Set(names).size !== names.length) fail('two groups share a name');

  if (typeof c.unsureLabel !== 'string') fail('"unsureLabel" must be a string ("" for none)');
  if (c.unsureLabel && owner.has(c.unsureLabel.toLowerCase())) fail(`"unsureLabel" "${c.unsureLabel}" is also in a group`);
  c.skipLabels = labelList(c.skipLabels, '"skipLabels"', { empty: true });
  if (typeof c.agentMarker !== 'string' || !MARKER.test(c.agentMarker)) {
    fail('"agentMarker" must be an HTML comment such as "<!-- my-repo-agent -->", or left out');
  }
  if (typeof c.model !== 'string' || c.model === '') fail('"model" must be a model name');
  if (!Number.isInteger(c.maxPerRun) || c.maxPerRun < 1 || c.maxPerRun > 100) {
    fail('"maxPerRun" must be a whole number from 1 to 100');
  }
  if (c.inbox !== null) {
    if (!isObject(c.inbox)) fail('"inbox" must be an object, or left out');
    onlyKeys(c.inbox, INBOX_KEYS, '"inbox"');
    const label = labelList([c.inbox.label ?? 'arc:current'], '"inbox.label"')[0];
    if (owner.has(label.toLowerCase()) || label.toLowerCase() === c.unsureLabel.toLowerCase()) {
      fail(`"inbox.label" "${label}" is also a triage label`);
    }
    const next = labelList([c.inbox.next ?? 'arc:next'], '"inbox.next"')[0];
    if (owner.has(next.toLowerCase()) || next.toLowerCase() === c.unsureLabel.toLowerCase()) {
      fail(`"inbox.next" "${next}" is also a triage label`);
    }
    if (next.toLowerCase() === label.toLowerCase()) fail('"inbox.next" must differ from "inbox.label"');
    const pickUp = labelList(c.inbox.pickUp ?? [], '"inbox.pickUp"', { empty: true });
    for (const l of pickUp) {
      if (!owner.has(l.toLowerCase())) fail(`"inbox.pickUp" label "${l}" is not in any group`);
    }
    c.inbox = { label, next, pickUp };
  }
  return /** @type {Config} */ (c);
}

/** Parses config text, naming the file in any error. */
export function parseConfig(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    fail(`is not valid JSON: ${e.message}`);
  }
  return validateConfig(raw);
}

/** Every label the config names, for checking they exist on GitHub. */
export function allLabels(config) {
  const out = config.groups.flatMap((g) => [...g.labels, ...g.reserved]);
  if (config.unsureLabel) out.push(config.unsureLabel);
  if (config.inbox) out.push(config.inbox.label, config.inbox.next);
  return out;
}
