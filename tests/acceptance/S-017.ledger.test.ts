// Acceptance tests for S-017: the ledger of runs, gate failures and sessions, and its schema.
// Locked oracle: do not edit while S-017 is in progress.
//
// Every test copies the fixture project to a temp dir and runs the built CLI (`dist/cli.js`) on
// it, so no line ever reaches the repository's own ledger. Every git call runs with an isolated
// config. Every line the CLI writes is checked against the published JSON Schema
// (`src/ledger/ledger.schema.json`) with ajv, a validator independent of the code.
//
// The fixture project (tests/fixtures/locked/S-017/project):
//   S-101 and S-102 have no dependencies; S-103 depends on S-101 and S-104 on S-102, so neither
//   is ready while its dependency is not merged. All start in backlog; tests set the statuses.
//   refined -> specified runs three command gates, amber, cobalt and dusk; in_progress ->
//   verified runs dod_local; verified -> in_review runs pr_opened, a manual gate. Each command
//   gate runs `node tools/gate.mjs <name>`, which fails when a file `trip-<name>` exists in the
//   project root (`trip-done` for dod_local).
// Runs (tests/fixtures/locked/S-017/runs): two results of `claude -p --output-format json`
// captured from the pinned CLI 2.1.331 against a local stub of the Messages API (no request left
// the machine), minimised to the fields a reader needs. `result-verbose.json` is the array that
// `--verbose` prints; its assistant element carries usage that differs from the result's. Model
// names are read from the fixtures' `modelUsage`, never written in the tests' expectations.
// Legacy (tests/fixtures/locked/S-017/legacy): two session lines exactly as S-014 writes them,
// with no `kind`.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CLI = join(ROOT, "dist", "cli.js");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-017");
const PROJECT = join(FIXTURES, "project");
const RESULT = join(FIXTURES, "runs", "result.json");
const VERBOSE = join(FIXTURES, "runs", "result-verbose.json");
const LEGACY = join(FIXTURES, "legacy", "session-lines.jsonl");
const SCHEMA_FILE = join(ROOT, "src", "ledger", "ledger.schema.json");
const TIMEOUT = 60_000;

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const RESULT_LINE = {
  session_id: "4d9c0318-9527-4ba3-8223-fd79752ceca7",
  duration_ms: 105,
  tokens: { input: 123, output: 45, cache_creation: 67, cache_read: 890, total: 1125 },
  cost_usd: 0.001905,
};
const VERBOSE_LINE = {
  session_id: "14352e98-55bf-403d-aea7-627bd1f2573b",
  duration_ms: 123,
  tokens: { input: 2101, output: 308, cache_creation: 4422, cache_read: 51007, total: 57838 },
  cost_usd: 0.0468754,
};

/** The `models` split a run line must carry for a result's `modelUsage`. */
function expectedModels(modelUsage: Record<string, Record<string, number>>): Json {
  const out: Json = {};
  for (const [name, u] of Object.entries(modelUsage)) {
    const input = u.inputTokens as number;
    const output = u.outputTokens as number;
    const cacheCreation = u.cacheCreationInputTokens as number;
    const cacheRead = u.cacheReadInputTokens as number;
    out[name] = {
      input,
      output,
      cache_creation: cacheCreation,
      cache_read: cacheRead,
      total: input + output + cacheCreation + cacheRead,
      cost_usd: u.costUSD,
    };
  }
  return out;
}

function resultOf(file: string): Json {
  const value = JSON.parse(readFileSync(file, "utf8")) as Json | Json[];
  return Array.isArray(value) ? (value.at(-1) as Json) : value;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

// ---------------------------------------------------------------------------------------------
// The schema, read with an independent validator.

type Json = Record<string, unknown>;

function schema(): Json {
  return JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as Json;
}

function validator(): (line: unknown) => boolean {
  // ajv/dist/2020.js is CommonJS: its class is the default export or its `default` property.
  const mod = Ajv2020 as unknown as { default?: typeof Ajv2020 };
  const Ajv = mod.default ?? Ajv2020;
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
  const validate = ajv.compile(schema());
  return (line: unknown) => validate(line) === true;
}

// ---------------------------------------------------------------------------------------------
// The fixture project.

function git(dir: string, ...args: string[]): { code: number | null; out: string } {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function mustGit(dir: string, ...args: string[]): string {
  const r = git(dir, ...args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
  return r.out;
}

function setStatus(dir: string, story: string, status: string): void {
  const file = join(dir, ".sprint", "stories", `${story}.md`);
  const text = readFileSync(file, "utf8");
  const next = text.replace(/^status: .*$/m, `status: ${status}`);
  expect(next).not.toBe(text);
  writeFileSync(file, next);
}

/**
 * A temp copy of the fixture project with the given statuses and a git history: a base commit
 * without tests/, then the spec commits of S-101 and S-102.
 */
function project(statuses: Record<string, string> = {}): string {
  const dir = tempDir("spl-s017-");
  cpSync(PROJECT, dir, { recursive: true });
  for (const [story, status] of Object.entries(statuses)) setStatus(dir, story, status);
  mustGit(dir, "init", "-q");
  mustGit(dir, "add", "-A", "--", ".", ":(exclude)tests");
  mustGit(dir, "commit", "-q", "-m", "chore: base");
  mustGit(dir, "add", "--", "tests/acceptance/S-101.alpha.txt");
  mustGit(dir, "commit", "-q", "-m", "test(S-101): lock acceptance tests");
  mustGit(dir, "add", "--", "tests/acceptance/S-102.beta.txt");
  mustGit(dir, "commit", "-q", "-m", "test(S-102): lock acceptance tests");
  return dir;
}

/** Every file under `.sprint/` with its text. */
function sprintFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else out[`${prefix}${entry.name}`] = readFileSync(path, "utf8");
    }
  };
  walk(join(dir, ".sprint"), "");
  return out;
}

function trip(dir: string, ...names: string[]): void {
  for (const name of names) writeFileSync(join(dir, `trip-${name}`), "");
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the CLI in `dir` with `--dir dir`, the temp dir's name masked in its output. */
function spl(dir: string, args: string[], input?: string): Run {
  const r = spawnSync(process.execPath, [CLI, ...args, "--dir", dir], {
    cwd: dir,
    encoding: "utf8",
    input: input ?? "",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
    timeout: TIMEOUT,
  });
  const mask = (text: string) => text.split(basename(dir)).join("<dir>");
  return { code: r.status, stdout: mask(r.stdout), stderr: mask(r.stderr) };
}

const ledgerFile = (dir: string) => join(dir, ".sprint", "ledger.jsonl");

function ledgerText(dir: string): string {
  return existsSync(ledgerFile(dir)) ? readFileSync(ledgerFile(dir), "utf8") : "";
}

function ledgerLines(dir: string): Json[] {
  const text = ledgerText(dir);
  if (text === "") return [];
  expect(text.endsWith("\n"), "the ledger ends with a newline").toBe(true);
  return text
    .slice(0, -1)
    .split("\n")
    .map((line) => JSON.parse(line) as Json);
}

/** The ledger's lines, each checked against the published schema. */
function checkedLines(dir: string): Json[] {
  const valid = validator();
  const lines = ledgerLines(dir);
  for (const line of lines) expect(valid(line), JSON.stringify(line)).toBe(true);
  return lines;
}

function expectTimeBetween(value: unknown, before: number, after: number): void {
  expect(typeof value).toBe("string");
  expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const ms = Date.parse(value as string);
  expect(ms).toBeGreaterThanOrEqual(before - 1000);
  expect(ms).toBeLessThanOrEqual(after + 1000);
}

const EARLIER = '{"kind":"gate","gate":"x","story":"S-104","at":"2026-12-01T10:00:00.000Z"}\n';

// ---------------------------------------------------------------------------------------------

describe("S-017 AC1: a headless run's tokens, cost and duration are appended with its story", () => {
  it(
    "records the JSON result of a file, for the story named with --story",
    () => {
      const dir = project({ "S-101": "in_progress", "S-102": "in_progress" });
      writeFileSync(ledgerFile(dir), EARLIER);
      const before = Date.now();
      const r = spl(dir, ["ledger", "add-run", RESULT, "--story", "S-102"]);
      const after = Date.now();
      expect(r.code, r.stderr).toBe(0);
      expect(ledgerText(dir).startsWith(EARLIER)).toBe(true);
      const lines = ledgerLines(dir);
      expect(lines).toHaveLength(2);
      const line = lines[1] as Json;
      expect(line).toMatchObject({ kind: "run", story: "S-102", ...RESULT_LINE });
      expect(line.tokens).toEqual(RESULT_LINE.tokens);
      const usage = resultOf(RESULT).modelUsage as Record<string, Record<string, number>>;
      expect(Object.keys(usage).length).toBeGreaterThan(0);
      expect(line.models).toEqual(expectedModels(usage));
      expect(line.effort).toBeUndefined();
      expectTimeBetween(line.at, before, after);
      expect(validator()(line), JSON.stringify(line)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "takes the story from the one story in progress, and reads the result element of --verbose",
    () => {
      const dir = project({ "S-102": "in_progress", "S-101": "specified" });
      const r = spl(dir, ["ledger", "add-run", VERBOSE, "--effort", "high"]);
      expect(r.code, r.stderr).toBe(0);
      const lines = checkedLines(dir);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ kind: "run", story: "S-102", ...VERBOSE_LINE });
      expect((lines[0] as Json).tokens).toEqual(VERBOSE_LINE.tokens);
      const usage = resultOf(VERBOSE).modelUsage as Record<string, Record<string, number>>;
      expect((lines[0] as Json).models).toEqual(expectedModels(usage));
      expect((lines[0] as Json).effort).toBe("high");
    },
    TIMEOUT,
  );

  it(
    "reads stdin with -, keeps the result's is_error and num_turns, and appends in order",
    () => {
      const dir = project({ "S-101": "in_progress" });
      const first = spl(dir, ["ledger", "add-run", "-"], readFileSync(VERBOSE, "utf8"));
      expect(first.code, first.stderr).toBe(0);
      const failed = { ...(JSON.parse(readFileSync(RESULT, "utf8")) as Json) };
      failed.is_error = true;
      failed.num_turns = 7;
      const second = spl(dir, ["ledger", "add-run", "-"], JSON.stringify(failed));
      expect(second.code, second.stderr).toBe(0);
      const lines = checkedLines(dir);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ story: "S-101", ...VERBOSE_LINE, is_error: false });
      expect(lines[0]?.num_turns).toBe(1);
      expect(lines[1]).toMatchObject({ story: "S-101", ...RESULT_LINE, is_error: true });
      expect(lines[1]?.num_turns).toBe(7);
    },
    TIMEOUT,
  );

  it(
    "keeps every model of the split under the name the result gives, and omits it when absent",
    () => {
      const dir = project({ "S-101": "in_progress" });
      const base = resultOf(RESULT);
      const one = Object.values(base.modelUsage as Json)[0] as Record<string, number>;
      const usage = {
        "fixture-model-north": one,
        "fixture-model-south": { ...one, inputTokens: 7, outputTokens: 9, costUSD: 0.5 },
      };
      const split = spl(
        dir,
        ["ledger", "add-run", "-", "--effort", "low"],
        JSON.stringify({ ...base, modelUsage: usage }),
      );
      expect(split.code, split.stderr).toBe(0);
      const bare = { ...base };
      delete bare.modelUsage;
      expect(spl(dir, ["ledger", "add-run", "-"], JSON.stringify(bare)).code).toBe(0);
      const lines = checkedLines(dir);
      expect(lines).toHaveLength(2);
      expect(lines[0]?.models).toEqual(expectedModels(usage));
      expect(lines[0]?.effort).toBe("low");
      expect(lines[1]).toMatchObject({ story: "S-101", ...RESULT_LINE });
      expect(lines[1]?.models).toBeUndefined();
      expect(lines[1]?.effort).toBeUndefined();
    },
    TIMEOUT,
  );

  it(
    "--story wins over the story in progress",
    () => {
      const dir = project({ "S-101": "in_progress" });
      expect(spl(dir, ["ledger", "add-run", RESULT, "--story", "S-104"]).code).toBe(0);
      expect(spl(dir, ["ledger", "add-run", VERBOSE]).code).toBe(0);
      const lines = checkedLines(dir);
      expect(lines.map((l) => l.story)).toEqual(["S-104", "S-101"]);
      expect(lines.map((l) => l.session_id)).toEqual([
        RESULT_LINE.session_id,
        VERBOSE_LINE.session_id,
      ]);
    },
    TIMEOUT,
  );

  it(
    "repairs a ledger whose last line lacks its newline before appending",
    () => {
      const dir = project({ "S-101": "in_progress" });
      const old = EARLIER.slice(0, -1);
      writeFileSync(ledgerFile(dir), old);
      expect(spl(dir, ["ledger", "add-run", RESULT]).code).toBe(0);
      const text = ledgerText(dir);
      expect(text.startsWith(`${old}\n`)).toBe(true);
      expect(ledgerLines(dir)).toHaveLength(2);
    },
    TIMEOUT,
  );
});

describe("S-017 AC2: add-run fails closed and writes nothing on a bad story or input", () => {
  function expectRefused(dir: string, args: string[], input?: string): void {
    const before = existsSync(ledgerFile(dir)) ? readFileSync(ledgerFile(dir)) : undefined;
    const r = spl(dir, ["ledger", "add-run", ...args], input);
    expect(r.code, `${args.join(" ")}: ${r.stdout}`).not.toBe(0);
    expect(r.code).not.toBeNull();
    expect(r.stderr.trim(), args.join(" ")).not.toBe("");
    if (before === undefined) expect(existsSync(ledgerFile(dir))).toBe(false);
    else expect(readFileSync(ledgerFile(dir)).equals(before)).toBe(true);
  }

  it(
    "refuses to guess the story: none in progress, two in progress, an unknown or malformed id",
    () => {
      const none = project({ "S-101": "specified" });
      expectRefused(none, [RESULT]);
      const two = project({ "S-101": "in_progress", "S-102": "in_progress" });
      writeFileSync(ledgerFile(two), EARLIER);
      expectRefused(two, [RESULT]);
      expectRefused(two, [VERBOSE]);
      expectRefused(two, [RESULT, "--story", "S-199"]);
      expectRefused(two, [RESULT, "--story", "S-1"]);
      expectRefused(two, [RESULT, "--story", "E1"]);
    },
    TIMEOUT,
  );

  it(
    "refuses an input that is not one complete result",
    () => {
      const dir = project({ "S-101": "in_progress" });
      writeFileSync(ledgerFile(dir), EARLIER);
      const base = JSON.parse(readFileSync(RESULT, "utf8")) as Json;
      const usage = base.usage as Json;
      const model = Object.values(base.modelUsage as Json)[0] as Json;
      const variants: Array<[string, unknown]> = [
        ["no session_id", { ...base, session_id: undefined }],
        ["empty session_id", { ...base, session_id: "" }],
        ["no duration_ms", { ...base, duration_ms: undefined }],
        ["negative duration", { ...base, duration_ms: -5 }],
        ["no total_cost_usd", { ...base, total_cost_usd: undefined }],
        ["negative cost", { ...base, total_cost_usd: -0.5 }],
        ["cost as text", { ...base, total_cost_usd: "0.1" }],
        ["no usage", { ...base, usage: undefined }],
        ["negative count", { ...base, usage: { ...usage, input_tokens: -1 } }],
        ["fractional count", { ...base, usage: { ...usage, output_tokens: 1.5 } }],
        ["count as text", { ...base, usage: { ...usage, cache_read_input_tokens: "890" } }],
        ["missing count", { ...base, usage: { ...usage, cache_creation_input_tokens: undefined } }],
        ["unsafe count", { ...base, usage: { ...usage, input_tokens: 2 ** 60 } }],
        ["not a result", { ...base, type: "assistant" }],
        ["modelUsage not an object", { ...base, modelUsage: [1] }],
        [
          "model with a negative count",
          { ...base, modelUsage: { m: { ...model, inputTokens: -1 } } },
        ],
        ["model without cost", { ...base, modelUsage: { m: { ...model, costUSD: undefined } } }],
        [
          "model with a text count",
          { ...base, modelUsage: { m: { ...model, outputTokens: "9" } } },
        ],
        ["two results", [base, { ...base, session_id: "second" }]],
        ["no result", [{ type: "system", subtype: "init", session_id: "x" }]],
        ["a number", 42],
        ["null", null],
      ];
      for (const [name, value] of variants) {
        const text = JSON.stringify(value);
        expect(text, name).toBeDefined();
        expectRefused(dir, ["-"], text);
      }
      expectRefused(dir, ["-", "--effort", ""], readFileSync(RESULT, "utf8"));
      expectRefused(dir, ["-"], "not json at all");
      expectRefused(dir, ["-"], "");
      expectRefused(dir, [join(dir, "missing.json")]);
    },
    TIMEOUT,
  );

  it(
    "refuses a folder without .sprint/ and creates nothing there",
    () => {
      const dir = tempDir("spl-s017-empty-");
      const r = spl(dir, ["ledger", "add-run", RESULT, "--story", "S-101"]);
      expect(r.code).not.toBe(0);
      expect(r.code).not.toBeNull();
      expect(existsSync(join(dir, ".sprint"))).toBe(false);
    },
    TIMEOUT,
  );
});

describe("S-017 AC3: each failed gate but the DoR is recorded with its name, story, time and command", () => {
  it(
    "spl move records every failed gate of the transition, and only those",
    () => {
      const dir = project({ "S-101": "refined", "S-102": "refined" });
      trip(dir, "amber", "dusk");
      const before = Date.now();
      const r = spl(dir, ["move", "S-101", "specified"]);
      const after = Date.now();
      expect(r.code).toBe(1);
      let lines = checkedLines(dir);
      expect(lines.map((l) => l.gate)).toEqual(["amber", "dusk"]);
      for (const line of lines) {
        expect(line).toMatchObject({
          kind: "gate",
          story: "S-101",
          command: "spl move",
          from: "refined",
          to: "specified",
          ok: false,
          manual: false,
        });
        expectTimeBetween(line.at, before, after);
      }
      rmSync(join(dir, "trip-amber"));
      rmSync(join(dir, "trip-dusk"));
      trip(dir, "cobalt");
      expect(spl(dir, ["move", "S-102", "specified"]).code).toBe(1);
      lines = checkedLines(dir);
      expect(lines).toHaveLength(3);
      expect(lines[2]).toMatchObject({ gate: "cobalt", story: "S-102", command: "spl move" });
    },
    TIMEOUT,
  );

  it(
    "a move whose gates pass records nothing",
    () => {
      const dir = project({ "S-101": "refined", "S-102": "verified" });
      expect(spl(dir, ["move", "S-101", "specified"]).code).toBe(0);
      expect(spl(dir, ["move", "S-102", "in_review", "--confirm", "pr_opened"]).code).toBe(0);
      expect(existsSync(ledgerFile(dir))).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "spl move records a manual gate not attested, for each story",
    () => {
      const dir = project({ "S-101": "verified", "S-102": "verified" });
      expect(spl(dir, ["move", "S-102", "in_review"]).code).toBe(1);
      expect(spl(dir, ["move", "S-101", "in_review"]).code).toBe(1);
      const lines = checkedLines(dir);
      expect(lines).toHaveLength(2);
      expect(lines.map((l) => l.story)).toEqual(["S-102", "S-101"]);
      for (const line of lines) {
        expect(line).toMatchObject({
          kind: "gate",
          gate: "pr_opened",
          command: "spl move",
          from: "verified",
          to: "in_review",
          ok: false,
          manual: true,
        });
      }
    },
    TIMEOUT,
  );

  it(
    "a failed Definition of Ready, in spl check dor or in spl move, changes no file in .sprint/",
    () => {
      const dir = project();
      const before = sprintFiles(dir);
      expect(spl(dir, ["check", "dor", "S-103"]).code).toBe(1);
      expect(spl(dir, ["check", "dor", "S-104"]).code).toBe(1);
      expect(spl(dir, ["move", "S-103", "refined"]).code).toBe(1);
      expect(spl(dir, ["move", "S-104", "refined"]).code).toBe(1);
      expect(sprintFiles(dir)).toEqual(before);
      expect(existsSync(ledgerFile(dir))).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "spl check dod records a Definition of Done that does not hold, for each story",
    () => {
      const dir = project({ "S-101": "in_progress", "S-102": "in_progress" });
      expect(spl(dir, ["check", "dod", "S-101"]).code).toBe(0);
      expect(spl(dir, ["check", "dod", "S-102"]).code).toBe(0);
      expect(existsSync(ledgerFile(dir))).toBe(false);
      trip(dir, "done");
      expect(spl(dir, ["check", "dod", "S-102"]).code).toBe(1);
      rmSync(join(dir, "trip-done"));
      // The oracle half of the Definition of Done: S-101's locked file changed.
      writeFileSync(join(dir, "tests", "acceptance", "S-101.alpha.txt"), "changed\n");
      expect(spl(dir, ["check", "dod", "S-101"]).code).toBe(1);
      const lines = checkedLines(dir);
      expect(lines).toHaveLength(2);
      expect(lines.map((l) => l.story)).toEqual(["S-102", "S-101"]);
      for (const line of lines) {
        expect(line).toMatchObject({
          kind: "gate",
          gate: "dod_local",
          command: "spl check dod",
          ok: false,
          manual: false,
        });
      }
    },
    TIMEOUT,
  );

  it(
    "spl check dod --stop-hook records nothing",
    () => {
      const dir = project({ "S-101": "in_progress" });
      trip(dir, "done");
      expect(spl(dir, ["check", "dod", "S-101", "--stop-hook"]).code).toBe(2);
      expect(existsSync(ledgerFile(dir))).toBe(false);
    },
    TIMEOUT,
  );
});

describe("S-017 AC4: a ledger that cannot be written changes nothing about the gate", () => {
  type Breaker = (file: string, dir: string) => () => void;
  const breakers: Array<[string, Breaker]> = [
    [
      "a symlink",
      (file, dir) => {
        const target = join(dir, "elsewhere.txt");
        writeFileSync(target, "untouched\n");
        symlinkSync(target, file);
        return () => expect(readFileSync(target, "utf8")).toBe("untouched\n");
      },
    ],
    [
      "a hard link",
      (file, dir) => {
        writeFileSync(file, EARLIER);
        linkSync(file, join(dir, "second-name.jsonl"));
        return () => expect(readFileSync(file, "utf8")).toBe(EARLIER);
      },
    ],
    [
      "a folder",
      (file) => {
        mkdirSync(file);
        return () => expect(statSync(file).isDirectory()).toBe(true);
      },
    ],
  ];
  const commands: Array<[string, Record<string, string>, string[], string[]]> = [
    ["spl move", { "S-101": "refined" }, ["amber", "cobalt"], ["move", "S-101", "specified"]],
    ["spl move (manual gate)", { "S-102": "verified" }, [], ["move", "S-102", "in_review"]],
    ["spl check dod", { "S-102": "in_progress" }, ["done"], ["check", "dod", "S-102"]],
  ];

  const nonEmpty = (text: string) => text.split("\n").filter((l) => l.trim() !== "");

  for (const [what, statuses, trips, args] of commands) {
    for (const [name, breakLedger] of breakers) {
      it(
        `${what} with ${name} in place of the ledger`,
        () => {
          const normal = project(statuses);
          trip(normal, ...trips);
          const expected = spl(normal, args);
          expect(expected.code).toBe(1);
          expect(ledgerLines(normal).length).toBeGreaterThan(0);

          const broken = project(statuses);
          trip(broken, ...trips);
          const unchanged = breakLedger(ledgerFile(broken), broken);
          const got = spl(broken, args);
          expect(got.code).toBe(expected.code);
          expect(got.stdout).toBe(expected.stdout);
          const extra = nonEmpty(got.stderr).filter((l) => !nonEmpty(expected.stderr).includes(l));
          expect(extra, got.stderr).toHaveLength(1);
          expect(extra[0]).toMatch(/ledger/i);
          expect(nonEmpty(got.stderr).filter((l) => l !== extra[0])).toEqual(
            nonEmpty(expected.stderr),
          );
          unchanged();
        },
        TIMEOUT,
      );
    }
  }
});

describe("S-017 AC5: each line is valid JSON matching the published schema", () => {
  const TOKENS = { input: 1, output: 2, cache_creation: 3, cache_read: 4, total: 10 };
  const SESSION = {
    kind: "session",
    session_id: "s-1",
    story: "S-101",
    reason: "other",
    ended_at: "2026-12-03T10:00:00.000Z",
    duration_s: 12,
    tokens: TOKENS,
  };
  const MODEL = { ...TOKENS, cost_usd: 0.1 };
  const RUN = {
    kind: "run",
    story: "S-102",
    session_id: "r-1",
    at: "2026-12-03T10:00:00.000Z",
    duration_ms: 1500,
    tokens: TOKENS,
    cost_usd: 0.25,
  };
  const GATE = {
    kind: "gate",
    gate: "dod_local",
    story: "S-103",
    at: "2026-12-03T10:00:00.000Z",
    command: "spl check dod",
    ok: false,
    manual: false,
  };

  const without = (line: Json, key: string) => {
    const copy = { ...line };
    delete copy[key];
    return copy;
  };

  it("publishes a JSON Schema 2020-12 that says the ledger is self-reported and cost an estimate", () => {
    const s = schema();
    expect(s.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    const text = JSON.stringify(s);
    expect(text).toMatch(/self-reported/i);
    expect(text).toMatch(/estimate/i);
    expect(text).toMatch(/subscription/i);
  });

  it("accepts complete lines of each kind, S-014's lines without a kind, and nulls where S-014 writes them", () => {
    const valid = validator();
    for (const line of [SESSION, RUN, GATE, without(SESSION, "kind")]) {
      expect(valid(line), JSON.stringify(line)).toBe(true);
    }
    const legacy = readFileSync(LEGACY, "utf8").trim().split("\n");
    expect(legacy).toHaveLength(2);
    for (const text of legacy) {
      const line = JSON.parse(text) as Json;
      expect(line.kind).toBeUndefined();
      expect(valid(line), text).toBe(true);
    }
    expect(valid({ ...RUN, is_error: true, num_turns: 3 })).toBe(true);
    expect(valid({ ...RUN, models: { "any-name": MODEL, other: MODEL }, effort: "high" })).toBe(
      true,
    );
    expect(valid({ ...RUN, models: {} })).toBe(true);
    expect(valid({ ...GATE, command: "spl move", from: "refined", to: "specified" })).toBe(true);
  });

  it("rejects a line of a known kind that misses a required field", () => {
    const valid = validator();
    const required: Array<[Json, string[]]> = [
      [SESSION, ["session_id", "story", "reason", "ended_at", "duration_s", "tokens"]],
      [
        without(SESSION, "kind"),
        ["session_id", "story", "reason", "ended_at", "duration_s", "tokens"],
      ],
      [RUN, ["kind", "story", "session_id", "at", "duration_ms", "tokens", "cost_usd"]],
      [GATE, ["kind", "gate", "story", "at", "command", "ok", "manual"]],
    ];
    for (const [line, keys] of required) {
      for (const key of keys) {
        expect(valid(without(line, key)), `${String(line.kind)} without ${key}`).toBe(false);
      }
    }
    for (const key of Object.keys(TOKENS)) {
      const tokens = without(TOKENS, key);
      expect(valid({ ...SESSION, tokens }), `session tokens without ${key}`).toBe(false);
      expect(valid({ ...RUN, tokens }), `run tokens without ${key}`).toBe(false);
    }
  });

  it("rejects fields of the wrong type or range", () => {
    const valid = validator();
    const bad: Json[] = [
      { ...SESSION, story: "S-1" },
      { ...SESSION, duration_s: -1 },
      { ...SESSION, ended_at: "yesterday" },
      { ...SESSION, tokens: { ...TOKENS, input: -1 } },
      { ...RUN, story: null },
      { ...RUN, story: "E1" },
      { ...RUN, tokens: null },
      { ...RUN, tokens: { ...TOKENS, output: 1.5 } },
      { ...RUN, cost_usd: -0.01 },
      { ...RUN, cost_usd: "0.25" },
      { ...RUN, duration_ms: 2.5 },
      { ...RUN, session_id: "" },
      { ...RUN, at: "2026-12-03" },
      { ...GATE, ok: "no" },
      { ...GATE, gate: "" },
      { ...GATE, manual: "false" },
      { ...GATE, story: null },
      { ...GATE, at: 1764756000000 },
      { ...RUN, kind: "" },
      { ...RUN, effort: "" },
      { ...RUN, effort: 3 },
      { ...RUN, models: [MODEL] },
      { ...RUN, models: { m: without(MODEL, "cost_usd") } },
      { ...RUN, models: { m: without(MODEL, "total") } },
      { ...RUN, models: { m: { ...MODEL, input: -1 } } },
      { ...RUN, models: { m: { ...MODEL, cost_usd: -1 } } },
      { ...RUN, kind: 3 },
    ];
    for (const line of bad) expect(valid(line), JSON.stringify(line)).toBe(false);
    for (const line of ["text", 3, null, [RUN]]) expect(valid(line)).toBe(false);
  });

  it("accepts unknown fields and unknown kinds, so later versions do not break readers", () => {
    const valid = validator();
    expect(valid({ ...RUN, model: "some-model", extra: { a: 1 } })).toBe(true);
    expect(valid({ ...SESSION, tokens: { ...TOKENS, reasoning: 5 } })).toBe(true);
    expect(valid({ ...GATE, details: ["x"] })).toBe(true);
    expect(valid({ kind: "review", round: 2, story: "S-101" })).toBe(true);
  });

  it(
    "the SessionEnd hook writes a session line of kind session that matches the schema",
    () => {
      const dir = project({ "S-102": "in_progress" });
      const transcript = join(tempDir("spl-s017-t-"), "session.jsonl");
      const entry = (id: string, time: string, input: number) =>
        JSON.stringify({
          type: "assistant",
          timestamp: time,
          message: {
            id,
            usage: {
              input_tokens: input,
              output_tokens: 2,
              cache_creation_input_tokens: 3,
              cache_read_input_tokens: 4,
            },
          },
        });
      writeFileSync(
        transcript,
        `${entry("m1", "2026-12-03T10:00:00.000Z", 10)}\n${entry("m2", "2026-12-03T10:00:05.000Z", 20)}\n`,
      );
      const input = JSON.stringify({
        session_id: "hook-session",
        transcript_path: transcript,
        cwd: dir,
        hook_event_name: "SessionEnd",
        reason: "other",
      });
      const r = spawnSync(process.execPath, [CLI, "hook", "session-end"], {
        cwd: dir,
        encoding: "utf8",
        input,
        env: { ...GIT_ENV, PATH: process.env.PATH ?? "", CLAUDE_PROJECT_DIR: dir },
        timeout: TIMEOUT,
      });
      expect(r.status, r.stderr).toBe(0);
      const lines = checkedLines(dir);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        kind: "session",
        session_id: "hook-session",
        story: "S-102",
        reason: "other",
        tokens: { input: 30, output: 4, cache_creation: 6, cache_read: 8, total: 48 },
      });
    },
    TIMEOUT,
  );
});

describe("S-017 AC6: spl ledger check checks the ledger; spl validate does not read it", () => {
  const valid = [
    readFileSync(LEGACY, "utf8").trim().split("\n")[0] as string,
    JSON.stringify({ kind: "review", round: 1 }),
    JSON.stringify({
      kind: "gate",
      gate: "amber",
      story: "S-101",
      at: "2026-12-03T10:00:00.000Z",
      command: "spl move",
      ok: false,
      manual: false,
      from: "refined",
      to: "specified",
    }),
    JSON.stringify({
      kind: "run",
      story: "S-102",
      session_id: "r",
      at: "2026-12-03T10:00:00.000Z",
      duration_ms: 1,
      tokens: { input: 1, output: 1, cache_creation: 0, cache_read: 0, total: 2 },
      cost_usd: 0,
    }),
  ];

  it(
    "a valid ledger, S-014's lines without a kind included, or none, passes",
    () => {
      const dir = project();
      const none = spl(dir, ["ledger", "check"]);
      expect(none.code, none.stderr).toBe(0);
      expect(existsSync(ledgerFile(dir))).toBe(false);
      const legacy = readFileSync(LEGACY, "utf8");
      writeFileSync(ledgerFile(dir), `${legacy}${valid.join("\n")}\n`);
      const some = spl(dir, ["ledger", "check"]);
      expect(some.code, some.stderr).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "reports each invalid line with its number and fails",
    () => {
      const dir = project();
      const missing = JSON.stringify({ kind: "run", story: "S-101", session_id: "x" });
      const lines = [valid[0], valid[1], missing, valid[2], "{not json", valid[3]];
      writeFileSync(ledgerFile(dir), `${lines.join("\n")}\n`);
      const before = readFileSync(ledgerFile(dir), "utf8");
      const r = spl(dir, ["ledger", "check"]);
      expect(r.code).toBe(1);
      const reported = `${r.stdout}${r.stderr}`
        .split("\n")
        .filter((l) => l.includes("ledger.jsonl"));
      expect(reported, r.stderr).toHaveLength(2);
      expect(reported[0]).toMatch(/line 3\b/);
      expect(reported[1]).toMatch(/line 5\b/);
      expect(readFileSync(ledgerFile(dir), "utf8")).toBe(before);
      const validate = spl(dir, ["validate"]);
      expect(validate.code, validate.stderr).toBe(0);
      expect(`${validate.stdout}${validate.stderr}`).not.toMatch(/ledger/);
    },
    TIMEOUT,
  );

  it(
    "reports a ledger that is not a regular file",
    () => {
      const dir = project();
      mkdirSync(ledgerFile(dir));
      const r = spl(dir, ["ledger", "check"]);
      expect(r.code).toBe(1);
      expect(`${r.stdout}${r.stderr}`).toMatch(/ledger\.jsonl/);
    },
    TIMEOUT,
  );
});

describe("S-017 AC7: two branches that append to the ledger merge without a conflict", () => {
  const line = (n: number) =>
    JSON.stringify({
      kind: "gate",
      gate: `g${n}`,
      story: "S-101",
      at: "2026-12-03T10:00:00.000Z",
      command: "spl check dor",
      ok: false,
      manual: false,
    });

  function repo(withAttributes: boolean): string {
    const dir = tempDir("spl-s017-merge-");
    mustGit(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, ".sprint"));
    if (withAttributes) cpSync(join(ROOT, ".gitattributes"), join(dir, ".gitattributes"));
    writeFileSync(ledgerFile(dir), `${line(1)}\n`);
    mustGit(dir, "add", "-A");
    mustGit(dir, "commit", "-q", "-m", "base");
    mustGit(dir, "checkout", "-q", "-b", "left");
    writeFileSync(ledgerFile(dir), `${line(1)}\n${line(2)}\n${line(3)}\n`);
    mustGit(dir, "commit", "-q", "-am", "left");
    mustGit(dir, "checkout", "-q", "main");
    mustGit(dir, "checkout", "-q", "-b", "right");
    writeFileSync(ledgerFile(dir), `${line(1)}\n${line(4)}\n${line(5)}\n`);
    mustGit(dir, "commit", "-q", "-am", "right");
    mustGit(dir, "checkout", "-q", "left");
    return dir;
  }

  it(
    "the repository marks the ledger merge=union",
    () => {
      const r = mustGit(ROOT, "check-attr", "merge", "--", ".sprint/ledger.jsonl");
      expect(r.trim()).toBe(".sprint/ledger.jsonl: merge: union");
    },
    TIMEOUT,
  );

  it(
    "with the repository's .gitattributes the merge keeps every line of both branches",
    () => {
      const dir = repo(true);
      const r = git(dir, "merge", "-q", "--no-edit", "right");
      expect(r.code, r.out).toBe(0);
      const lines = checkedLines(dir);
      expect(lines.map((l) => l.gate).sort()).toEqual(["g1", "g2", "g3", "g4", "g5"]);
      expect(lines[0]?.gate).toBe("g1");
    },
    TIMEOUT,
  );

  it(
    "without it the same merge conflicts, so the test above exercises the attribute",
    () => {
      const dir = repo(false);
      const r = git(dir, "merge", "-q", "--no-edit", "right");
      expect(r.code).not.toBe(0);
    },
    TIMEOUT,
  );
});
