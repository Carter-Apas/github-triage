import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnswer, answerSchema, answerInstructions, checkText } from '../lib/answer.mjs';
import { config, good } from './helpers.mjs';

const withField = (field, value) => ({ ...good(), [field]: value });
const withLabel = (group, value) => ({ ...good(), labels: { ...good().labels, [group]: value } });

test('accepts the contract shape', () => {
  const a = parseAnswer(good(), 7, config());
  assert.equal(a.labels.kind, 'tech-debt');
  assert.deepEqual(a.labels.area, ['area:backend']);
});

test('refuses anything outside the lists', () => {
  const { area, ...noArea } = good().labels;
  const cases = {
    'p0, which only people set': withLabel('priority', 'priority:p0'),
    'a bare priority value': withLabel('priority', 'p1'),
    'an unknown area': withLabel('area', ['area:anything']),
    'a label smuggled in as an area': withLabel('area', ['arc:next']),
    'an area given as a string': withLabel('area', 'area:backend'),
    'no area': withLabel('area', []),
    'an area twice': withLabel('area', ['area:backend', 'area:backend']),
    'several kinds': withLabel('kind', ['bug', 'feature']),
    'an unknown kind': withLabel('kind', 'chore'),
    'a kind from another group': withLabel('kind', 'size:s'),
    'an unknown size': withLabel('size', 'size:xl'),
    'a missing group': { ...good(), labels: noArea },
    'an extra group': withLabel('arc', 'arc:next'),
    'a string where a bool belongs': withField('unsure', 'no'),
    "another issue's number": withField('issue', 8),
    'the number as a string': withField('issue', '7'),
    'an extra field': { ...good(), extra: ['arc:next'] },
    'a missing field': (({ suggest, ...rest }) => rest)(good()),
    'a mention in the reason': withField('reason', 'Ask @someone about it.'),
    'a link in the suggestion': withField('suggest', 'see https://example.invalid'),
    'a markdown link': withField('suggest', 'see [this](x)'),
    'a bare www address': withField('suggest', 'see www.example.invalid'),
    'an HTML link': withField('reason', '<a href=x>here</a>'),
    'a scheme-less link': withField('suggest', 'see //example.invalid/x'),
    'two lines': withField('reason', 'one\ntwo'),
    'an empty reason': withField('reason', ' '),
    'a reason too long': withField('reason', 'x'.repeat(201)),
    'not an object': 'tech-debt',
    'an array': [good()],
    'null': null,
    'labels as an array': withField('labels', ['bug']),
  };
  for (const [name, value] of Object.entries(cases)) {
    assert.throws(() => parseAnswer(value, 7, config()), undefined, `${name}: accepted`);
  }
});

test('a reason of exactly the limit passes, counted in characters', () => {
  assert.equal(checkText('é'.repeat(200)), '');
  assert.notEqual(checkText('é'.repeat(201)), '');
});

test('the schema holds every group to its labels and never offers a reserved one', () => {
  const s = answerSchema(config());
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.properties.labels.required, ['kind', 'area', 'priority', 'size']);
  assert.deepEqual(s.properties.labels.properties.priority.enum, ['priority:p1', 'priority:p2', 'priority:p3']);
  assert.equal(s.properties.labels.properties.area.type, 'array');
  assert.equal(s.properties.labels.properties.area.minItems, 1);
  assert.ok(!JSON.stringify(s).includes('priority:p0'));
});

test('the instructions name every allowed label and forbid the reserved one', () => {
  const text = answerInstructions(config());
  for (const l of ['bug', 'area:security', 'size:l']) assert.ok(text.includes(`\`${l}\``), l);
  assert.match(text, /Never choose `priority:p0`/);
  assert.match(text, /an array of one or more of `area:backend`/);
});
