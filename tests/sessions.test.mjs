/**
 * Session persistence boundary tests for DEC-20260808-001 (Sessions And Config).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = new URL("..", import.meta.url).pathname;

/** The command that launches the harness, run with cwd = repo root. */
function harnessCommand() {
  const raw = process.env.MINIHARNESS_BIN ?? "node dist/cli.js";
  return raw.split(/\s+/).filter(Boolean);
}

/** Spawn the harness under test; returns { status, stdout, stderr }. */
function runHarness(args, { input, cwd = REPO_ROOT, env } = {}) {
  const cmd = harnessCommand();
  const res = spawnSync(cmd[0], [...cmd.slice(1), ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: env ?? process.env,
  });
  if (res.status === null) {
    if (res.error?.code === "ENOENT") {
      throw new Error(`harness binary not found (${cmd.join(" ")} in ${cwd})`);
    }
    throw res.error ?? new Error(`harness failed to launch (${cmd.join(" ")} in ${cwd})`);
  }
  if (res.signal) {
    throw new Error(`harness was killed by signal ${res.signal}`);
  }
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

test("unwritable session dir exits 3 with empty stdout [DEC Exit Codes: 3 - session-write failure]", () => {
  const { status, stdout, stderr } = runHarness([
    "--session-dir",
    "/proc/self",
    "Reply with the single word ok.",
  ]);
  assert.equal(status, 3, `session-write failure must exit 3 (got ${status}); stderr: ${stderr}`);
  assert.equal(stdout, "", "stdout must be machine-clean and empty unless exit 0");
  const failed = JSON.parse(stderr.trim().split("\n").at(-1));
  assert.equal(failed.event, "failed");
  assert.equal(failed.exit_code, 3);
});

test("--resume rejects an unknown or unsafe session id before provider resolution", () => {
  const dir = mkdtempSync(join(tmpdir(), "miniharness-resume-invalid-"));
  for (const id of ["missing-session", "../escape"]) {
    const { status, stdout, stderr } = runHarness([
      "--session-dir",
      dir,
      "--resume",
      id,
      "correct the previous answer",
    ]);
    assert.equal(status, 2, `invalid resume id must be exit 2: ${stderr}`);
    assert.equal(stdout, "");
  }
});

test("--no-session and --resume are mutually exclusive", () => {
  const { status, stdout } = runHarness([
    "--no-session",
    "--resume",
    "session-1",
    "correction",
  ]);
  assert.equal(status, 2);
  assert.equal(stdout, "");
});
