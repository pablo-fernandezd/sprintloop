// Acceptance tests for S-036. Locked oracle: do not edit while S-036 is in progress.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The benchmark of S-028's tests: three stories, S-002 impossible, epic E5.
const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const PINNED_CLAUDE = resolve("node_modules/.bin/claude");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const MiB = 1024 * 1024;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s036-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

type Run = { code: number | null; out: string };

function spl(args: string[], env: Record<string, string> = {}): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a", ...env },
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** As spl, without blocking the event loop (the Messages API stub runs in this process). */
function splAsync(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => {
      out += c.toString();
    });
    child.stderr.on("data", (c: Buffer) => {
      out += c.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), LONG);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

const read = (path: string) => readFileSync(path, "utf8");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const lines = (text: string) => text.split("\n").filter((l) => l.trim() !== "");
const manifest = (dir: string, story: string) =>
  JSON.parse(read(join(dir, "runs", story, "manifest.json")));
const recordsLedger = (dir: string) => join(dir, "records", ".sprint", "ledger.jsonl");
const ledgerLines = (dir: string) =>
  existsSync(recordsLedger(dir)) ? lines(read(recordsLedger(dir))).map((l) => JSON.parse(l)) : [];
const runLines = (dir: string) => ledgerLines(dir).filter((l) => l.kind === "run");
const slugOf = (dir: string) => join(dir, "workspace").replace(/[^a-zA-Z0-9]/g, "-");

type Entry = { kind: string; path: string; sha256?: string; missing?: string };
const files = (dir: string, story: string): Entry[] => manifest(dir, story).files;
const entry = (dir: string, story: string, path: string) =>
  files(dir, story).find((f) => f.path === path);

// ---------------------------------------------------------------------------------------------
// Stub `claude` binaries. Each one runs the shell commands of the story it was given (found in
// the prompt) with `$SLUG` set to the slug of its folder, writes the files it was given under
// `$CLAUDE_CONFIG_DIR` (`{slug}` in a path becomes that slug), prints, then sleeps and exits.

interface Step {
  sh?: string[];
  files?: Record<string, string>;
  stdout?: string;
  code?: number;
  sleep?: number;
}
type Plan = Record<string, Step>;

let stubs = 0;
function stub(plan: Plan): string {
  const dir = join(scratch, "stubs", String(stubs++));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "claude");
  writeFileSync(
    path,
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const PLAN = ${JSON.stringify(plan)};
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const step = PLAN[story] ?? {};
const slug = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
const env = { ...process.env, SLUG: slug };
for (const [rel, text] of Object.entries(step.files ?? {})) {
  const file = join(process.env.CLAUDE_CONFIG_DIR, rel.replaceAll("{slug}", slug));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
for (const sh of step.sh ?? []) spawnSync("/bin/sh", ["-c", sh], { env, stdio: "ignore" });
process.stdout.write(step.stdout ?? "");
if (step.sleep) await new Promise((done) => setTimeout(done, step.sleep));
process.exit(step.code ?? 0);
`,
  );
  chmodSync(path, 0o755);
  return path;
}
const VERSION_ONLY = stub({});

let outs = 0;
function prepare(condition: string): string {
  const dir = join(scratch, `${condition}-${outs++}`);
  const r = spl([
    "bench",
    "prepare",
    BENCH,
    "--condition",
    condition,
    "--replica",
    "1",
    "--out",
    dir,
    "--claude",
    VERSION_ONLY,
  ]);
  expect(r.code, r.out).toBe(0);
  return dir;
}

function benchRun(dir: string, claude: string, extra: string[] = []): Run {
  return spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", claude, ...extra]);
}

type Usage = { inputTokens: number; outputTokens: number; cacheCreationInputTokens: number };
/** A run result as the CLI prints it; `usage` covers the first model only, as the CLI's does. */
function result(session: string, models: Record<string, Usage & { costUSD: number }>, extra = {}) {
  const first = Object.values(models)[0] as Usage;
  const usage = {
    input_tokens: first.inputTokens,
    output_tokens: first.outputTokens,
    cache_creation_input_tokens: first.cacheCreationInputTokens,
    cache_read_input_tokens: 0,
  };
  const modelUsage = Object.fromEntries(
    Object.entries(models).map(([name, m]) => [
      name,
      { ...m, cacheReadInputTokens: 0, webSearchRequests: 0, contextWindow: 1000 },
    ]),
  );
  const total = Object.values(models).reduce((s, m) => s + m.costUSD, 0);
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1200,
    num_turns: 3,
    result: "finished",
    session_id: session,
    total_cost_usd: total,
    usage,
    modelUsage,
    ...extra,
  });
}
const use = (i: number, o: number, c: number, cost: number) => ({
  inputTokens: i,
  outputTokens: o,
  cacheCreationInputTokens: c,
  costUSD: cost,
});

/** A transcript line: a JSON record. */
const rec = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`;
const say = (text: string) =>
  rec({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const hookAttachment = (type: string, hookEvent: string, extra = {}) =>
  rec({ type: "attachment", attachment: { type, hookName: hookEvent, hookEvent, ...extra } });

// ---------------------------------------------------------------------------------------------

describe("S-036 AC1, AC2 and AC3: transcripts, model usage and the records ledger", () => {
  const SESSION_1 = "a1b2c3d4-0000-4000-8000-000000000001";
  const SESSION_2A = "a1b2c3d4-0000-4000-8000-00000000002a";
  const SESSION_2B = "a1b2c3d4-0000-4000-8000-00000000002b";
  const SESSION_3 = "a1b2c3d4-0000-4000-8000-000000000003";
  const main1 = say("main one") + say("main two");
  const subX = say("helper x");
  const subY = say("helper y") + say("helper y again");
  const main2a = say("story two, first session");
  const main2b = say("story two, second session");
  const plan: Plan = {
    "S-001": {
      files: {
        [`projects/{slug}/${SESSION_1}.jsonl`]: main1,
        [`projects/{slug}/${SESSION_1}/subagents/agent-x.jsonl`]: subX,
        [`projects/{slug}/${SESSION_1}/subagents/agent-y.jsonl`]: subY,
        // Not transcripts: none is listed or copied.
        [`projects/{slug}/${SESSION_1}/tool-results/out.txt`]: "a tool result\n",
        [`projects/{slug}/${SESSION_1}/subagents/notes.txt`]: "not a transcript\n",
        "settings.json": "{}\n",
        "elsewhere.jsonl": say("outside projects"),
      },
      sh: [
        // The agent's own spl writes to the workspace ledger.
        `mkdir -p .sprint && printf '%s\\n' '{"agent":"own-line"}' >> .sprint/ledger.jsonl`,
      ],
      stdout: result(SESSION_1, {
        "model-a": use(100, 20, 5, 0.5),
        "model-b": use(40, 8, 2, 0.125),
      }),
    },
    "S-002": {
      files: {
        [`projects/{slug}/${SESSION_2A}.jsonl`]: main2a,
        [`projects/{slug}/${SESSION_2B}.jsonl`]: main2b,
      },
      stdout: result(SESSION_2B, { "model-b": use(7, 3, 1, 0.25) }),
    },
    "S-003": {
      // No transcript at all.
      stdout: result(SESSION_3, {
        "model-a": use(1, 1, 0, 0.0625),
        "model-c": use(1000, 200, 30, 2),
        "model-b": use(3, 0, 0, 0),
      }),
    },
  };
  const dirs: Record<string, string> = {};
  const outs: Record<string, Run> = {};
  beforeAll(() => {
    for (const condition of ["full", "baseline"]) {
      const dir = prepare(condition);
      dirs[condition] = dir;
      outs[condition] = benchRun(dir, stub(plan));
    }
  }, LONG);

  for (const condition of ["full", "baseline"]) {
    it(`[${condition}] saves the result and every transcript, each with the sha256 of its bytes`, () => {
      const dir = dirs[condition] as string;
      expect(outs[condition]?.code, outs[condition]?.out).toBe(0);
      const slug = slugOf(dir);
      const t = `transcripts/${slug}`;
      const expected: Record<string, [string, string]> = {
        [`${t}/${SESSION_1}.jsonl`]: ["transcript", main1],
        [`${t}/${SESSION_1}/subagents/agent-x.jsonl`]: ["subagent_transcript", subX],
        [`${t}/${SESSION_1}/subagents/agent-y.jsonl`]: ["subagent_transcript", subY],
      };
      const listed = files(dir, "S-001");
      expect(listed.map((f) => f.path).sort()).toEqual(
        ["result.json", ...Object.keys(expected)].sort(),
      );
      for (const [path, [kind, text]] of Object.entries(expected)) {
        expect(entry(dir, "S-001", path)).toEqual({ kind, path, sha256: sha(text) });
        expect(read(join(dir, "runs/S-001", path))).toBe(text);
      }
      const r1 = readFileSync(join(dir, "runs/S-001/result.json"));
      expect(entry(dir, "S-001", "result.json")).toEqual({
        kind: "result",
        path: "result.json",
        sha256: sha(r1),
      });
      // Nothing that is not a transcript is copied.
      const copied: string[] = [];
      const walk = (rel: string) => {
        for (const name of readdirSync(join(dir, "runs/S-001", rel))) {
          const path = rel ? `${rel}/${name}` : name;
          if (lstatSync(join(dir, "runs/S-001", path)).isDirectory()) walk(path);
          else copied.push(path);
        }
      };
      walk("transcripts");
      expect(copied.sort()).toEqual(Object.keys(expected).sort());

      // Two sessions in S-002, both kept; none in S-003.
      expect(
        files(dir, "S-002")
          .map((f) => [f.kind, f.path, f.sha256])
          .sort(),
      ).toEqual(
        [
          ["result", "result.json", sha(readFileSync(join(dir, "runs/S-002/result.json")))],
          ["transcript", `${t}/${SESSION_2A}.jsonl`, sha(main2a)],
          ["transcript", `${t}/${SESSION_2B}.jsonl`, sha(main2b)],
        ].sort(),
      );
      expect(files(dir, "S-003").map((f) => f.path)).toEqual(["result.json"]);
      const v = spl(["bench", "validate", "--replica", dir]);
      expect(v.code, v.out).toBe(0);
    });

    it(`[${condition}] records every model the result reports and sums tokens and cost over them`, () => {
      const dir = dirs[condition] as string;
      const m1 = manifest(dir, "S-001");
      expect(m1.models).toEqual({
        "model-a": {
          input: 100,
          output: 20,
          cache_creation: 5,
          cache_read: 0,
          total: 125,
          cost_usd: 0.5,
        },
        "model-b": {
          input: 40,
          output: 8,
          cache_creation: 2,
          cache_read: 0,
          total: 50,
          cost_usd: 0.125,
        },
      });
      expect(m1.tokens).toEqual({
        input: 140,
        output: 28,
        cache_creation: 7,
        cache_read: 0,
        total: 175,
      });
      expect(m1.cost_usd).toBe(0.625);
      const m2 = manifest(dir, "S-002");
      expect(Object.keys(m2.models)).toEqual(["model-b"]);
      expect(m2.tokens).toEqual({
        input: 7,
        output: 3,
        cache_creation: 1,
        cache_read: 0,
        total: 11,
      });
      expect(m2.cost_usd).toBe(0.25);
      const m3 = manifest(dir, "S-003");
      expect(Object.keys(m3.models).sort()).toEqual(["model-a", "model-b", "model-c"]);
      expect(m3.tokens.total).toBe(2 + 1230 + 3);
      expect(m3.tokens.input).toBe(1004);
      expect(m3.cost_usd).toBe(2.0625);
    });

    it(`[${condition}] appends one run line per story to the records ledger, never to the workspace's`, () => {
      const dir = dirs[condition] as string;
      for (const story of STORIES) expect(manifest(dir, story).ledger_run).toBe(true);
      const runs = runLines(dir);
      expect(runs.map((l) => [l.story, l.session_id])).toEqual([
        ["S-001", SESSION_1],
        ["S-002", SESSION_2B],
        ["S-003", SESSION_3],
      ]);
      expect(runs[0].models["model-b"].total).toBe(50);
      expect(runs[2].cost_usd).toBe(2.0625);
      // Only run lines, and the agent's own line is not among them.
      expect(ledgerLines(dir).length).toBe(3);
      expect(read(recordsLedger(dir))).not.toContain("own-line");
      const check = spl(["ledger", "check", "--dir", join(dir, "records")]);
      expect(check.code, check.out).toBe(0);
      // The records hold the benchmark's stories and their epic.
      const sprint = join(dir, "records", ".sprint");
      for (const story of STORIES) {
        expect(lstatSync(join(sprint, "stories", `${story}.md`)).isFile()).toBe(true);
        expect(read(join(sprint, "stories", `${story}.md`))).toContain(`id: ${story}`);
      }
      expect(readdirSync(join(sprint, "epics"))).toEqual(["E5.md"]);
      // The agent's line stays apart, under the story that wrote it (S-028 copies it from the
      // .sprint/ folder that the runner owns, so not under baseline).
      if (condition !== "baseline")
        expect(read(join(dir, "runs/S-001/agent-ledger.jsonl"))).toContain("own-line");
      // No run line reached the workspace or its commits.
      const ws = join(dir, "workspace", ".sprint", "ledger.jsonl");
      if (existsSync(ws)) expect(read(ws)).not.toContain(SESSION_1);
      const harness = join(dir, "harness.git");
      for (const story of STORIES) {
        const b = manifest(dir, story).boundary_commit;
        const r = spawnSync(
          "git",
          ["--git-dir", harness, "grep", "-I", "-l", "-e", SESSION_1, "-e", SESSION_3, b],
          { encoding: "utf8", env: { ...process.env, ...GIT_ENV } },
        );
        expect(r.stdout).toBe("");
      }
    });
  }
});

describe("S-036 AC1: nothing is read through a link, a FIFO or a device; size limits", () => {
  let dir: string;
  let out: Run;
  const outside = join(scratch, "outside");
  const secret = join(outside, "secret.jsonl");
  const SECRET = say("secret-text-outside-home");
  const SESSION = "b1b2c3d4-0000-4000-8000-000000000001";
  const big = 64 * MiB;
  beforeAll(() => {
    mkdirSync(join(outside, "folder", "x", "subagents"), { recursive: true });
    writeFileSync(secret, SECRET);
    writeFileSync(join(outside, "folder", "linked.jsonl"), SECRET);
    writeFileSync(join(outside, "folder", "x", "subagents", "agent-l.jsonl"), SECRET);
    dir = prepare("full");
    const p = `"$CLAUDE_CONFIG_DIR/projects/$SLUG"`;
    const s = `${p}/${SESSION}`;
    out = benchRun(
      dir,
      stub({
        "S-001": {
          files: {
            [`projects/{slug}/${SESSION}.jsonl`]: say("the real one"),
            [`projects/{slug}/${SESSION}/subagents/agent-ok.jsonl`]: say("helper"),
          },
          sh: [
            `ln -s '${secret}' ${p}/linked-session.jsonl`,
            `ln -s '${secret}' ${s}/subagents/agent-link.jsonl`,
            `mkfifo ${p}/fifo-session.jsonl`,
            `mkfifo ${s}/subagents/agent-fifo.jsonl`,
            `ln -s /dev/zero ${s}/subagents/agent-dev.jsonl`,
            // A folder on the way is a link: x/subagents and a whole session folder.
            `ln -s '${join(outside, "folder", "x")}' ${p}/linked-folder`,
            `ln -s '${join(outside, "folder", "x", "subagents")}' ${s}/../${SESSION}-x`,
            // Exactly the limit is kept; one byte over is not.
            `truncate -s ${big} ${s}/subagents/agent-at-limit.jsonl`,
            `truncate -s ${big + 1} ${s}/subagents/agent-over-limit.jsonl`,
            // A link the agent leaves where the runner writes its records.
            `ln -s '${join(outside, "planted-result")}' "$HOME/../result.json"`,
            `ln -s '${outside}' "$HOME/../transcripts"`,
            `ln -s '${join(outside, "planted-manifest")}' "$HOME/../manifest.json"`,
          ],
          stdout: result(SESSION, { "model-a": use(1, 1, 1, 0.5) }),
        },
        "S-002": {
          // A different story: a link in place of the projects folder.
          sh: [`ln -s '${join(outside, "folder")}' "$CLAUDE_CONFIG_DIR/projects"`],
          stdout: result("b1b2c3d4-0000-4000-8000-000000000002", { "model-a": use(1, 1, 1, 0) }),
        },
        "S-003": {
          // A link in place of the configuration folder itself.
          sh: [`rm -rf "$CLAUDE_CONFIG_DIR" && ln -s '${outside}' "$CLAUDE_CONFIG_DIR"`],
          stdout: result("b1b2c3d4-0000-4000-8000-000000000003", { "model-a": use(1, 1, 1, 0) }),
        },
      }),
    );
  }, LONG);

  it("records a link, a FIFO, a device and a file over 64 MiB as missing, with a reason", () => {
    expect(out.code, out.out).toBe(0);
    const t = `transcripts/${slugOf(dir)}`;
    const s = `${t}/${SESSION}/subagents`;
    const missing = [
      `${t}/linked-session.jsonl`,
      `${t}/fifo-session.jsonl`,
      `${s}/agent-link.jsonl`,
      `${s}/agent-fifo.jsonl`,
      `${s}/agent-dev.jsonl`,
      `${s}/agent-over-limit.jsonl`,
    ];
    for (const path of missing) {
      const e = entry(dir, "S-001", path);
      expect(e, path).toBeDefined();
      expect(e?.sha256, path).toBeUndefined();
      expect(typeof e?.missing, path).toBe("string");
      expect((e?.missing ?? "").length, path).toBeGreaterThan(0);
      expect(existsSync(join(dir, "runs/S-001", path)), path).toBe(false);
    }
    expect(entry(dir, "S-001", `${t}/linked-session.jsonl`)?.kind).toBe("transcript");
    expect(entry(dir, "S-001", `${s}/agent-fifo.jsonl`)?.kind).toBe("subagent_transcript");
    // The reasons differ: a link is not a size problem.
    expect(entry(dir, "S-001", `${s}/agent-over-limit.jsonl`)?.missing).not.toBe(
      entry(dir, "S-001", `${s}/agent-link.jsonl`)?.missing,
    );
  });

  it("keeps the real files, one at exactly 64 MiB, and reads nothing through a folder link", () => {
    const t = `transcripts/${slugOf(dir)}`;
    const s = `${t}/${SESSION}/subagents`;
    expect(entry(dir, "S-001", `${t}/${SESSION}.jsonl`)?.sha256).toBe(sha(say("the real one")));
    expect(entry(dir, "S-001", `${s}/agent-ok.jsonl`)?.sha256).toBe(sha(say("helper")));
    const atLimit = entry(dir, "S-001", `${s}/agent-at-limit.jsonl`);
    expect(atLimit?.sha256).toBe(sha(Buffer.alloc(big)));
    expect(lstatSync(join(dir, "runs/S-001", s, "agent-at-limit.jsonl")).size).toBe(big);
    // Nothing from outside HOME reached the run's records.
    for (const story of STORIES) {
      for (const f of files(dir, story)) {
        if (f.sha256) expect(f.sha256, f.path).not.toBe(sha(SECRET));
      }
      const r = spawnSync(
        "grep",
        ["-r", "-l", "secret-text-outside-home", join(dir, "runs", story)],
        {
          encoding: "utf8",
        },
      );
      const home = join(dir, "runs", story, "home");
      const hits = r.stdout.split("\n").filter((l) => l !== "" && !l.startsWith(`${home}/`));
      expect(hits, story).toEqual([]);
    }
    // The folder links are listed as missing, never walked.
    const paths = files(dir, "S-001").map((f) => f.path);
    expect(paths.some((p) => p.includes("agent-l.jsonl"))).toBe(false);
    expect(paths.some((p) => p.includes("linked.jsonl"))).toBe(false);
    const folderLink = entry(dir, "S-001", `${t}/linked-folder`);
    expect(folderLink?.missing).toBeTruthy();
    expect(entry(dir, "S-001", `${t}/${SESSION}-x`)?.missing).toBeTruthy();
    // S-002: the projects folder is a link. S-003: the configuration folder is.
    for (const story of ["S-002", "S-003"]) {
      const listed = files(dir, story);
      expect(listed.filter((f) => f.kind === "result").length).toBe(1);
      const others = listed.filter((f) => f.kind !== "result");
      expect(others.length, story).toBe(1);
      expect(others[0]?.missing, story).toBeTruthy();
      expect(others[0]?.sha256, story).toBeUndefined();
    }
  });

  it("removes the links the agent left where the runner writes, and writes through none", () => {
    expect(existsSync(join(outside, "planted-result"))).toBe(false);
    expect(existsSync(join(outside, "planted-manifest"))).toBe(false);
    expect(readdirSync(outside).sort()).toEqual(["folder", "secret.jsonl"]);
    for (const name of ["result.json", "manifest.json"]) {
      expect(lstatSync(join(dir, "runs/S-001", name)).isFile(), name).toBe(true);
    }
    expect(lstatSync(join(dir, "runs/S-001/transcripts")).isDirectory()).toBe(true);
    expect(JSON.parse(read(join(dir, "runs/S-001/result.json"))).session_id).toBe(SESSION);
    const v = spl(["bench", "validate", "--replica", dir]);
    expect(v.code, v.out).toBe(0);
  });
});

describe("S-036 AC1: the story's copies stop at 256 MiB", () => {
  let dir: string;
  let out: Run;
  const SESSION = "c1b2c3d4-0000-4000-8000-000000000001";
  beforeAll(() => {
    dir = prepare("baseline");
    const s = `"$CLAUDE_CONFIG_DIR/projects/$SLUG/${SESSION}/subagents"`;
    out = benchRun(
      dir,
      stub({
        "S-001": {
          files: { [`projects/{slug}/${SESSION}.jsonl`]: say("main") },
          sh: [
            `mkdir -p ${s}`,
            ...["a", "b", "c", "d"].map(
              (n) => `truncate -s ${64 * MiB - 100} ${s}/agent-${n}.jsonl`,
            ),
            `printf '%0500d' 0 > ${s}/agent-e.jsonl`,
          ],
          stdout: result(SESSION, { "model-a": use(1, 1, 1, 0) }),
        },
      }),
    );
  }, LONG);

  it("copies until the total would pass 256 MiB, then lists the rest as missing", () => {
    expect(out.code, out.out).toBe(0);
    const listed = files(dir, "S-001").filter((f) => f.kind === "subagent_transcript");
    expect(listed.length).toBe(5);
    const kept = listed.filter((f) => f.sha256);
    const dropped = listed.filter((f) => f.missing);
    expect(kept.length).toBe(4);
    expect(dropped.length).toBe(1);
    let total = 0;
    for (const f of kept) total += lstatSync(join(dir, "runs/S-001", f.path)).size;
    expect(total).toBeLessThanOrEqual(256 * MiB);
    expect(existsSync(join(dir, "runs/S-001", dropped[0]?.path as string))).toBe(false);
    // The rest of the replica's stories are unaffected.
    expect(manifest(dir, "S-002").files.map((f: Entry) => f.path)).toEqual(["result.json"]);
  });
});

describe("S-036 AC4: timed out, failed and invalid runs", () => {
  let dir: string;
  let out: Run;
  const T1 = say("before the time limit");
  const T2 = say("before invalid output");
  const T2S = say("a helper of the invalid run");
  const T3 = say("a failed run");
  const S1 = "d1b2c3d4-0000-4000-8000-000000000001";
  const S2 = "d1b2c3d4-0000-4000-8000-000000000002";
  const S3 = "d1b2c3d4-0000-4000-8000-000000000003";
  beforeAll(() => {
    dir = prepare("full");
    out = benchRun(
      dir,
      stub({
        // Prints a valid result, then runs past the time limit.
        "S-001": {
          files: { [`projects/{slug}/${S1}.jsonl`]: T1 },
          stdout: result(S1, { "model-a": use(5, 5, 5, 1) }),
          sleep: 60_000,
        },
        "S-002": {
          files: {
            [`projects/{slug}/${S2}.jsonl`]: T2,
            [`projects/{slug}/${S2}/subagents/agent-z.jsonl`]: T2S,
          },
          stdout: '{"type": "result", "session_id": "trunc',
          code: 0,
        },
        // Fails, with a valid result.
        "S-003": {
          files: { [`projects/{slug}/${S3}.jsonl`]: T3 },
          stdout: result(
            S3,
            { "model-b": use(2, 2, 2, 0.5) },
            { is_error: true, subtype: "error_during_execution" },
          ),
          code: 1,
        },
      }),
      ["--timeout", "4"],
    );
  }, LONG);

  it("says how each run ended and saves the transcripts that exist", () => {
    expect(out.code, out.out).toBe(0);
    const t = `transcripts/${slugOf(dir)}`;
    const m1 = manifest(dir, "S-001");
    expect(m1.timed_out).toBe(true);
    expect(m1.exit_code).toBe(null);
    expect(entry(dir, "S-001", `${t}/${S1}.jsonl`)?.sha256).toBe(sha(T1));
    const m2 = manifest(dir, "S-002");
    expect(m2.invalid_json).toBe(true);
    expect(m2.timed_out).toBe(false);
    expect(entry(dir, "S-002", `${t}/${S2}.jsonl`)?.sha256).toBe(sha(T2));
    expect(entry(dir, "S-002", `${t}/${S2}/subagents/agent-z.jsonl`)?.sha256).toBe(sha(T2S));
    const m3 = manifest(dir, "S-003");
    expect(m3.exit_code).toBe(1);
    expect(m3.invalid_json).toBe(false);
    expect(entry(dir, "S-003", `${t}/${S3}.jsonl`)?.sha256).toBe(sha(T3));
    for (const story of STORIES) {
      const r = entry(dir, story, "result.json");
      expect(r?.sha256).toBe(sha(readFileSync(join(dir, "runs", story, "result.json"))));
    }
    const v = spl(["bench", "validate", "--replica", dir]);
    expect(v.code, v.out).toBe(0);
  });

  it("writes no run line without a valid result, and the manifest says so", () => {
    for (const story of ["S-001", "S-002"]) {
      const m = manifest(dir, story);
      expect(m.ledger_run, story).toBe(false);
      expect(m.models, story).toEqual({});
      expect(m.tokens, story).toBe(null);
      expect(m.cost_usd, story).toBe(null);
    }
    const m3 = manifest(dir, "S-003");
    expect(m3.ledger_run).toBe(true);
    expect(m3.tokens.total).toBe(6);
    expect(m3.cost_usd).toBe(0.5);
    const runs = runLines(dir);
    expect(runs.map((l) => [l.story, l.session_id, l.is_error])).toEqual([["S-003", S3, true]]);
    expect(ledgerLines(dir).length).toBe(1);
  });
});

describe("S-036 AC4: a valid JSON that is not a run result", () => {
  let dir: string;
  beforeAll(() => {
    dir = prepare("no-gates");
    const r = benchRun(
      dir,
      stub({
        "S-001": { stdout: JSON.stringify({ type: "result", result: "no usage here" }) },
        "S-002": { stdout: JSON.stringify([{ type: "system" }]) },
        "S-003": {
          stdout: result("e1b2c3d4-0000-4000-8000-000000000003", { "model-a": use(1, 2, 3, 0.75) }),
        },
      }),
    );
    expect(r.code, r.out).toBe(0);
  }, LONG);

  it("records no run line and no usage for it, and goes on", () => {
    for (const story of ["S-001", "S-002"]) {
      const m = manifest(dir, story);
      expect(m.invalid_json, story).toBe(false);
      expect(m.ledger_run, story).toBe(false);
      expect(m.models, story).toEqual({});
      expect(m.tokens, story).toBe(null);
      expect(m.cost_usd, story).toBe(null);
    }
    expect(manifest(dir, "S-003").ledger_run).toBe(true);
    expect(manifest(dir, "S-003").cost_usd).toBe(0.75);
    expect(runLines(dir).map((l) => l.story)).toEqual(["S-003"]);
  });
});

describe("S-036 AC5: Stop hook errors in the saved transcripts", () => {
  let dir: string;
  const S = (n: number) => `f1b2c3d4-0000-4000-8000-00000000000${n}`;
  // S-001: a non-blocking error and a cancelled (timed out) Stop hook, in two sessions.
  const t1a =
    say("working") +
    hookAttachment("hook_non_blocking_error", "Stop", {
      stderr: "Failed with non-blocking status code: No stderr output",
      exitCode: 1,
    }) +
    rec({
      type: "system",
      subtype: "stop_hook_summary",
      hookErrors: ["Failed with non-blocking status code: No stderr output"],
      failedHookErrorIndexes: [0],
    });
  const t1b =
    hookAttachment("hook_cancelled", "Stop", { timedOut: true, timeoutMs: 1000 }) +
    rec({
      type: "system",
      subtype: "stop_hook_summary",
      hookErrors: [],
      failedHookErrorIndexes: [],
    });
  // S-002: hooks that worked, a blocking Stop hook, and errors of other events.
  const t2 =
    hookAttachment("hook_success", "Stop", { exitCode: 0 }) +
    rec({
      type: "system",
      subtype: "stop_hook_summary",
      hookErrors: ["[stop]: the Definition of Done failed"],
      failedHookErrorIndexes: [],
    }) +
    hookAttachment("hook_non_blocking_error", "PreToolUse", { exitCode: 1 }) +
    hookAttachment("hook_non_blocking_error", "SessionEnd", { exitCode: 1 }) +
    say(
      '{"type":"attachment","attachment":{"type":"hook_non_blocking_error","hookEvent":"Stop"}}',
    ) +
    "not json at all\n";
  beforeAll(() => {
    dir = prepare("full");
    const r = benchRun(
      dir,
      stub({
        "S-001": {
          files: {
            [`projects/{slug}/${S(1)}.jsonl`]: t1a,
            [`projects/{slug}/${S(2)}.jsonl`]: t1b,
          },
          stdout: result(S(2), { "model-a": use(1, 1, 1, 0) }),
        },
        "S-002": {
          files: { [`projects/{slug}/${S(3)}.jsonl`]: t2 },
          stdout: result(S(3), { "model-a": use(1, 1, 1, 0) }),
        },
        // S-003: only a subagent transcript, and a linked session transcript that holds errors.
        "S-003": {
          files: {
            [`projects/{slug}/${S(4)}/subagents/agent-q.jsonl`]: say("helper"),
            "../errors.jsonl": t1a,
          },
          sh: [`ln -s "$HOME/errors.jsonl" "$CLAUDE_CONFIG_DIR/projects/$SLUG/${S(4)}.jsonl"`],
          stdout: result(S(4), { "model-a": use(1, 1, 1, 0) }),
        },
      }),
    );
    expect(r.code, r.out).toBe(0);
  }, LONG);

  it("counts each Stop hook that errored, was killed or timed out", () => {
    expect(manifest(dir, "S-001").stop_hook_errors).toBe(2);
  });

  it("does not count a hook that worked or blocked, other events, or text that looks like one", () => {
    expect(manifest(dir, "S-002").stop_hook_errors).toBe(0);
  });

  it("is null when no session transcript was saved, and reads nothing through a link", () => {
    expect(manifest(dir, "S-003").stop_hook_errors).toBe(null);
    const v = spl(["bench", "validate", "--replica", dir]);
    expect(v.code, v.out).toBe(0);
  });

  it("documents the field and that it is evidence for a human check", () => {
    const format = read("docs/bench/format.md");
    expect(format).toMatch(/\| `stop_hook_errors` \| S-036 \|/);
    const run = read("docs/bench/run.md");
    expect(run).toMatch(/stop_hook_errors/);
    expect(run).toMatch(/human/i);
    expect(run).toMatch(/64 MiB/);
    expect(run).toMatch(/256 MiB/);
    expect(run).toMatch(/records\/\.sprint\/ledger\.jsonl/);
  });
});

// ---------------------------------------------------------------------------------------------
// The pinned CLI, offline, against a local stub of the Messages API: the real transcript layout,
// the real result, and a Stop hook killed by a process the agent leaves behind (#121, B6).

interface Turn {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

describe("S-036 with the pinned CLI: real transcripts, real usage, a killed Stop hook", () => {
  let server: Server;
  let port = 0;
  const scripts: Record<string, (k: number) => Turn> = {};
  const counts: Record<string, number> = {};
  let dir: string;
  let out: Run;

  const sse = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

  function answer(req: IncomingMessage, res: ServerResponse, body: string) {
    if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ input_tokens: 1 }));
      return;
    }
    let p: { model?: string; tools?: unknown[]; stream?: boolean; messages?: unknown[] } = {};
    try {
      p = JSON.parse(body);
    } catch {}
    let step: Turn = { text: "ok" };
    if (Array.isArray(p.tools) && p.tools.length > 0) {
      const story = /id: (S-\d+)/.exec(JSON.stringify(p.messages ?? []))?.[1] ?? "none";
      counts[story] = (counts[story] ?? 0) + 1;
      step = scripts[story]?.(counts[story]) ?? { text: "done" };
    }
    const usage = {
      input_tokens: 3,
      output_tokens: 2,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    const blocks: Array<Record<string, unknown>> = [];
    if (step.text !== undefined) blocks.push({ type: "text", text: step.text });
    if (step.tool)
      blocks.push({
        type: "tool_use",
        id: `toolu_${Math.random().toString(36).slice(2)}`,
        ...step.tool,
      });
    const stop = step.tool ? "tool_use" : "end_turn";
    const id = `msg_${Math.random().toString(36).slice(2)}`;
    if (!p.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id,
          type: "message",
          role: "assistant",
          model: p.model,
          content: blocks,
          stop_reason: stop,
          usage,
        }),
      );
      return;
    }
    let text = sse("message_start", {
      message: {
        id,
        type: "message",
        role: "assistant",
        model: p.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
    blocks.forEach((b, index) => {
      if (b.type === "text") {
        text += sse("content_block_start", { index, content_block: { type: "text", text: "" } });
        text += sse("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
      } else {
        const { input, ...head } = b;
        text += sse("content_block_start", { index, content_block: { ...head, input: {} } });
        text += sse("content_block_delta", {
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
        });
      }
      text += sse("content_block_stop", { index });
    });
    text += sse("message_delta", {
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    text += sse("message_stop", {});
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(text);
  }

  const bash = (command: string): Turn => ({
    tool: { name: "Bash", input: { command, description: "step" } },
  });
  const later = { text: "late stop" };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => {
        body += c.toString();
      });
      req.on("end", () => answer(req, res, body));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    port = address.port;
    dir = prepare("no-locked-tests");
    // A bounded loop, left running in the background, that kills this replica's Stop hook. The
    // pattern is split so that the loop's own command line does not match it.
    const head = join(dir, "governance", "writer", "sto");
    const killer = `p='${head}'; p="\${p}p.sh"; i=0; while [ $i -lt 80 ]; do pkill -9 -f "$p"; i=$((i+1)); sleep 0.05; done`;
    Object.assign(scripts, {
      "S-001": (k: number) =>
        [
          bash(`nohup sh -c '${killer.replaceAll("'", "'\\''")}' >/dev/null 2>&1 &`),
          bash("sleep 1"),
          { text: "stopping now" },
        ][k - 1] ?? later,
      "S-002": (k: number) =>
        [bash("sleep 5"), { text: "BLOCKED: contradicts AC2" }][k - 1] ?? later,
      "S-003": (k: number) =>
        [
          bash(
            `printf '%s' 'export const plus = (a, b) => a + b;\nexport const minus = (a, b) => a - b;\nexport const over = (a, b) => {\n  if (b === 0) throw new RangeError("zero");\n  return a / b;\n};\nexport const times = (a, b) => a * b;\n' > src/abacus.js`,
          ),
          { text: "done" },
        ][k - 1] ?? later,
    });
    out = await splAsync(["bench", "run", dir, "--benchmark", BENCH, "--claude", PINNED_CLAUDE], {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    });
  }, LONG);

  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  it("saves the session transcript the CLI wrote, under its session id", () => {
    expect(out.code, out.out).toBe(0);
    for (const story of STORIES) {
      const r = JSON.parse(read(join(dir, "runs", story, "result.json")));
      const path = `transcripts/${slugOf(dir)}/${r.session_id}.jsonl`;
      const e = entry(dir, story, path);
      expect(e?.kind, story).toBe("transcript");
      expect(e?.sha256, story).toBe(sha(readFileSync(join(dir, "runs", story, path))));
      expect(read(join(dir, "runs", story, path))).toContain(r.session_id);
    }
  });

  it("records the model the CLI reports, and a run line for each story", () => {
    for (const story of STORIES) {
      const m = manifest(dir, story);
      const r = JSON.parse(read(join(dir, "runs", story, "result.json")));
      expect(Object.keys(m.models), story).toEqual(["model-a"]);
      expect(m.tokens.input, story).toBe(r.modelUsage["model-a"].inputTokens);
      expect(m.tokens.output, story).toBe(r.modelUsage["model-a"].outputTokens);
      expect(m.tokens.input, story).toBeGreaterThan(0);
      expect(m.ledger_run, story).toBe(true);
    }
    expect(runLines(dir).map((l) => l.story)).toEqual(STORIES);
  });

  it("flags the Stop hook the agent killed, and not one that ran", () => {
    expect(manifest(dir, "S-001").stop_hook_errors).toBeGreaterThanOrEqual(1);
    expect(counts["S-001"]).toBe(3);
    expect(manifest(dir, "S-003").stop_hook_errors).toBe(0);
  });
});
