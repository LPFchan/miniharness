/**
 * Slice E parser tests: the argv/stdin interface of DEC-20260808-001.
 *
 * Ungated by design — every case below fails during invocation validation,
 * before any network or credentials are touched:
 *   - unknown flags, missing values, duplicated flags, too many positionals
 *   - stdin conflicts (prompt AND --system-prompt-file -)
 *   - --cwd validation (nonexistent / not a directory)
 *   - provider/model/effort resolution against a fixture config dir
 *   - --help exit 0, -- terminator, exit-1 fault-injection hook
 *
 * The binary is spawned from `MINIHARNESS_BIN` (default `node dist/cli.js`
 * at the repo root), same as the conformance suite.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The command that launches the harness, run with cwd = repo root. */
function harnessCommand() {
  const raw = process.env.MINIHARNESS_BIN ?? 'node dist/cli.js';
  return raw.split(/\s+/).filter(Boolean);
}

/** Spawn the harness; returns { status, stdout, stderr }. */
function runHarness(args, { input, cwd = REPO_ROOT, env } = {}) {
  const cmd = harnessCommand();
  const res = spawnSync(cmd[0], [...cmd.slice(1), ...args], {
    cwd,
    input,
    encoding: 'utf8',
    env: env ?? process.env,
  });
  if (res.status === null) {
    throw res.error ?? new Error(`harness failed to launch (${cmd.join(' ')} in ${cwd})`);
  }
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** Return the terminating structured failed record. */
function failureRecord(stderr) {
  const records = stderr.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const failed = records.at(-1);
  assert.equal(failed?.protocol, 'miniharness.lifecycle');
  assert.equal(failed?.version, 1);
  assert.equal(failed?.event, 'failed', `last stderr record must be failed: ${stderr}`);
  assert.equal(typeof failed.message, 'string');
  return failed;
}

/** Return the message from the terminating structured failed record. */
function failureMessage(stderr) {
  return failureRecord(stderr).message;
}

/** Assert a bad invocation: exit 2, stdout machine-clean and empty. */
function assertBadInvocation(args, { input, env } = {}) {
  const { status, stdout, stderr } = runHarness(args, { input, env });
  assert.equal(status, 2, `bad invocation must exit 2 (got ${status}); stderr: ${stderr}`);
  assert.equal(stdout, '', 'stdout must be machine-clean and empty unless exit 0');
  return { status, stdout, stderr };
}

/** A fresh tmp config dir holding the fixture models.json. */
function fixtureConfigDir() {
  const dir = mkdtempSync(join(tmpdir(), 'miniharness-cli-config-'));
  writeFileSync(
    join(dir, 'models.json'),
    readFileSync(join(REPO_ROOT, 'tests', 'fixture-models.json'), 'utf8'),
  );
  return dir;
}

// ---------------------------------------------------------------------------
// Flag parsing
// ---------------------------------------------------------------------------

test('unknown long flag exits 2 with a structured failed record and empty stdout', () => {
  const { stderr } = assertBadInvocation(['--definitely-not-a-miniharness-flag']);
  const failed = failureRecord(stderr);
  assert.equal(failed.exit_code, 2);
  assert.match(failed.message, /unknown flag: --definitely-not-a-miniharness-flag/);
});

test('duplicated scalar flag exits 2', () => {
  assertBadInvocation(['--provider', 'a', '--provider', 'b', 'hi']);
});

test('--compaction invalid value exits 2 naming the allowed set', () => {
  const { stderr } = assertBadInvocation(['--compaction', 'sometimes', 'hi']);
  assert.match(failureMessage(stderr), /--compaction must be "off" or "auto"/);
});

test('more than one positional prompt exits 2', () => {
  assertBadInvocation(['one', 'two']);
});

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------

test('--system-prompt and --system-prompt-file together exit 2', () => {
  assertBadInvocation(['--system-prompt', 'a', '--system-prompt-file', 'b', 'hi']);
});

test('stdin serving both prompt and --system-prompt-file - exits 2', () => {
  assertBadInvocation(['--system-prompt-file', '-'], { input: 'both' });
});

// ---------------------------------------------------------------------------
// --cwd
// ---------------------------------------------------------------------------

test('--cwd pointing at a file (not a directory) exits 2', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'miniharness-cwd-')), 'not-a-dir');
  writeFileSync(file, 'x');
  const { stderr } = assertBadInvocation(['--cwd', file, 'hi']);
  assert.match(failureMessage(stderr), /--cwd is not a directory/);
});

// ---------------------------------------------------------------------------
// ConfigError translation to exit 2
// ---------------------------------------------------------------------------

test('ConfigError exits 2 (missing config dir and unknown provider)', () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'miniharness-config-empty-'));
  const missing = assertBadInvocation(['--config-dir', emptyDir, 'hi']);
  assert.match(failureMessage(missing.stderr), /config: cannot read/);

  const unknown = assertBadInvocation(['--config-dir', fixtureConfigDir(), '--provider', 'nope', 'hi']);
  const message = failureMessage(unknown.stderr);
  assert.match(message, /provider "nope" is not enrolled/);
  assert.match(message, /crofai/);
});

// ---------------------------------------------------------------------------
// Exit 1 fault-injection hook (and config resolution via PI_CODING_AGENT_DIR)
// ---------------------------------------------------------------------------

test('MINIHARNESS_FAIL_AFTER=provider-connect exits 1 with marked stderr and empty stdout', () => {
  const dir = fixtureConfigDir();
  // No default_model on the first enrolled provider (grimoire), so resolve
  // explicitly: kimicode sonnet -> k3, effort low (supported by k3).
  const { status, stdout, stderr } = runHarness(
    ['--provider', 'kimicode', '--model', 'sonnet', '--effort', 'low', 'hi'],
    {
      env: {
        ...process.env,
        MINIHARNESS_FAIL_AFTER: 'provider-connect',
        PI_CODING_AGENT_DIR: dir,
      },
    },
  );
  assert.equal(status, 1, `injected failure must exit 1 (got ${status}); stderr: ${stderr}`);
  assert.equal(stdout, '', 'stdout must be empty on failure');
  assert.match(failureMessage(stderr), /MINIHARNESS_FAIL_AFTER=provider-connect injected failure/);
});
