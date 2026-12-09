// Stricter acceptance tests for S-036, written by the clean-context reviewer of pull request #128
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), round 3. They assert only
// what S-036's acceptance criteria already require. Offline: stub `claude` binaries only, no network.
// When the tests run as root, the runner runs without the capabilities that override file modes
// (setpriv), so that the modes the agent sets matter as they do for any other user.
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
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const NO_DAC = "-dac_override,-dac_read_search";
const WRAP =
  process.getuid?.() === 0 ? ["setpriv", `--bounding-set=${NO_DAC}`, `--inh-caps=${NO_DAC}`] : [];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s036-strict-3-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", "--", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

type Run = { code: number | null; out: string };

/** Runs `spl`, behind `wrap` when given. */
function spl(args: string[], wrap: string[] = []): Run {
  const [cmd, ...rest] = [...wrap, process.execPath, CLI, ...args];
  const r = spawnSync(cmd as string, rest, {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" },
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}` };
}

const read = (path: string) => readFileSync(path, "utf8");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const manifestFile = (dir: string, story: string) => join(dir, "runs", story, "manifest.json");
const manifest = (dir: string, story: string) => JSON.parse(read(manifestFile(dir, story)));
const slugOf = (dir: string) => join(dir, "workspace").replace(/[^a-zA-Z0-9]/g, "-");

type Entry = { kind: string; path: string; sha256?: string; missing?: string };
const files = (dir: string, story: string): Entry[] => manifest(dir, story).files;
const transcripts = (dir: string, story: string) =>
  files(dir, story).filter((f) => f.kind !== "result");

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
  return spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", claude], WRAP);
}

/** A run result as the CLI prints it, with one model. */
const result = (session: string) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1200,
    num_turns: 3,
    result: "finished",
    session_id: session,
    total_cost_usd: 0.5,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 1,
      cache_read_input_tokens: 0,
    },
    modelUsage: {
      "model-a": {
        inputTokens: 1,
        outputTokens: 1,
        cacheCreationInputTokens: 1,
        cacheReadInputTokens: 0,
        costUSD: 0.5,
        webSearchRequests: 0,
        contextWindow: 1000,
      },
    },
  });

/** A transcript line: a JSON record. */
const say = (text: string) =>
  `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } })}\n`;

// ---------------------------------------------------------------------------------------------

describe("S-036 AC1 (strict-3): the agent replaced, removed or locked its own run folder", () => {
  let dir: string;
  let out: Run;
  let outside: string;
  let before: string[];
  const S = (n: number) => `c3d4e5f6-0000-4000-8000-00000000000${n}`;
  const RUN = `"$(dirname "$HOME")"`; // runs/S-NNN
  const RUNS = `"$(dirname "$(dirname "$HOME")")"`; // runs/

  /** Every entry under `root`, links not followed: its path, type and a file's sha256. */
  const tree = (root: string): string[] => {
    const found: string[] = [];
    const walk = (path: string, rel: string) => {
      const s = lstatSync(path);
      if (s.isSymbolicLink()) found.push(`${rel} link`);
      else if (s.isFile()) found.push(`${rel} ${sha(readFileSync(path))}`);
      else if (s.isDirectory()) {
        found.push(`${rel}/`);
        for (const name of readdirSync(path).sort()) walk(join(path, name), `${rel}/${name}`);
      } else found.push(`${rel} other`);
    };
    walk(root, ".");
    return found;
  };

  beforeAll(() => {
    dir = prepare("baseline");
    outside = join(scratch, "outside");
    mkdirSync(join(outside, "home", ".claude", "projects", "slug"), { recursive: true });
    writeFileSync(join(outside, "home", ".claude", "projects", "slug", `${S(9)}.jsonl`), say("x"));
    mkdirSync(join(outside, "transcripts", "keep"), { recursive: true });
    writeFileSync(join(outside, "transcripts", "keep", "file"), "keep");
    writeFileSync(join(outside, "result.json"), "outside");
    writeFileSync(join(outside, "manifest.json"), "outside");
    before = tree(outside);
    out = benchRun(
      dir,
      stub({
        // The run folder replaced by a link to a folder outside the replica.
        "S-001": {
          files: { [`projects/{slug}/${S(1)}.jsonl`]: say("one") },
          sh: [`cd / && rm -rf ${RUN} && ln -s '${outside}' ${RUN}`],
          stdout: result(S(1)),
        },
        // The run folder removed.
        "S-002": {
          files: { [`projects/{slug}/${S(2)}.jsonl`]: say("two") },
          sh: [`cd / && rm -rf ${RUN}`],
          stdout: result(S(2)),
        },
        // The run folder and runs/ without any mode.
        "S-003": {
          files: { [`projects/{slug}/${S(3)}.jsonl`]: say("three") },
          sh: [`chmod 0 ${RUN} && chmod 0 ${RUNS}`],
          stdout: result(S(3)),
        },
      }),
    );
  }, LONG);

  it("saves every story's result.json and manifest.json in a real run folder", () => {
    expect(out.code, out.out).toBe(0);
    for (const [i, story] of STORIES.entries()) {
      const runDir = join(dir, "runs", story);
      expect(lstatSync(runDir).isDirectory(), story).toBe(true);
      expect(existsSync(manifestFile(dir, story)), story).toBe(true);
      expect(read(join(runDir, "result.json"))).toBe(result(S(i + 1)));
      expect(files(dir, story).find((f) => f.kind === "result")).toEqual({
        kind: "result",
        path: "result.json",
        sha256: sha(result(S(i + 1))),
      });
    }
  });

  it("reads, writes and removes nothing through the link the agent left at its run folder", () => {
    expect(tree(outside)).toEqual(before);
    // Listed as missing, with the reason; nothing under the link is read.
    const listed = transcripts(dir, "S-001");
    expect(listed.length).toBeGreaterThan(0);
    for (const f of listed) {
      expect(f.sha256, f.path).toBeUndefined();
      expect(f.missing, f.path).toMatch(/\S/);
    }
    expect(existsSync(join(dir, "runs", "S-001", "transcripts", "slug"))).toBe(false);
  });

  it("copies and hashes the transcript after the agent took the modes of runs/", () => {
    expect(transcripts(dir, "S-003")).toEqual([
      {
        kind: "transcript",
        path: `transcripts/${slugOf(dir)}/${S(3)}.jsonl`,
        sha256: sha(say("three")),
      },
    ]);
  });
});
