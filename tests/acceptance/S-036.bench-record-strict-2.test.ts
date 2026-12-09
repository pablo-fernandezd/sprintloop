// Stricter acceptance tests for S-036, written by the clean-context reviewer of pull request #128
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), round 2. They assert only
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s036-strict-2-")));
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

const P = `"$CLAUDE_CONFIG_DIR/projects/$SLUG"`;

// ---------------------------------------------------------------------------------------------

describe("S-036 AC1 (strict-2): the transcripts are saved whatever modes the agent set", () => {
  let dir: string;
  let out: Run;
  const S = (n: number) => `a8b2c3d4-0000-4000-8000-00000000000${n}`;
  const text = (n: number) => say(`modes ${n}`);
  beforeAll(() => {
    dir = prepare("baseline");
    out = benchRun(
      dir,
      stub({
        "S-001": {
          files: {
            [`projects/{slug}/${S(1)}.jsonl`]: text(1),
            [`projects/{slug}/${S(1)}/subagents/agent-a.jsonl`]: text(2),
            [`projects/{slug}/${S(2)}.jsonl`]: text(3),
            [`projects/{slug}/${S(3)}.jsonl`]: text(4),
            [`projects/{slug}/${S(3)}/subagents/agent-b.jsonl`]: text(5),
          },
          sh: [
            // A transcript without read, a subagents folder and a session folder without
            // search, then the slug folder readable but not searchable.
            `chmod 0 ${P}/${S(2)}.jsonl ${P}/${S(3)}/subagents/agent-b.jsonl`,
            `chmod 0 ${P}/${S(3)}/subagents ${P}/${S(1)}`,
            `chmod 644 ${P}`,
          ],
          stdout: result(S(1)),
        },
        "S-002": {
          files: { [`projects/{slug}/${S(6)}.jsonl`]: text(6) },
          sh: [`chmod 0 "$CLAUDE_CONFIG_DIR"`],
          stdout: result(S(6)),
        },
        "S-003": {
          files: { [`projects/{slug}/${S(7)}.jsonl`]: text(7) },
          sh: [`chmod 0 "$CLAUDE_CONFIG_DIR/projects"`],
          stdout: result(S(7)),
        },
      }),
    );
  }, LONG);

  it("copies and hashes every transcript the CLI wrote, and lists none as missing", () => {
    expect(out.code, out.out).toBe(0);
    const t = `transcripts/${slugOf(dir)}`;
    const expected: Record<string, Array<[string, string, string]>> = {
      "S-001": [
        ["transcript", `${t}/${S(1)}.jsonl`, text(1)],
        ["subagent_transcript", `${t}/${S(1)}/subagents/agent-a.jsonl`, text(2)],
        ["transcript", `${t}/${S(2)}.jsonl`, text(3)],
        ["transcript", `${t}/${S(3)}.jsonl`, text(4)],
        ["subagent_transcript", `${t}/${S(3)}/subagents/agent-b.jsonl`, text(5)],
      ],
      "S-002": [["transcript", `${t}/${S(6)}.jsonl`, text(6)]],
      "S-003": [["transcript", `${t}/${S(7)}.jsonl`, text(7)]],
    };
    for (const story of STORIES) {
      const want = (expected[story] ?? []).map(([kind, path, bytes]) => ({
        kind,
        path,
        sha256: sha(bytes),
      }));
      const got = [...transcripts(dir, story)].sort((a, b) => (a.path < b.path ? -1 : 1));
      expect(got, story).toEqual(want.sort((a, b) => (a.path < b.path ? -1 : 1)));
      for (const [, path, bytes] of expected[story] ?? []) {
        expect(read(join(dir, "runs", story, path)), path).toBe(bytes);
      }
    }
  });
});

describe("S-036 AC1 (strict-2): names that cannot be copied as they are stop nothing", () => {
  let dir: string;
  let out: Run;
  const SESSION = "b8b2c3d4-0000-4000-8000-000000000001";
  // 200 bytes that are not UTF-8: a valid name, 600 bytes once decoded, too long to write.
  const LONG_NAME = `"$(printf '\\377%.0s' $(seq 1 200))"`;
  beforeAll(() => {
    dir = prepare("baseline");
    out = benchRun(
      dir,
      stub({
        "S-001": {
          files: { [`projects/{slug}/${SESSION}.jsonl`]: say("the real one") },
          sh: [
            `printf '%s' long > ${P}/${LONG_NAME}.jsonl`,
            `mkdir -p ${P}/${LONG_NAME}/subagents && printf '%s' sub > ${P}/${LONG_NAME}/subagents/agent-l.jsonl`,
            // Two names that decode to the same string.
            `printf '%s' x > ${P}/"$(printf '\\357\\277\\275')".jsonl`,
            `printf '%s' y > ${P}/"$(printf '\\377')".jsonl`,
          ],
          stdout: result(SESSION),
        },
      }),
    );
  }, LONG);

  it("writes every story's manifest, saves the real transcript and lists the rest", () => {
    expect(out.code, out.out).toBe(0);
    for (const story of STORIES) expect(existsSync(manifestFile(dir, story)), story).toBe(true);
    const t = `transcripts/${slugOf(dir)}`;
    const listed = transcripts(dir, "S-001");
    expect(listed.find((f) => f.path === `${t}/${SESSION}.jsonl`)?.sha256).toBe(
      sha(say("the real one")),
    );
    const long = "�".repeat(200);
    for (const path of [`${t}/${long}.jsonl`, `${t}/${long}/subagents/agent-l.jsonl`]) {
      const e = listed.filter((f) => f.path === path);
      expect(e.length, path).toBe(1);
      expect(e[0]?.missing, path).toBeTruthy();
      expect(e[0]?.sha256, path).toBeUndefined();
    }
    // Of the two names that read as one path, both are listed and at most one is copied.
    const same = listed.filter((f) => f.path === `${t}/�.jsonl`);
    expect(same.length).toBe(2);
    expect(same.filter((f) => f.sha256).length).toBeLessThanOrEqual(1);
    for (const f of listed.filter((e) => e.sha256)) {
      expect(sha(readFileSync(join(dir, "runs", "S-001", f.path))), f.path).toBe(f.sha256);
    }
    expect(manifest(dir, "S-001").ledger_run).toBe(true);
  });
});

describe("S-036 AC1 (strict-2): what the agent leaves at agent-ledger.jsonl without lines", () => {
  let dir: string;
  let out: Run;
  const outside = join(scratch, "ledger-outside");
  beforeAll(() => {
    mkdirSync(outside);
    dir = prepare("baseline");
    out = benchRun(
      dir,
      stub({
        "S-001": {
          sh: [`printf '%s\\n' '{"agent":"planted-1"}' > "$HOME/../agent-ledger.jsonl"`],
          stdout: result("c8b2c3d4-0000-4000-8000-000000000001"),
        },
        "S-002": {
          sh: [`ln -s '${join(outside, "planted-2")}' "$HOME/../agent-ledger.jsonl"`],
          stdout: result("c8b2c3d4-0000-4000-8000-000000000002"),
        },
      }),
    );
  }, LONG);

  it("removes a file or a link there even when the agent's spl wrote no line", () => {
    expect(out.code, out.out).toBe(0);
    for (const story of ["S-001", "S-002"]) {
      const path = join(dir, "runs", story, "agent-ledger.jsonl");
      expect(lstatSync(path, { throwIfNoEntry: false }), story).toBeUndefined();
    }
    expect(readdirSync(outside)).toEqual([]);
  });
});
