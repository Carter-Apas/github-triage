import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateConfig, parseConfig, allLabels, TOP_KEYS, GROUP_KEYS, INBOX_KEYS, INBOX_IGNORED_KEYS } from '../lib/config.mjs';
import { rawConfig } from './helpers.mjs';

test('fills in defaults', () => {
  const c = validateConfig({ groups: [{ name: 'kind', labels: ['bug'] }], agentMarker: '<!-- x -->' });
  assert.equal(c.model, 'claude-sonnet-5-5');
  assert.equal(c.maxPerRun, 20);
  assert.equal(c.inbox, null);
  assert.equal(c.groups[0].multiple, false);
  assert.deepEqual(c.groups[0].reserved, []);
});

test('a config without a marker uses the default one', () => {
  const { agentMarker, ...noMarker } = rawConfig();
  assert.equal(validateConfig(noMarker).agentMarker, '<!-- github-triage-agent -->');
  assert.equal(validateConfig({ groups: [{ name: 'kind', labels: ['bug'] }] }).agentMarker, '<!-- github-triage-agent -->', 'groups alone is a whole config');
  assert.equal(validateConfig(rawConfig()).agentMarker, '<!-- test-agent -->', 'a marker that is set stands');
});

test('an inbox with no labels uses arc:current and arc:next', () => {
  const c = validateConfig({ ...rawConfig(), inbox: {} });
  assert.deepEqual(c.inbox, { label: 'arc:current', next: 'arc:next' });
  const named = validateConfig({ ...rawConfig(), inbox: { label: 'sprint:now', next: 'sprint:next' } });
  assert.deepEqual(named.inbox, { label: 'sprint:now', next: 'sprint:next' });
  for (const pickUp of [['bug', 'tech-debt'], ['chore'], 'bug', []]) {
    const old = validateConfig({ ...rawConfig(), inbox: { next: 'sprint:next', pickUp } });
    assert.deepEqual(old.inbox, { label: 'arc:current', next: 'sprint:next' }, 'an old pickUp is ignored');
  }
});

test('refuses configs that would weaken or confuse the contract', () => {
  const g = (over) => ({ ...rawConfig(), groups: [{ name: 'kind', labels: ['bug'], ...over }] });
  const cases = {
    'a misspelt field': { ...rawConfig(), maxperrun: 5 },
    'a misspelt group field': g({ mutliple: true }),
    'no groups': { ...rawConfig(), groups: [] },
    'a group with no labels': g({ labels: [] }),
    'a label twice in a group': g({ labels: ['bug', 'bug'] }),
    'a label twice, in two cases': g({ labels: ['bug', 'Bug'] }),
    'a reserved label differing only in case': g({ reserved: ['BUG'] }),
    'a label in two groups': { ...rawConfig(), groups: [{ name: 'a', labels: ['x'] }, { name: 'b', labels: ['x'] }] },
    'a reserved label that is also allowed': g({ reserved: ['bug'] }),
    'two groups with one name': { ...rawConfig(), groups: [{ name: 'a', labels: ['x'] }, { name: 'a', labels: ['y'] }] },
    'a group named like an answer field': g({ name: 'reason' }),
    'a group name with capitals': g({ name: 'Kind' }),
    'a label with a comma': g({ labels: ['a,b'] }),
    'a label with spaces around it': g({ labels: [' bug'] }),
    'multiple as a string': g({ multiple: 'yes' }),
    'the unsure label inside a group': { ...rawConfig(), unsureLabel: 'bug' },
    'a marker that GitHub would show': { ...rawConfig(), agentMarker: 'agent' },
    'a marker that closes early': { ...rawConfig(), agentMarker: '<!-- a --> b -->' },
    'maxPerRun of 0': { ...rawConfig(), maxPerRun: 0 },
    'an empty inbox label': { ...rawConfig(), inbox: { label: '' } },
    'an inbox label that is a triage label': { ...rawConfig(), inbox: { label: 'Bug' } },
    'an inbox label that is the unsure label': { ...rawConfig(), inbox: { label: 'triage:unsure' } },
    'the old prefix field': { ...rawConfig(), inbox: { labelPrefix: 'arc:' } },
    'an empty next label': { ...rawConfig(), inbox: { next: '' } },
    'a next label that is a triage label': { ...rawConfig(), inbox: { next: 'size:s' } },
    'a next label that is the unsure label': { ...rawConfig(), inbox: { next: 'triage:unsure' } },
    'a next label that is the running label': { ...rawConfig(), inbox: { label: 'arc:now', next: 'ARC:NOW' } },
    'an array': [],
  };
  for (const [name, raw] of Object.entries(cases)) {
    assert.throws(() => validateConfig(raw), /config\.json/, `${name}: accepted`);
  }
});

test('parseConfig names the file when the JSON is broken', () => {
  assert.throws(() => parseConfig('{'), /\.github\/triage\/config\.json: is not valid JSON/);
});

test('allLabels lists every label the repository needs', () => {
  const labels = allLabels(validateConfig(rawConfig()));
  assert.ok(labels.includes('priority:p0'));
  assert.ok(labels.includes('triage:unsure'));
  assert.ok(labels.includes('arc:current'));
  assert.ok(labels.includes('arc:next'));
  assert.equal(labels.length, 3 + 3 + 4 + 3 + 1 + 2);
});

test('the shipped JSON Schema names the same fields the code accepts', async () => {
  const schema = JSON.parse(await readFile(new URL('../schema/config.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(schema.properties).sort(), [...TOP_KEYS].sort());
  assert.deepEqual(Object.keys(schema.properties.groups.items.properties).sort(), [...GROUP_KEYS].sort());
  assert.deepEqual(Object.keys(schema.properties.inbox.properties).sort(), [...INBOX_KEYS, ...INBOX_IGNORED_KEYS].sort());
});

test('the template config is valid', async () => {
  const text = await readFile(new URL('../templates/config.json', import.meta.url), 'utf8');
  assert.doesNotThrow(() => parseConfig(text));
});
