import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinPages, GhRepo, checkRepo } from '../lib/github.mjs';
import { readResult, claudeArgs, ClaudeCli, ModelError } from '../lib/model.mjs';

test('joinPages joins every page, whatever is inside the strings', () => {
  const got = joinPages('[{"name":"a"}][{"name":"b]["},{"name":"c\\"]"}]\n');
  assert.deepEqual(got.map((l) => l.name), ['a', 'b][', 'c"]']);
  assert.deepEqual(joinPages(''), []);
  assert.throws(() => joinPages('[{"name":"a"}'), /cut short/);
});

test('checkRepo', () => {
  checkRepo('o/r');
  for (const bad of ['o', 'o/r/x', 'o/r?x=1', '../r', '', undefined]) {
    assert.throws(() => checkRepo(bad), /OWNER\/NAME/, String(bad));
  }
});

test('GhRepo sends paginated, REST-only gh api calls', async () => {
  const calls = [];
  const gh = new GhRepo('o/r', {
    run: async (args, opts) => {
      calls.push({ args, input: opts?.input });
      if (args.includes('--paginate')) return '[{"name":"bug"}][{"name":"size:s"}]';
      if (args.at(-1).startsWith('repos/o/r/contents/')) throw new Error('gh api repos/o/r/contents/x: HTTP 404: Not Found');
      return '{}';
    },
  });
  assert.deepEqual(await gh.labels(7), ['bug', 'size:s']);
  assert.deepEqual(calls[0].args, ['api', '--paginate', 'repos/o/r/issues/7/labels?per_page=100']);
  await gh.addLabels(7, ['bug']);
  assert.deepEqual(calls[1], { args: ['api', '-X', 'POST', 'repos/o/r/issues/7/labels', '--input', '-'], input: { labels: ['bug'] } });
  await gh.issuesLabelled('arc:x y');
  assert.equal(calls[2].args.at(-1), 'repos/o/r/issues?state=all&labels=arc%3Ax%20y&per_page=100');
  assert.equal(await gh.readFile('.github/triage/config.json'), null, 'a missing file is null, not an error');
});

test('readFile decodes the default branch copy', async () => {
  const gh = new GhRepo('o/r', { run: async () => JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from('héllo').toString('base64') }) });
  assert.equal(await gh.readFile('x'), 'héllo');
});

test('claude runs with no tools, settings, MCP, skills or session', () => {
  const args = claudeArgs({ model: 'm', systemFile: '/s', schema: { type: 'object' } });
  const flag = (f) => args[args.indexOf(f) + 1];
  assert.equal(flag('--tools'), '');
  assert.equal(flag('--setting-sources'), '');
  assert.equal(flag('--disallowedTools'), 'mcp__*');
  for (const f of ['-p', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(args.includes(f), f);
  assert.equal(flag('--output-format'), 'json');
  assert.equal(flag('--json-schema'), '{"type":"object"}');
  assert.ok(!args.includes('--mcp-config'));
});

test('readResult tells an outage from a missing answer', () => {
  assert.deepEqual(readResult(JSON.stringify({ subtype: 'success', is_error: false, structured_output: { a: 1 } })), { a: 1 });
  assert.equal(readResult(JSON.stringify({ subtype: 'success', is_error: false, result: 'prose' })), undefined);
  assert.equal(readResult(JSON.stringify({ subtype: 'error_max_structured_output_retries', is_error: true })), undefined);
  assert.throws(() => readResult(JSON.stringify({ is_error: true, api_error_status: 401, result: 'signed out' })), ModelError);
  assert.throws(() => readResult(JSON.stringify({ subtype: 'error_during_execution', is_error: true })), ModelError);
  assert.throws(() => readResult('Not logged in'), ModelError);
});

test('ClaudeCli feeds the prompt on stdin from an empty folder, and fails on a bad exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fake-claude-'));
  const bin = join(dir, 'claude');
  const seen = join(dir, 'seen');
  await writeFile(bin, `#!/bin/sh
{ pwd; ls -A; cat; } > ${JSON.stringify(seen)}
[ "$FAKE_FAIL" = 1 ] && { echo boom >&2; exit 3; }
echo '{"subtype":"success","is_error":false,"structured_output":{"ok":true}}'
`);
  await chmod(bin, 0o755);
  const cli = new ClaudeCli({ bin, model: 'm' });
  assert.deepEqual(await cli.ask('SYSTEM', 'PROMPT', {}), { ok: true });
  const [cwd, ...rest] = (await readFile(seen, 'utf8')).split('\n');
  assert.match(cwd, /\/empty$/);
  assert.deepEqual(rest.filter(Boolean), ['PROMPT'], 'the folder is empty and the prompt arrives on stdin');
  process.env.FAKE_FAIL = '1';
  try {
    await assert.rejects(cli.ask('S', 'P', {}), /exited 3: boom/);
  } finally {
    delete process.env.FAKE_FAIL;
  }
});
