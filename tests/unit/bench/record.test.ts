import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ENTRY_LIMIT,
  type FileEntry,
  PATHS_LIMIT,
  recordRun,
  usage,
} from "../../../src/bench/record.js";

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
const record = (dir: string, runDir: string, out = RESULT, timedOut = false) =>
  recordRun(dir, runDir, "S-001", out, timedOut).fields;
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

const records = (dir: string) => {
  mkdirSync(join(dir, "records", ".sprint", "stories"), { recursive: true });
  const story = readFileSync("tests/fixtures/locked/S-028/sprint/stories/S-001.md");
  writeFileSync(join(dir, "records", ".sprint", "stories", "S-001.md"), story);
};

describe("the run folder itself (round 2, N2)", () => {
  it("never follows a run folder that is a link, and records it as lost", () => {
    const { dir, runDir, projects } = setup();
    writeFileSync(join(projects, `${SESSION}.jsonl`), "main\n");
    const target = join(dir, "elsewhere");
    renameSync(runDir, target);
    mkdirSync(join(target, "transcripts", "keep"), { recursive: true });
    symlinkSync(target, runDir);
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.writable).toBe(true);
    expect(lstatSync(runDir).isDirectory()).toBe(true);
    expect(r.fields.files).toEqual([
      { kind: "result", path: "result.json", sha256: sha(RESULT) },
      {
        kind: "transcript",
        path: "transcripts",
        missing: "the run folder was a symbolic link: never followed",
      },
    ]);
    expect(r.fields.stop_hook_errors).toBe(null);
    expect(readdirSync(target).sort()).toEqual(["home", "transcripts"]);
    expect(readdirSync(join(target, "transcripts"))).toEqual(["keep"]);
    expect(readFileSync(join(runDir, "result.json"), "utf8")).toBe(RESULT);
  });

  it("records a removed run folder as lost and makes it again", () => {
    const { dir, runDir } = setup();
    rmSync(runDir, { recursive: true });
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.writable).toBe(true);
    expect(r.fields.files[1]).toEqual({
      kind: "transcript",
      path: "transcripts",
      missing: "the run folder was removed",
    });
    expect(readFileSync(join(runDir, "result.json"), "utf8")).toBe(RESULT);
  });

  it("gives back the modes of runs/ and records the transcripts", () => {
    const { dir, runDir, projects } = setup();
    writeFileSync(join(projects, `${SESSION}.jsonl`), "main\n");
    chmodSync(join(dir, "runs"), 0o000);
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.writable).toBe(true);
    expect(r.fields.files.map((f) => f.path)).toEqual([
      "result.json",
      `transcripts/-ws/${SESSION}.jsonl`,
    ]);
  });

  it("writes nothing through runs/ when it is a link", () => {
    const { dir, runDir } = setup();
    const target = join(dir, "runs-elsewhere");
    renameSync(join(dir, "runs"), target);
    symlinkSync(target, join(dir, "runs"));
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.writable).toBe(false);
    expect(r.fields.files[0]).toEqual({
      kind: "result",
      path: "result.json",
      missing: "runs/ is not a folder",
    });
    expect(readdirSync(join(target, "S-001"))).toEqual(["home"]);
    expect(r.why).toBe("runs/ is not a folder");
  });

  it("replaces a file left in place of the run folder, and says what it was", () => {
    const { dir, runDir } = setup();
    rmSync(runDir, { recursive: true });
    writeFileSync(runDir, "planted\n");
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.writable).toBe(true);
    expect(r.why).toBe("the run folder is not a folder");
    expect(lstatSync(runDir).isDirectory()).toBe(true);
  });

  it("appends no run line when the manifest cannot be written (runs/ is a link)", () => {
    const { dir, runDir } = setup();
    records(dir);
    const target = join(dir, "runs-elsewhere");
    renameSync(join(dir, "runs"), target);
    symlinkSync(target, join(dir, "runs"));
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.fields.usage_error).toBe(null);
    expect(r.appendRun()).toBe(false);
    expect(existsSync(join(dir, "records", ".sprint", "ledger.jsonl"))).toBe(false);
  });
});

describe("usage_error and the run line (round 2, N1 and N4)", () => {
  it("says why there is no usage, and appends no run line", () => {
    const { dir, runDir } = setup();
    records(dir);
    const empty = RESULT.replace('"model-a"', '""');
    const cases: Array<[string, boolean, string]> = [
      [empty, false, "a model has no name"],
      [RESULT, true, "the run timed out"],
      ["{", false, "the input is not JSON"],
    ];
    for (const [out, timedOut, why] of cases) {
      const r = recordRun(dir, runDir, "S-001", out, timedOut);
      expect(r.fields.usage_error).toBe(why);
      expect([r.fields.models, r.fields.tokens, r.fields.cost_usd]).toEqual([{}, null, null]);
      expect(r.appendRun()).toBe(false);
    }
    expect(existsSync(join(dir, "records", ".sprint", "ledger.jsonl"))).toBe(false);
  });

  it("has no usage_error with good usage, and appends the line only when asked", () => {
    const { dir, runDir } = setup();
    records(dir);
    const r = recordRun(dir, runDir, "S-001", RESULT, false);
    expect(r.fields.usage_error).toBe(null);
    expect(r.fields.ledger_run).toBe(false);
    expect(r.fields.tokens?.total).toBe(2);
    const ledger = join(dir, "records", ".sprint", "ledger.jsonl");
    expect(existsSync(ledger)).toBe(false);
    expect(r.appendRun()).toBe(true);
    const lines = readFileSync(ledger, "utf8").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l).session_id)).toEqual([SESSION]);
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

describe("S-031, round 7 of #169: no review or rework output over 1 MiB is held for its line", () => {
  const big = JSON.stringify({ ...JSON.parse(RESULT), padding: "x".repeat(1024 * 1024) });

  it("gives a review or rework output over 1 MiB no ledger line, and a writer's output keeps it", () => {
    for (const role of ["reviewer", "rework", "writer"] as const) {
      const { dir, runDir } = setup();
      records(dir);
      const r = recordRun(dir, runDir, "S-001", big, false, role);
      expect(r.fields.usage_error, role).toBe(null);
      expect(r.fields.tokens?.total, role).toBe(2);
      expect(r.appendRun(), role).toBe(role === "writer");
    }
  });

  it("prints no error for the line it leaves out", () => {
    const { dir, runDir } = setup();
    records(dir);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(recordRun(dir, runDir, "S-001", big, false, "rework").appendRun()).toBe(false);
      expect(said).not.toHaveBeenCalled();
    } finally {
      said.mockRestore();
    }
  });

  it("still prints a real error of a review or rework run's line", () => {
    for (const role of ["reviewer", "rework"] as const) {
      const { dir, runDir } = setup();
      records(dir);
      mkdirSync(join(dir, "records", ".sprint", "ledger.jsonl")); // a folder: no line fits there
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(recordRun(dir, runDir, "S-001", RESULT, false, role).appendRun(), role).toBe(false);
        expect(said.mock.calls.flat().join("\n"), role).toMatch(/ledger add-run/);
      } finally {
        said.mockRestore();
      }
    }
  });

  it("keeps a review's output of up to 1 MiB for its line", () => {
    const { dir, runDir } = setup();
    records(dir);
    const r = recordRun(dir, runDir, "S-001", RESULT, false, "reviewer");
    expect(r.appendRun()).toBe(true);
  });
});

describe("the line printed for a recorded run (S-069)", () => {
  it("shows the result's session_id on one line, cut, and records it as given", () => {
    const { dir, runDir } = setup();
    const records = join(dir, "records");
    mkdirSync(join(records, ".sprint", "stories"), { recursive: true });
    writeFileSync(
      join(records, ".sprint", "stories", "S-001.md"),
      '---\nid: S-001\ntitle: "T"\nepic: E1\nstatus: in_progress\nrisk: low\nsprint: 1\ndepends_on: []\nscope:\n  include: ["src/**"]\n---\n',
    );
    const id = `a\n::b##[c\u202E${"x".repeat(100)}`;
    const said: unknown[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line) => said.push(line));
    try {
      const out = JSON.stringify({ ...JSON.parse(RESULT), session_id: id });
      expect(recordRun(dir, runDir, "S-001", out, false).appendRun()).toBe(true);
    } finally {
      log.mockRestore();
    }
    const shown = `a?:\u2060:b#\u2060#[c?${"x".repeat(70)}…`;
    expect(said).toEqual([`Recorded run ${shown} for S-001 in .sprint/ledger.jsonl.`]);
    const line = readFileSync(join(records, ".sprint", "ledger.jsonl"), "utf8");
    expect(JSON.parse(line).session_id).toBe(id);
  });
});

describe("S-080: what a run's files list of its transcripts is bounded", () => {
  const left = (files: FileEntry[]) => {
    const last = files.at(-1) as { path: string; missing?: string };
    return last.path === "transcripts" ? Number.parseInt(last.missing as string, 10) : 0;
  };

  it("keeps the first names, copies only those and counts the rest", () => {
    const { dir, runDir, projects } = setup();
    const name = (i: number) => `${String(i).padStart(4, "0")}.jsonl`;
    for (let i = ENTRY_LIMIT + 6; i >= 0; i--) writeFileSync(join(projects, name(i)), "");
    const { files } = record(dir, runDir);
    expect(files).toHaveLength(ENTRY_LIMIT + 2);
    expect(files.at(1)?.path).toBe(`transcripts/-ws/${name(0)}`);
    expect(files.at(-2)?.path).toBe(`transcripts/-ws/${name(ENTRY_LIMIT - 1)}`);
    expect(left(files)).toBe(7);
    expect(readdirSync(join(runDir, "transcripts", "-ws"))).toHaveLength(ENTRY_LIMIT);
  });

  it("stops at the size of the paths as the manifest holds them, and lists none after", () => {
    const { dir, runDir, projects } = setup();
    // Each of these bytes is six characters in JSON.
    const long = "\u0001".repeat(240);
    for (let i = 100; i < 700; i++) writeFileSync(join(projects, `${long}${i}.jsonl`), "");
    writeFileSync(join(projects, "z.jsonl"), ""); // short enough to fit, but after the stop
    const { files } = record(dir, runDir);
    const listed = files.filter((f) => f.path.startsWith("transcripts/"));
    const size = listed.reduce((sum, f) => sum + JSON.stringify(f.path).length, 0);
    expect(size).toBeLessThanOrEqual(PATHS_LIMIT);
    expect(size).toBeGreaterThan(PATHS_LIMIT - 2000);
    expect(byPath(files, "transcripts/-ws/z.jsonl")).toBeUndefined();
    expect(listed.length + left(files)).toBe(601);
  });

  it("counts the paths in bytes, not in characters", () => {
    const { dir, runDir, projects } = setup();
    const long = "€".repeat(80);
    const agents = join(projects, "..", long, long, "subagents");
    mkdirSync(agents, { recursive: true });
    for (let i = 100; i < 1000; i++) writeFileSync(join(agents, `${long}${i}.jsonl`), "");
    const { files } = record(dir, runDir);
    const listed = files.filter((f) => f.path.startsWith("transcripts/"));
    const size = listed.reduce((sum, f) => sum + Buffer.byteLength(JSON.stringify(f.path)), 0);
    expect(size).toBeLessThanOrEqual(PATHS_LIMIT);
    expect(size).toBeGreaterThan(PATHS_LIMIT - 1000);
    expect(listed.length + left(files)).toBe(900);
  });

  it("says one transcript for one", () => {
    const { dir, runDir, projects } = setup();
    for (let i = 0; i <= ENTRY_LIMIT; i++) writeFileSync(join(projects, `${i}.jsonl`), "");
    expect(record(dir, runDir).files.at(-1)).toMatchObject({
      missing: expect.stringMatching(/^1 more transcript neither copied nor listed/),
    });
  });
});
