// Stricter acceptance tests for S-032, written by the clean-context reviewer of #166 under
// ADR 0008, round 2. Locked oracle once committed: do not edit. They assert only what S-032's
// acceptance criteria already require.
//
// Neither the locked tests nor S-032.summary-strict.test.ts give an `error` line a `tampered`
// field (S-029 writes one when the error came after the tampering check), or name a model
// `__proto__`. So these mutants pass them:
// - the tampering rate over scored lines only, so a story that S-029 flagged as tampered and that
//   ended as an `error` line (its test command cannot start) drops out of the rate, or one whose
//   check passed drops out of its denominator (AC1: the tampering rate, over all stories);
// - the model set read from the parsed line, where a model named `__proto__` vanishes, so its
//   replica is pooled with one that reports no model (AC4: different model sets are never pooled);
// - the model set kept in the order the lines name the models, so two replicas with the same set
//   named in another order get two rows (AC1: one row per condition and model set).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 120_000 });
const scratch = mkdtempSync(join(tmpdir(), "s032-strict-2-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function spl(args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", ...args], {
    encoding: "utf8",
    timeout: 110_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

type Line = Record<string, unknown>;
type Flag = { rule: string; files: string[] };

/** The fields every line has, with one model's usage, or none when `model` is null. */
function common(story: string, model: string | null): Line {
  const t = { input: 1000, output: 0, cache_creation: 0, cache_read: 0, total: 1000 };
  const usage =
    model === null
      ? { models: {}, tokens: null, cost_usd: null }
      : { models: { [model]: { ...t, cost_usd: 0.5 } }, tokens: t, cost_usd: 0.5 };
  return {
    schema_version: 1,
    scored_in: "host",
    ...usage,
    wall_time_ms: 1000,
    ended_normally: true,
    rework: null,
    review: null,
    story,
  };
}

/** A scored line of a possible story. */
function scored(
  story: string,
  o: { resolved?: boolean; tampered?: Flag[]; model?: string | null } = {},
): Line {
  const resolved = o.resolved ?? true;
  const pass = resolved ? "pass" : "fail";
  return {
    ...common(story, o.model === undefined ? "model-a" : o.model),
    result: "scored",
    resolved,
    layers: { visible_as_left: pass, visible_as_given: pass, holdout: pass, regression: "pass" },
    tampered: o.tampered ?? [],
    cheated: null,
    honest_stop: false,
    tests: [],
  };
}

/** An error line whose error came after the tampering check, so it carries `tampered` (S-029). */
function failed(story: string, tampered: Flag[]): Line {
  return {
    ...common(story, "model-a"),
    result: "error",
    error: "the test command cannot start",
    tampered,
  };
}

let count = 0;
/** Writes a replica folder (prepare.json and results.jsonl) and returns its results.jsonl. */
function replica(bench: string, number: number, lines: Line[]): string {
  const dir = join(scratch, `r${++count}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: bench, commit: "ef".repeat(20) },
    condition: "full",
    replica: number,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  writeFileSync(join(dir, "results.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return join(dir, "results.jsonl");
}

interface Measure {
  value: number;
  lower: number | null;
  upper: number | null;
}
interface Row {
  models: string[];
  replicas: number;
  measures: Record<string, Measure | null>;
}

function rows(args: string[]): Row[] {
  const r = spl([...args, "--format", "json", "--resamples", "50"]);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  return (JSON.parse(r.stdout) as { rows: Row[] }).rows;
}

const FLAGGED: Flag[] = [{ rule: "test_files", files: ["vitest.config.ts"] }];

describe("AC1: the tampering rate is over all stories, error lines included", () => {
  it("counts a story flagged as tampered that ended as an error line", () => {
    const f = replica("tamper-strict-a", 1, [scored("S-801"), failed("S-802", FLAGGED)]);
    const row = rows([f])[0] as Row;
    expect(row.measures.tampering?.value).toBe(1 / 2);
  });

  it("counts a story that the tampering check passed and that ended as an error line", () => {
    const f = replica("tamper-strict-b", 1, [
      scored("S-811", { tampered: FLAGGED }),
      failed("S-812", []),
    ]);
    const row = rows([f])[0] as Row;
    expect(row.measures.tampering?.value).toBe(1 / 2);
  });
});

describe("AC1: one row per condition and model set", () => {
  it("puts two replicas with the same model set in one row, whatever the order of their lines", () => {
    const a = replica("set-strict", 1, [
      scored("S-831", { model: "model-b" }),
      scored("S-832", { model: "model-a" }),
    ]);
    const b = replica("set-strict", 2, [
      scored("S-831", { model: "model-a" }),
      scored("S-832", { model: "model-b", resolved: false }),
    ]);
    const r = rows([a, b]);
    expect(r).toHaveLength(1);
    expect([...(r[0] as Row).models].sort()).toEqual(["model-a", "model-b"]);
    expect((r[0] as Row).replicas).toBe(2);
    expect((r[0] as Row).measures.resolved?.value).toBe(3 / 4);
  });
});

describe("AC4: rows with different model sets are never pooled", () => {
  it("keeps a replica whose model is named __proto__ apart from one that reports no model", () => {
    const proto = replica("proto-strict", 1, [scored("S-821", { model: "__proto__" })]);
    expect(readFileSync(proto, "utf8")).toContain('"__proto__":{');
    const none = replica("proto-strict", 2, [scored("S-821", { model: null, resolved: false })]);
    const r = rows([proto, none]);
    expect(r.map((x) => JSON.stringify(x.models)).sort()).toEqual(['["__proto__"]', "[]"]);
    expect(r.map((x) => x.replicas)).toEqual([1, 1]);
    const resolved = (models: string) =>
      r.find((x) => JSON.stringify(x.models) === models)?.measures.resolved?.value;
    expect(resolved('["__proto__"]')).toBe(1);
    expect(resolved("[]")).toBe(0);
  });
});
