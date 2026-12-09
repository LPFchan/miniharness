/**
 * Slice D unit tests: models.json consumer + provider/model/effort
 * resolution. Ungated: no network, no credentials, no live providers.
 *
 * The fixture at tests/fixture-models.json is the 2026-08-08 registry
 * projection (6 enabled providers, 2 with default_model + tiers). All
 * error paths are asserted against the fixture; synthetic configs are
 * written to tmp dirs for the file-level errors (missing file, malformed
 * JSON, schema violations).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConfigError,
  loadConfig,
  resolveConfigDir,
  resolveEffort,
  resolveModel,
} from "../dist/config.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixture-models.json");

function fixtureConfig() {
  return loadConfig(fixtureDir());
}

/** Materialize the fixture file into a tmp config dir as models.json. */
function fixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), "miniharness-fixture-"));
  copyFileSync(FIXTURE, join(dir, "models.json"));
  return dir;
}

/** Write a synthetic config dir and return its path. */
function tmpConfigDir(contents) {
  const dir = mkdtempSync(join(tmpdir(), "miniharness-config-"));
  if (contents !== undefined) writeFileSync(join(dir, "models.json"), contents);
  return dir;
}

const COMMANDCODE = "commandcode";
const KIMICODE = "kimicode";

test("resolveModel: explicit id resolves with catalogue merge", () => {
  const config = fixtureConfig();
  const resolved = resolveModel(config, KIMICODE, "k3");
  assert.equal(resolved.modelSource, "explicit");
  assert.equal(resolved.tier, undefined);
  assert.equal(resolved.modelSpec, "k3");
  assert.equal(resolved.model.id, "k3");
  assert.equal(resolved.model.provider, KIMICODE);
  // Registry enrollment overrides the catalogue's baseUrl.
  assert.equal(resolved.model.baseUrl, "https://api.kimi.com/coding/v1");
  // Catalogue capability data merged by model id.
  assert.equal(resolved.model.reasoning, true);
  assert.equal(typeof resolved.model.contextWindow, "number");
  assert.deepEqual(resolved.model.thinkingLevelMap, {
    off: null,
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    xhigh: null,
    max: "max",
  });
});

test("resolveModel: registry limits and pricing override a stale catalogue entry", () => {
  const config = {
    providers: {
      openrouter: {
        base_url: "https://openrouter.ai/api/v1",
        models: [{
          id: "meta/muse-spark-1.2",
          contextWindow: 1_048_576,
          maxTokens: 943_718,
          cost: { input: 0.00000125, output: 0.00000425, cacheRead: 0.00000015, cacheWrite: 0 },
          input: ["text", "image"],
          reasoning: true,
        }],
      },
    },
  };
  const catalogue = {
    models: [{
      id: "meta/muse-spark-1.2",
      name: "Meta: Muse Spark 1.2",
      api: "openai-completions",
      baseUrl: "https://openrouter.ai/api/v1",
      provider: "openrouter",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 1.25, output: 4.25, cacheRead: 0.15, cacheWrite: 0 },
      contextWindow: 1_048_576,
      maxTokens: 4_096,
    }],
  };

  const resolved = resolveModel(config, "openrouter", "meta/muse-spark-1.2", catalogue);
  assert.equal(resolved.model.contextWindow, 1_048_576);
  assert.equal(resolved.model.maxTokens, 943_718);
  assert.deepEqual(resolved.model.cost, {
    input: 1.25,
    output: 4.25,
    cacheRead: 0.15,
    cacheWrite: 0,
  });
});

test("resolveModel: tier resolves through the provider tier map", () => {
  const config = fixtureConfig();
  const resolved = resolveModel(config, COMMANDCODE, "sonnet");
  assert.equal(resolved.modelSource, "tier");
  assert.equal(resolved.tier, "sonnet");
  assert.equal(resolved.modelSpec, "xiaomi/mimo-v2.5-pro");
  assert.equal(resolved.model.id, "xiaomi/mimo-v2.5-pro");
  assert.equal(resolved.model.provider, COMMANDCODE);
  assert.equal(resolved.model.baseUrl, "https://api.commandcode.ai/provider/v1");
});

test("resolveModel: omitted model uses the provider default_model", () => {
  const config = fixtureConfig();
  const resolved = resolveModel(config, KIMICODE, undefined);
  assert.equal(resolved.modelSource, "default");
  assert.equal(resolved.tier, undefined);
  assert.equal(resolved.modelSpec, "k3");
  assert.equal(resolved.model.id, "k3");
  assert.equal(resolved.model.provider, KIMICODE);
});

test("resolveModel: unknown provider lists the enrolled set", () => {
  const config = fixtureConfig();
  assert.throws(
    () => resolveModel(config, "nope", "k3"),
    (error) =>
      error instanceof ConfigError &&
      /provider "nope" is not enrolled/.test(error.message) &&
      error.message.includes("commandcode") &&
      error.message.includes("kimicode"),
  );
});

test("resolveModel: unknown explicit model is an error", () => {
  const config = fixtureConfig();
  assert.throws(
    () => resolveModel(config, KIMICODE, "not-a-real-model"),
    (error) => error instanceof ConfigError && /unknown model/.test(error.message),
  );
});

test("resolveModel: unknown tier on a tierless provider is an error naming the tier map", () => {
  const config = fixtureConfig();
  assert.throws(
    () => resolveModel(config, "crofai", "sonnet"),
    (error) =>
      error instanceof ConfigError &&
      /has no tier map/.test(error.message) &&
      /explicit model id/.test(error.message),
  );
});

test("resolveModel: tier name on a tiered provider with no matching tier is an error", () => {
  const config = fixtureConfig();
  const provider = {
    ...config.providers[COMMANDCODE],
    tiers: { haiku: "MiniMaxAI/MiniMax-M3" }, // sonnet/opus dropped
  };
  const synthetic = { providers: { [COMMANDCODE]: provider } };
  assert.throws(
    () => resolveModel(synthetic, COMMANDCODE, "opus"),
    (error) => error instanceof ConfigError && /has no opus tier/.test(error.message),
  );
});

test("resolveModel: omitted model on a provider without default_model is an error with tier hint", () => {
  const config = fixtureConfig();
  assert.throws(
    () => resolveModel(config, "crofai", undefined),
    (error) =>
      error instanceof ConfigError &&
      /has no default_model/.test(error.message) &&
      /--model/.test(error.message),
  );
});

test("resolveEffort: omitted defaults to off, supported levels pass, invalid/unsupported throw", () => {
  const config = fixtureConfig();
  const k3 = resolveModel(config, KIMICODE, "k3");
  assert.equal(resolveEffort(k3, undefined), "off");
  assert.equal(resolveEffort(k3, "low"), "low");
  assert.equal(resolveEffort(k3, "high"), "high");
  assert.throws(
    () => resolveEffort(k3, "minimal"),
    (error) =>
      error instanceof ConfigError &&
      /does not support effort "minimal"/.test(error.message) &&
      /low, high, max/.test(error.message),
  );
  assert.throws(
    () => resolveEffort(k3, "turbo"),
    (error) => error instanceof ConfigError && /valid: default, off, minimal/.test(error.message),
  );
});

test("resolveEffort: explicit default preserves provider reasoning behavior", () => {
  const config = fixtureConfig();
  const resolved = resolveModel(config, KIMICODE, "k3");
  assert.equal(resolveEffort(resolved, "default"), "off");
  assert.equal(resolved.model.thinkingLevelMap.off, null);
});

test("loadConfig: missing file, malformed JSON, and invalid schema throw ConfigError", () => {
  assert.throws(
    () => loadConfig(tmpConfigDir(undefined)),
    (error) => error instanceof ConfigError && /cannot read/.test(error.message),
  );
  assert.throws(
    () => loadConfig(tmpConfigDir("{ not json")),
    (error) => error instanceof ConfigError && /invalid JSON/.test(error.message),
  );
  assert.throws(
    () => loadConfig(tmpConfigDir(JSON.stringify({ version: 1 }))),
    (error) => error instanceof ConfigError && /"providers"/.test(error.message),
  );
  assert.throws(
    () => loadConfig(tmpConfigDir("[1,2,3]")),
    (error) => error instanceof ConfigError && /JSON object/.test(error.message),
  );
});

test("resolveConfigDir precedence: flag > env > default", () => {
  assert.equal(resolveConfigDir("/flag", {}), "/flag");
  assert.equal(resolveConfigDir(undefined, { PI_CODING_AGENT_DIR: "/env" }), "/env");
  assert.equal(resolveConfigDir("", { PI_CODING_AGENT_DIR: "/env" }), "/env");
  const dir = resolveConfigDir(undefined, {});
  assert.ok(dir.endsWith(join(".pi", "agent")), `default dir should be ~/.pi/agent, got ${dir}`);
});

test("resolveModel: explicit id on a provider that has no catalogue entry but a file entry", () => {
  // Synthesize a provider whose models array carries a full entry: the
  // fixture's empty arrays are the default, but the loader must honor one
  // when the generator starts emitting them.
  const dir = tmpConfigDir(
    JSON.stringify({
      providers: {
        acme: {
          base_url: "https://acme.example/v1",
          provider_type: "OpenAICompatible",
          default_model: "acme/small",
          tiers: { haiku: "acme/tiny", sonnet: "acme/small", opus: "acme/big" },
          models: [
            {
              id: "acme/small",
              reasoning: true,
              input: ["image", "text"],
              maxTokens: -1,
              thinkingLevelMap: { off: "none", low: "low", high: "high" },
              cost: {
                input: 0.000000375,
                output: 0.000001875,
                cacheRead: 0.0000000375,
                cacheWrite: 0.00000046875,
              },
              contextWindow: 200000,
            },
          ],
        },
      },
    }),
  );
  const config = loadConfig(dir);
  const resolved = resolveModel(config, "acme", "sonnet");
  assert.equal(resolved.model.id, "acme/small");
  assert.equal(resolved.model.baseUrl, "https://acme.example/v1");
  assert.equal(resolved.model.thinkingLevelMap.off, "none");
  assert.equal(resolved.model.contextWindow, 200000);
  assert.deepEqual(resolved.model.input, ["image", "text"]);
  assert.equal(resolved.model.maxTokens, -1);
  assert.deepEqual(resolved.model.cost, {
    input: 0.375,
    output: 1.875,
    cacheRead: 0.0375,
    cacheWrite: 0.46875,
  });
  // Fixture file entry wins over the catalogue for declared fields.
  assert.equal(resolveEffort(resolved, "low"), "low");
  // Absent map keys are provider defaults (supported); only xhigh/max need
  // an explicit mapping per pi's getSupportedThinkingLevels.
  assert.equal(resolveEffort(resolved, "medium"), "medium");
  assert.throws(
    () => resolveEffort(resolved, "xhigh"),
    (error) => error instanceof ConfigError && /does not support effort "xhigh"/.test(error.message),
  );
});
