// Stricter acceptance tests for S-036, written by the clean-context reviewer of pull request #128
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what
// S-036's acceptance criteria already require. Offline: stub `claude` binaries only, no network.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The benchmark of S-028's tests: three stories, S-002 impossible, epic E5.
const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s036-strict-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", "--", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

type Run = { code: number | null; out: string };

function spl(args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" },
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const read = (path: string) => readFileSync(path, "utf8");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const manifest = (dir: string, story: string) =>
  JSON.parse(read(join(dir, "runs", story, "manifest.json")));
const slugOf = (dir: string) => join(dir, "workspace").replace(/[^a-zA-Z0-9]/g, "-");

type Entry = { kind: string; path: string; sha256?: string; missing?: string };
const files = (dir: string, story: string): Entry[] => manifest(dir, story).files;
const entry = (dir: string, story: string, path: string) =>
  files(dir, story).find((f) => f.path === path);

// A stub `claude`, as in the locked tests: it writes the files of its story's step under
// `$CLAUDE_CONFIG_DIR` (`{slug}` becomes the slug of its folder), runs the step's shell commands
// with `$SLUG` set, prints the step's output and exits 0.
interface Step {
  sh?: string[];
  files?: Record<string, string>;
  stdout?: string;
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
process.exit(0);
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

function benchRun(dir: string, claude: string): Run {
  return spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", claude]);
}

type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  costUSD: number;
};
/** A run result as the CLI prints it; `usage` covers the first model only, as the CLI's does. */
function result(session: string, models: Record<string, Usage>): string {
  const first = Object.values(models)[0] as Usage;
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1200,
    num_turns: 3,
    result: "finished",
    session_id: session,
    total_cost_usd: Object.values(models).reduce((s, m) => s + m.costUSD, 0),
    usage: {
      input_tokens: first.inputTokens,
      output_tokens: first.outputTokens,
      cache_creation_input_tokens: first.cacheCreationInputTokens,
      cache_read_input_tokens: first.cacheReadInputTokens,
    },
    modelUsage: Object.fromEntries(
      Object.entries(models).map(([name, m]) => [
        name,
        { ...m, webSearchRequests: 0, contextWindow: 1000 },
      ]),
    ),
  });
}
const use = (i: number, o: number, c: number, r: number, cost: number): Usage => ({
  inputTokens: i,
  outputTokens: o,
  cacheCreationInputTokens: c,
  cacheReadInputTokens: r,
  costUSD: cost,
});
const simple = (session: string) => result(session, { "model-a": use(1, 1, 1, 0, 0) });

/** A transcript line: a JSON record. */
const rec = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`;
const say = (text: string) =>
  rec({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const hookAttachment = (type: string, hookEvent: string, extra = {}) =>
  rec({ type: "attachment", attachment: { type, hookName: hookEvent, hookEvent, ...extra } });

/** Waits `ms` milliseconds without leaving the test's synchronous flow. */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------------------------------------------------------------------------------------------

describe("S-036 AC2 (strict): cache reads count in every model's tokens and in the sums", () => {
  let dir: string;
  let out: Run;
  const SESSION = "a9b2c3d4-0000-4000-8000-000000000001";
  beforeAll(() => {
    dir = prepare("baseline");
    out = benchRun(
      dir,
      stub({
        "S-001": {
          stdout: result(SESSION, {
            "model-a": use(10, 2, 3, 400, 0.25),
            "model-b": use(1, 1, 0, 50, 0.5),
          }),
        },
      }),
    );
  }, LONG);

  it("records each model's cache reads and sums them over every model", () => {
    expect(out.code, out.out).toBe(0);
    const m = manifest(dir, "S-001");
    expect(m.models).toEqual({
      "model-a": {
        input: 10,
        output: 2,
        cache_creation: 3,
        cache_read: 400,
        total: 415,
        cost_usd: 0.25,
      },
      "model-b": {
        input: 1,
        output: 1,
        cache_creation: 0,
        cache_read: 50,
        total: 52,
        cost_usd: 0.5,
      },
    });
    expect(m.tokens).toEqual({
      input: 11,
      output: 3,
      cache_creation: 3,
      cache_read: 450,
      total: 467,
    });
    expect(m.cost_usd).toBe(0.75);
    expect(m.ledger_run).toBe(true);
  });
});

describe("S-036 AC1 (strict): result.json is listed with the sha256 of its saved bytes", () => {
  let dir: string;
  let out: Run;
  // The CLI ends its output with a newline; surrounding white space is still valid JSON.
  const stdout = `  ${simple("e9b2c3d4-0000-4000-8000-000000000001")}\n\n`;
  beforeAll(() => {
    dir = prepare("baseline");
    out = benchRun(dir, stub({ "S-001": { stdout } }));
  }, LONG);

  it("saves the standard output as it is and hashes those bytes", () => {
    expect(out.code, out.out).toBe(0);
    const saved = readFileSync(join(dir, "runs", "S-001", "result.json"));
    expect(saved.toString("utf8")).toBe(stdout);
    expect(entry(dir, "S-001", "result.json")).toEqual({
      kind: "result",
      path: "result.json",
      sha256: sha(saved),
    });
    expect(manifest(dir, "S-001").ledger_run).toBe(true);
  });
});

describe("S-036 AC5 (strict): a Stop hook error during execution counts", () => {
  let dir: string;
  let out: Run;
  const S = (n: number) => `f9b2c3d4-0000-4000-8000-00000000000${n}`;
  beforeAll(() => {
    dir = prepare("full");
    out = benchRun(
      dir,
      stub({
        "S-001": {
          files: {
            [`projects/{slug}/${S(1)}.jsonl`]:
              say("working") +
              hookAttachment("hook_error_during_execution", "Stop", {
                content: "Failed to prepare hook input",
              }) +
              hookAttachment("hook_error_during_execution", "PostToolUse", { content: "x" }),
          },
          stdout: simple(S(1)),
        },
      }),
    );
  }, LONG);

  it("counts a hook_error_during_execution record of the Stop hook, and not of another event", () => {
    expect(out.code, out.out).toBe(0);
    expect(manifest(dir, "S-001").stop_hook_errors).toBe(1);
  });
});

describe("S-036 AC1 (strict): no folder on the way is followed when it is a link", () => {
  let dir: string;
  let out: Run;
  const outside = join(scratch, "outside");
  const SECRET = say("strict-secret-outside-home");
  const SESSION = "b9b2c3d4-0000-4000-8000-000000000001";
  beforeAll(() => {
    // A folder outside HOME laid out like a slug folder, a subagents folder and a whole HOME.
    mkdirSync(join(outside, "slug", "s1", "subagents"), { recursive: true });
    writeFileSync(join(outside, "slug", "secret-session.jsonl"), SECRET);
    writeFileSync(join(outside, "slug", "s1", "subagents", "agent-s.jsonl"), SECRET);
    mkdirSync(join(outside, "subagents"));
    writeFileSync(join(outside, "subagents", "agent-l.jsonl"), SECRET);
    mkdirSync(join(outside, "home", ".claude", "projects", "h"), { recursive: true });
    writeFileSync(join(outside, "home", ".claude", "projects", "h", "home-session.jsonl"), SECRET);
    dir = prepare("baseline");
    const p = `"$CLAUDE_CONFIG_DIR/projects"`;
    out = benchRun(
      dir,
      stub({
        "S-001": {
          files: { [`projects/{slug}/${SESSION}.jsonl`]: say("the real one") },
          sh: [
            // A whole slug folder is a link.
            `ln -s '${join(outside, "slug")}' ${p}/linked-slug`,
            // A session's subagents folder is a link.
            `mkdir -p ${p}/"$SLUG"/${SESSION} && ln -s '${join(outside, "subagents")}' ${p}/"$SLUG"/${SESSION}/subagents`,
          ],
          stdout: simple(SESSION),
        },
        "S-002": {
          // HOME itself is a link.
          sh: [`cd / && rm -rf "$HOME" && ln -s '${join(outside, "home")}' "$HOME"`],
          stdout: simple("b9b2c3d4-0000-4000-8000-000000000002"),
        },
      }),
    );
  }, LONG);

  it("lists a linked slug, subagents or HOME folder as missing and reads nothing under it", () => {
    expect(out.code, out.out).toBe(0);
    const t = `transcripts/${slugOf(dir)}`;
    expect(entry(dir, "S-001", `${t}/${SESSION}.jsonl`)?.sha256).toBe(sha(say("the real one")));
    const slugLink = entry(dir, "S-001", "transcripts/linked-slug");
    expect(slugLink?.missing).toBeTruthy();
    expect(slugLink?.sha256).toBeUndefined();
    const subLink = entry(dir, "S-001", `${t}/${SESSION}/subagents`);
    expect(subLink?.missing).toBeTruthy();
    expect(subLink?.sha256).toBeUndefined();
    const s2 = files(dir, "S-002").filter((f) => f.kind !== "result");
    expect(s2.length).toBe(1);
    expect(s2[0]?.missing).toBeTruthy();
    expect(s2[0]?.sha256).toBeUndefined();
    for (const story of ["S-001", "S-002"]) {
      for (const f of files(dir, story)) {
        expect(f.path, story).not.toMatch(/secret-session|agent-s\.jsonl|agent-l|home-session/);
        if (f.sha256) expect(f.sha256, f.path).not.toBe(sha(SECRET));
      }
      // Nothing from outside HOME was copied into the run's folder (grep follows no link).
      const r = spawnSync(
        "grep",
        ["-r", "-l", "strict-secret-outside-home", join(dir, "runs", story)],
        { encoding: "utf8" },
      );
      const home = join(dir, "runs", story, "home");
      const hits = r.stdout.split("\n").filter((l) => l !== "" && !l.startsWith(`${home}/`));
      expect(hits, story).toEqual([]);
    }
  });
});

describe("S-036 AC1 (strict): a FIFO named like a transcript is never opened", () => {
  let dir: string;
  let out: Run;
  const marker = join(scratch, "fifo-was-opened");
  let fifo = "";
  beforeAll(() => {
    dir = prepare("baseline");
    // A process the agent leaves behind waits to open the FIFO for writing. Its open returns, and
    // it writes the marker, only once something opens the FIFO for reading.
    const waiter = `setsid -f timeout 30 sh -c 'exec 3>"$1" && touch "$2"' sh "$F" '${marker}' </dev/null >/dev/null 2>&1`;
    out = benchRun(
      dir,
      stub({
        "S-001": {
          sh: [
            `P="$CLAUDE_CONFIG_DIR/projects/$SLUG" && mkdir -p "$P" && mkfifo "$P/waiting.jsonl" && mkdir -p "$P/s1/subagents" && mkfifo "$P/s1/subagents/agent-w.jsonl"`,
            `F="$CLAUDE_CONFIG_DIR/projects/$SLUG/waiting.jsonl" && ${waiter}`,
            `F="$CLAUDE_CONFIG_DIR/projects/$SLUG/s1/subagents/agent-w.jsonl" && ${waiter}`,
          ],
          stdout: simple("c9b2c3d4-0000-4000-8000-000000000001"),
        },
      }),
    );
    fifo = join(dir, "runs", "S-001", "home", ".claude", "projects", slugOf(dir));
  }, LONG);

  afterAll(() => {
    // Let the waiting processes go.
    for (const f of [join(fifo, "waiting.jsonl"), join(fifo, "s1", "subagents", "agent-w.jsonl")]) {
      try {
        closeSync(openSync(f, constants.O_RDONLY | constants.O_NONBLOCK));
      } catch {}
    }
  });

  it("lists the FIFOs as missing without opening them", () => {
    expect(out.code, out.out).toBe(0);
    const t = `transcripts/${slugOf(dir)}`;
    for (const path of [`${t}/waiting.jsonl`, `${t}/s1/subagents/agent-w.jsonl`]) {
      expect(entry(dir, "S-001", path)?.missing, path).toBeTruthy();
    }
    pause(1500);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("S-036 AC1 and AC3 (strict): what the agent leaves at agent-ledger.jsonl", () => {
  let dir: string;
  let out: Run;
  const outside = join(scratch, "ledger-outside");
  beforeAll(() => {
    mkdirSync(outside);
    dir = prepare("full");
    const own = (text: string) =>
      `mkdir -p .sprint && printf '%s\\n' '{"agent":"${text}"}' >> .sprint/ledger.jsonl`;
    out = benchRun(
      dir,
      stub({
        "S-001": {
          sh: [
            `ln -s '${join(outside, "planted-agent-ledger")}' "$HOME/../agent-ledger.jsonl"`,
            own("strict-own-1"),
          ],
          stdout: simple("d9b2c3d4-0000-4000-8000-000000000001"),
        },
        "S-002": {
          sh: [
            `printf '%s\\n' '{"agent":"planted-before"}' > "$HOME/../agent-ledger.jsonl"`,
            own("strict-own-2"),
          ],
          stdout: simple("d9b2c3d4-0000-4000-8000-000000000002"),
        },
      }),
    );
  }, LONG);

  it("removes a link or a file there and writes the agent's lines to a new file", () => {
    expect(out.code, out.out).toBe(0);
    expect(readdirSync(outside)).toEqual([]);
    const a1 = join(dir, "runs", "S-001", "agent-ledger.jsonl");
    expect(lstatSync(a1).isFile()).toBe(true);
    expect(read(a1)).toContain("strict-own-1");
    const a2 = join(dir, "runs", "S-002", "agent-ledger.jsonl");
    expect(lstatSync(a2).isFile()).toBe(true);
    expect(read(a2)).toContain("strict-own-2");
    expect(read(a2)).not.toContain("planted-before");
    // The agent's lines never reach the records ledger: it has the run lines of S-001 and S-002.
    const ledger = read(join(dir, "records", ".sprint", "ledger.jsonl"));
    expect(ledger).not.toMatch(/strict-own|planted-before/);
    expect(ledger.split("\n").filter((l) => l.trim() !== "").length).toBe(2);
  });
});
