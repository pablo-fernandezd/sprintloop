// Reviewer-written strict acceptance tests for S-049 (ADR 0008), round 1, clean-context review.
// They assert only what S-049's criteria already require, where the locked tests let a mutant
// through:
// - AC3: "a result line's `models` names another model" is any name that is not the study's,
//   compared as it is. A name that only starts with the study's, is a prefix of it, differs in
//   case or carries a space is another model: the summary lists the line as a problem and prints
//   no table, instead of a row of its own for that replica. The locked tests use only `model-a`
//   and `model-b`, so a comparison by prefix, by case or after a trim passed them.
// - AC1: the model is part of the proxy's configuration, so the proxy refuses to start without
//   one (the locked test "refuses to start without the model, or with one that is not a non-empty
//   string" asserts it). That test listens on port 1, which a non-root user cannot bind, so as
//   such a user a proxy that ignored the model still exited before it listened and passed. Here
//   the port is a free one above 1024, and a configuration with the model shows that it is
//   bindable.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROXY_JS = resolve("dist/bench/proxy.js");
const UPSTREAM = "https://api.anthropic.com";
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"];
// An obviously fake key, assembled at run time (docs/security/secure-coding.md, 6).
const KEY = ["sk", "ant", "FAKE-s049-strict-key-never-real-7Qp"].join("-");

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s049-strict-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// ---------------------------------------------------------------------------------------------
// AC3

type Line = Record<string, unknown>;
function scoredLine(story: string, names: string[]): Line {
  return {
    schema_version: 1,
    story,
    scored_in: "host",
    models: Object.fromEntries(
      names.map((n) => [
        n,
        { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10, cost_usd: 0.5 },
      ]),
    ),
    tokens: {
      input: 10 * names.length,
      output: 0,
      cache_creation: 0,
      cache_read: 0,
      total: 10 * names.length,
    },
    cost_usd: 0.5 * names.length,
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

let replicas = 0;
function replica(condition: string, number: number, lines: Line[]): string {
  const dir = join(scratch, `replica-${replicas++}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "strict-sprint", commit: "ef".repeat(20) },
    condition,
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

function summary(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", ...args], {
    encoding: "utf8",
    timeout: 110_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const listed = (stderr: string, file: string) =>
  stderr.split("\n").filter((l) => l.includes(file) && /\bline \d+\b/.test(l));

describe("S-049 AC3 (strict): another model is any other name, compared as it is", () => {
  const A = "model-a";
  // Each is another model's name, not the study's: longer, a prefix, another case, a space.
  const OTHERS = ["model-a-2", "model", "Model-A", "MODEL-A", "model-a ", " model-a"];

  it("lists the line that names it as a problem and prints no table, for each such name", () => {
    for (const other of OTHERS) {
      const one = replica("full", 1, [scoredLine("S-501", [A]), scoredLine("S-502", [A])]);
      const two = replica("full", 2, [scoredLine("S-501", [A]), scoredLine("S-502", [other])]);
      const s = summary(one, two, "--model", A, "--format", "json", "--resamples", "10");
      expect(s.code, `${JSON.stringify(other)}: ${s.stdout}`).toBe(1);
      expect(s.stdout, JSON.stringify(other)).toBe("");
      expect(listed(s.stderr, one), JSON.stringify(other)).toEqual([]);
      const lines = listed(s.stderr, two);
      expect(lines, JSON.stringify(other)).toHaveLength(1);
      expect(lines[0], JSON.stringify(other)).toMatch(/\bline 2\b/);
    }
  });

  it("lists it with the study's model on the same line too", () => {
    for (const other of OTHERS) {
      const one = replica("baseline", 1, [scoredLine("S-501", [A]), scoredLine("S-502", [A])]);
      const two = replica("baseline", 2, [
        scoredLine("S-501", [A, other]),
        scoredLine("S-502", [A]),
      ]);
      const s = summary(one, two, "--model", A, "--resamples", "10");
      expect(s.code, JSON.stringify(other)).toBe(1);
      expect(s.stdout, JSON.stringify(other)).toBe("");
      const lines = listed(s.stderr, two);
      expect(lines, JSON.stringify(other)).toHaveLength(1);
      expect(lines[0], JSON.stringify(other)).toMatch(/\bline 1\b/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC1

const freePort = () =>
  new Promise<number>((done) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => done(typeof a === "object" && a ? a.port : 0));
    });
  });

/** Runs the proxy program until it exits or prints that it listens (then kills it). */
function startOnce(config: unknown) {
  return new Promise<{ code: number | null; out: string; listened: boolean }>((done) => {
    const p = spawn(process.execPath, [PROXY_JS, JSON.stringify(config)], {
      env: { PATH: process.env.PATH ?? "", ANTHROPIC_API_KEY: KEY },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let listened = false;
    const timer = setTimeout(() => p.kill("SIGKILL"), 20_000);
    p.stdout.on("data", (c: Buffer) => {
      out += c.toString();
      if (/^listening \d+$/m.test(out)) {
        listened = true;
        p.kill("SIGKILL");
      }
    });
    p.stderr.on("data", (c: Buffer) => {
      out += c.toString();
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out, listened });
    });
  });
}

describe("S-049 AC1 (strict): the proxy refuses to start without the study's model", () => {
  it("exits before it listens on a port it could bind, without the model or with a bad one", async () => {
    const port = await freePort();
    const config = { listen: port, upstream: UPSTREAM, paths: PATHS };
    // The control: the same configuration with the model listens, so the port is bindable.
    const good = await startOnce({ ...config, model: "model-a" });
    expect(good.listened, good.out).toBe(true);
    for (const bad of [
      config,
      { ...config, model: "" },
      { ...config, model: null },
      { ...config, model: 1 },
      { ...config, model: ["model-a"] },
    ]) {
      const r = await startOnce(bad);
      expect(r.listened, JSON.stringify(bad)).toBe(false);
      expect(r.code, JSON.stringify(bad)).toBe(1);
      expect(r.out).not.toContain(KEY);
    }
  }, 120_000);
});
