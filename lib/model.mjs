// The model, through `claude -p` on the machine's own sign-in (a subscription
// works; no API key is needed). Each call runs with no tools, no settings files
// (so no hooks or plugins), no MCP servers and no skills or slash commands, from
// an empty directory, so the rubric and the issue are all it reads. The answer is
// held to a JSON Schema, and the caller checks it again.

import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class ModelError extends Error {}

export function claudeArgs({ model, systemFile, schema }) {
  return [
    '-p',
    '--model', model,
    '--tools', '',
    '--disallowedTools', 'mcp__*',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--system-prompt-file', systemFile,
    '--output-format', 'json',
    '--json-schema', JSON.stringify(schema),
  ];
}

/**
 * Reads `claude -p --output-format json` output. An API or sign-in failure is
 * an outage (ModelError). A finished run with no structured answer is the
 * model's failure to answer, returned as undefined, so the caller counts it as a
 * refusal of that issue.
 */
export function readResult(stdout) {
  let r;
  try {
    r = JSON.parse(stdout);
  } catch {
    throw new ModelError(`claude printed no JSON result: ${stdout.slice(0, 200)}`);
  }
  const detail = String(r.result ?? '').slice(0, 200);
  if (r.api_error_status) throw new ModelError(`claude API error ${r.api_error_status}: ${detail}`);
  // The model kept failing the schema: that is about this issue, not an outage.
  if (String(r.subtype ?? '').includes('structured_output')) return undefined;
  if (r.is_error) throw new ModelError(`claude failed (${r.subtype ?? 'error'}): ${detail}`);
  return r.structured_output ?? undefined;
}

export class ClaudeCli {
  constructor({ bin = 'claude', model, timeoutMs = 3 * 60 * 1000 }) {
    this.bin = bin;
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  async ask(system, prompt, schema) {
    const dir = await mkdtemp(join(tmpdir(), 'gh-triage-'));
    try {
      const systemFile = join(dir, 'system.md');
      await writeFile(systemFile, system, { mode: 0o600 });
      const work = join(dir, 'empty');
      await mkdir(work, { mode: 0o700 });
      const { code, out, err } = await this.#run(claudeArgs({ model: this.model, systemFile, schema }), prompt, work);
      // Read the result first: claude may exit non-zero on a run whose JSON
      // still says what happened, such as running out of schema retries.
      try {
        return readResult(out);
      } catch (e) {
        if (code === 0) throw e;
        throw new ModelError(`claude exited ${code}: ${(err || out).trim().slice(0, 300)}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  #run(args, input, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new ModelError(`claude did not answer within ${this.timeoutMs / 1000}s`));
      }, this.timeoutMs);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new ModelError(`starting ${this.bin}: ${e.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
      // claude may exit before reading the whole prompt; its exit says why.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }
}
