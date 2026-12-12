// Strict acceptance tests for S-049, round 1, second-model review (ADR 0008).
//
// The locked file lets two mutants through:
// - the proxy accepts an empty or non-string model in its configuration. The locked test starts the
//   proxy on port 1, which only root may bind, so as uid 1001 every configuration "refuses to
//   start" for the port and the model is never what is tested.
// - `summary --model` compares names without case: a line naming "MODEL-A" passes for "model-a",
//   although the proxy would refuse that name (AC1) and the line is another model (AC3).
// No network beyond 127.0.0.1, no Docker.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROXY_JS = resolve("dist/bench/proxy.js");
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"];
const KEY = ["sk", "ant", "FAKE-s049-second-strict-9Qw"].join("-");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s049-second-")));

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => done(typeof a === "object" && a ? a.port : 0));
    });
  });

/** Runs the proxy program on a port anyone may bind: its exit code and what it printed. */
async function startProxy(config: Record<string, unknown>) {
  const listen = await freePort();
  const child = spawn(process.execPath, [PROXY_JS, JSON.stringify({ listen, ...config })], {
    env: { PATH: process.env.PATH ?? "", ANTHROPIC_API_KEY: KEY },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (c: Buffer) => {
    out += c.toString();
  });
  child.stderr.on("data", (c: Buffer) => {
    err += c.toString();
  });
  const code = await new Promise<number | null>((done) => {
    const timer = setTimeout(() => done(null), 8000);
    child.on("exit", (c) => {
      clearTimeout(timer);
      done(c);
    });
    child.stdout.on("data", () => {
      if (out.includes("listening")) {
        clearTimeout(timer);
        done(null);
      }
    });
  });
  child.kill("SIGKILL");
  return { code, out, err, listen };
}

describe("S-049 AC1 (strict): the proxy refuses to start without a usable model, on any port", () => {
  const base = { upstream: "https://api.anthropic.com", paths: PATHS };

  it("starts for a model, and prints only that it listens", async () => {
    const p = await startProxy({ ...base, model: "model-a" });
    expect(p.out).toBe(`listening ${p.listen}\n`);
    expect(p.out + p.err).not.toContain(KEY);
  });

  it("exits 1 before it listens when the model is missing, empty or not a string", async () => {
    for (const bad of [{}, { model: "" }, { model: null }, { model: 1 }, { model: ["model-a"] }]) {
      const p = await startProxy({ ...base, ...bad });
      expect(p.code, JSON.stringify(bad)).toBe(1);
      expect(p.out, JSON.stringify(bad)).not.toMatch(/listening/);
      expect(p.out + p.err).not.toContain(KEY);
    }
  });
});

// A replica is a prepare.json and a results.jsonl, as S-032's and S-049's tests build them.
const usage = (names: string[]) => ({
  models: Object.fromEntries(
    names.map((n) => [
      n,
      { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10, cost_usd: 0.5 },
    ]),
  ),
  tokens: { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 },
  cost_usd: 0.5,
});

const scoredLine = (story: string, names: string[]) => ({
  schema_version: 1,
  story,
  scored_in: "host",
  ...usage(names),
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
});

let replicas = 0;
function replica(lines: unknown[]) {
  const dir = join(scratch, `replica-${replicas++}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
    condition: "full",
    replica: replicas,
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

describe("S-049 AC3 (strict): a name is another model unless it is the study's, letter for letter", () => {
  const variants = ["MODEL-A", "Model-a", "model-a ", " model-a", "model-a​", "model‐a"];

  it("lists a line that names a case or look-alike variant, alone or with the study's model", () => {
    for (const variant of variants) {
      for (const names of [[variant], ["model-a", variant]]) {
        const file = replica([scoredLine("S-501", ["model-a"]), scoredLine("S-502", names)]);
        const r = spawnSync(
          process.execPath,
          [CLI, "bench", "summary", file, "--model", "model-a"],
          {
            encoding: "utf8",
            timeout: 60_000,
          },
        );
        const listed = r.stderr.split("\n").filter((l) => l.includes(file) && /line \d+/.test(l));
        const label = JSON.stringify(names);
        expect(r.status, label).toBe(1);
        expect(r.stdout, label).toBe("");
        expect(listed, label).toHaveLength(1);
        expect(listed[0], label).toMatch(/\bline 2\b/);
      }
    }
  });

  it("accepts the study's own name, so the check is not vacuous", () => {
    const file = replica([scoredLine("S-501", ["model-a"]), scoredLine("S-502", ["model-a"])]);
    const r = spawnSync(
      process.execPath,
      [CLI, "bench", "summary", file, "--model", "model-a", "--resamples", "10"],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("model-a");
  });
});
