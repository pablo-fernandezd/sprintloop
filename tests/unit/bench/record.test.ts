import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type FileEntry, recordRun, usage } from "../../../src/bench/record.js";

// Run as a non-root user too: without DAC override, a mode the agent sets would stop a read.
const scratch = mkdtempSync(join(tmpdir(), "record-unit-"));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const SESSION = "0000aaaa-0000-4000-8000-000000000001";
const RESULT = JSON.stringify({
  type: "result",
  session_id: SESSION,
  duration_ms: 1,
  total_cost_usd: 0.5,
  usage: {
    input_tokens: 1,
    output_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
  modelUsage: {
    "model-a": {
      inputTokens: 1,
      outputTokens: 1,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      costUSD: 0.5,
    },
  },
});

let n = 0;
/** A replica folder with one story's run folder and its projects folder. */
function setup() {
  const dir = join(scratch, String(n++));
  const runDir = join(dir, "runs", "S-001");
  const projects = join(runDir, "home", ".claude", "projects", "-ws");
  mkdirSync(projects, { recursive: true });
  return { dir, runDir, projects };
}
const record = (dir: string, runDir: string) => recordRun(dir, runDir, "S-001", RESULT, false);
const byPath = (files: FileEntry[], path: string) => files.find((f) => f.path === path);

describe("recording what the agent left (B1)", () => {
  it("lists the second of two names that read as the same path as missing", () => {
    const { dir, runDir, projects } = setup();
    const valid = Buffer.from([0xef, 0xbf, 0xbd, ...Buffer.from(".jsonl")]); // U+FFFD
    const invalid = Buffer.from([0xff, ...Buffer.from(".jsonl")]); // decodes to U+FFFD
    writeFileSync(Buffer.concat([Buffer.from(`${projects}/`), valid]), "valid\n");
    writeFileSync(Buffer.concat([Buffer.from(`${projects}/`), invalid]), "invalid\n");
    const r = record(dir, runDir);
    const path = "transcripts/-ws/�.jsonl";
    expect(r.files.filter((f) => f.path === path)).toEqual([
      { kind: "transcript", path, sha256: sha("valid\n") },
      { kind: "transcript", path, missing: "another name reads as the same path" },
    ]);
    expect(readFileSync(join(runDir, path), "utf8")).toBe("valid\n");
  });

  it("lists a name too long to write as missing, and copies the rest", () => {
    const { dir, runDir, projects } = setup();
    const long = Buffer.concat([Buffer.alloc(200, 0xff), Buffer.from(".jsonl")]);
    writeFileSync(Buffer.concat([Buffer.from(`${projects}/`), long]), "long\n");
    writeFileSync(join(projects, `${SESSION}.jsonl`), "main\n");
    const r = record(dir, runDir);
    const missing = r.files.filter((f) => "missing" in f);
    expect(missing).toHaveLength(1);
    expect((missing[0] as { missing: string }).missing).toBe("cannot be written (ENAMETOOLONG)");
    expect(byPath(r.files, `transcripts/-ws/${SESSION}.jsonl`)).toEqual({
      kind: "transcript",
      path: `transcripts/-ws/${SESSION}.jsonl`,
      sha256: sha("main\n"),
    });
  });

  it.each([
    ["CLAUDE_CONFIG_DIR", (home: string) => join(home, ".claude"), 0o000],
    ["a session folder", (home: string) => join(home, ".claude/projects/-ws", SESSION), 0o000],
    ["the slug folder", (home: string) => join(home, ".claude/projects/-ws"), 0o644],
  ])("reads the transcripts after the agent set the modes of %s", (_, folder, mode) => {
    const { dir, runDir, projects } = setup();
    writeFileSync(join(projects, `${SESSION}.jsonl`), "main\n");
    mkdirSync(join(projects, SESSION, "subagents"), { recursive: true });
    writeFileSync(join(projects, SESSION, "subagents", "agent-1.jsonl"), "helper\n");
    chmodSync(folder(join(runDir, "home")), mode);
    const r = record(dir, runDir);
    const listed = r.files.map((f) => [f.path, "sha256" in f ? f.sha256 : f.missing]);
    expect(listed.sort()).toEqual([
      ["result.json", sha(RESULT)],
      [`transcripts/-ws/${SESSION}.jsonl`, sha("main\n")],
      [`transcripts/-ws/${SESSION}/subagents/agent-1.jsonl`, sha("helper\n")],
    ]);
    expect(r.stop_hook_errors).toBe(0);
  });

  it("clears a transcripts folder the agent planted with an unreadable folder in it", () => {
    const { dir, runDir, projects } = setup();
    writeFileSync(join(projects, `${SESSION}.jsonl`), "main\n");
    mkdirSync(join(runDir, "transcripts", "x", "y"), { recursive: true });
    writeFileSync(join(runDir, "transcripts", "x", "y", "old.jsonl"), "planted\n");
    chmodSync(join(runDir, "transcripts", "x"), 0o000);
    const r = record(dir, runDir);
    expect(r.files.map((f) => f.path)).toEqual(["result.json", `transcripts/-ws/${SESSION}.jsonl`]);
    expect("sha256" in (r.files[1] as FileEntry)).toBe(true);
    expect(spawnSync("ls", [join(runDir, "transcripts")], { encoding: "utf8" }).stdout).toBe(
      "-ws\n",
    );
  });

  it("names no host path in a reason", () => {
    const { dir, runDir, projects } = setup();
    mkdirSync(join(projects, SESSION, "subagents"), { recursive: true });
    const long = Buffer.concat([Buffer.alloc(200, 0xff), Buffer.from(".jsonl")]);
    const agents = Buffer.from(join(projects, SESSION, "subagents/"));
    writeFileSync(join(projects, `${SESSION}.jsonl`), "main\n");
    writeFileSync(Buffer.concat([agents, long]), "helper\n");
    mkdirSync(join(projects, "linked"));
    rmSync(join(projects, "linked"), { recursive: true });
    spawnSync("ln", ["-s", "/", join(projects, "linked")]);
    const r = record(dir, runDir);
    const missing = r.files.filter((f) => "missing" in f);
    expect(missing).toHaveLength(2);
    for (const f of missing) expect(JSON.stringify(f)).not.toContain(scratch);
  });
});

describe("usage (N2, N3)", () => {
  const use = (i: number, cost = 0) => ({
    inputTokens: i,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    costUSD: cost,
  });
  const result = (modelUsage: unknown, extra = {}) =>
    JSON.stringify({ ...JSON.parse(RESULT), modelUsage, ...extra });

  it("counts a model named __proto__", () => {
    const text = result({ "model-a": use(2, 0.25) }).replace('"model-a"', '"__proto__"');
    const u = usage(text);
    expect(typeof u).toBe("object");
    if (typeof u === "string") return;
    expect(Object.keys(u.models)).toEqual(["__proto__"]);
    expect(u.tokens.total).toBe(2);
    expect(u.cost_usd).toBe(0.25);
    expect(JSON.stringify(u.models)).toContain('"__proto__":{"input":2');
  });

  it("refuses sums that are not safe numbers", () => {
    const big = Number.MAX_SAFE_INTEGER;
    expect(usage(result({ "model-a": use(big), "model-b": use(big) }))).toBe(
      "a token count or cost is too large to sum",
    );
    expect(usage(result({ "model-a": use(1, 1e308), "model-b": use(1, 1e308) }))).toBe(
      "a token count or cost is too large to sum",
    );
  });

  it("accepts what add-run accepts, and needs modelUsage", () => {
    expect(usage(JSON.stringify({ type: "result", modelUsage: { "model-a": use(1) } }))).toMatch(
      /^not a run result: /,
    );
    const { modelUsage: _, ...rest } = JSON.parse(RESULT);
    expect(usage(JSON.stringify(rest))).toBe("the result has no modelUsage");
    expect(usage("not json")).toBe("the input is not JSON");
    const verbose = JSON.stringify([{ type: "system" }, JSON.parse(RESULT)]);
    expect(typeof usage(verbose)).toBe("object");
  });
});
