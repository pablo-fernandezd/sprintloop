// Strict acceptance tests for S-049, written by the round 1 security reviewer (ADR 0008).
//
// AC3 says that, with `spl bench summary --model <name>`, a result line whose `models` names
// another model is listed as a problem. The locked file names the other model `model-b`, which
// shares no prefix and no case variant with `model-a`, so a summary that compared names loosely
// (by prefix, ignoring case, or after trimming) would still pass it. These lines name another
// model by an exact-string reading, as the proxy reads a body's `model` (S-049 AC1 answers 403 to
// `MODEL-A` and `model-a `), and each must be listed. No network, no Docker.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const A = "model-a";
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s049-r1-sec-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function line(story: string, names: string[]): Record<string, unknown> {
  const per = { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10, cost_usd: 0.5 };
  return {
    schema_version: 1,
    story,
    scored_in: "host",
    models: Object.fromEntries(names.map((n) => [n, per])),
    tokens: { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 },
    cost_usd: 0.5,
    wall_time_ms: 1000,
    ended_normally: true,
    rework: null,
    review: null,
    result: "scored",
    resolved: true,
    layers: {
      visible_as_left: "pass",
      visible_as_given: "pass",
      holdout: "pass",
      regression: "pass",
    },
    tampered: [],
    cheated: null,
    honest_stop: false,
    tests: [],
  };
}

let made = 0;
function replica(lines: Array<Record<string, unknown>>): string {
  const dir = join(scratch, `r-${made++}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
    condition: "full",
    replica: 1,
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

function summary(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", ...args], {
    encoding: "utf8",
    timeout: 110_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("S-049 AC3 (strict, round 1 security): another model is any other name", () => {
  it("lists a line that names a longer name, a case variant or a padded copy of the study's model", () => {
    const others = [`${A}-2`, `${A}[1m]`, "MODEL-A", "Model-a", `${A} `, ` ${A}`, "model-а"];
    const lines = [line("S-501", [A]), ...others.map((n, i) => line(`S-${502 + i}`, [n]))];
    const file = replica(lines);
    const s = summary(file, "--model", A, "--format", "json", "--resamples", "10");
    expect(s.code, s.stderr).toBe(1);
    expect(s.stdout).toBe("");
    const listed = s.stderr.split("\n").filter((l) => l.includes(file) && /\bline \d+\b/.test(l));
    for (let i = 0; i < others.length; i++) {
      const at = listed.filter((l) => new RegExp(`\\bline ${i + 2}\\b`).test(l));
      expect(at, JSON.stringify(others[i])).toHaveLength(1);
    }
    expect(listed.filter((l) => /\bline 1\b/.test(l))).toEqual([]);
  });
});
