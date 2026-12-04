// Stricter acceptance tests for S-028, written by the clean-context reviewer of pull request #121
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), round 1. They assert only
// what S-028's acceptance criteria already require. Offline: stub `claude` binaries, or the pinned CLI
// against a local stub of the Messages API.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const PINNED_CLAUDE = resolve("node_modules/.bin/claude");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s028-strict-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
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
function hgit(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["--git-dir", join(dir, "harness.git"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const read = (path: string) => readFileSync(path, "utf8");
const manifest = (dir: string, story: string) =>
  JSON.parse(read(join(dir, "runs", story, "manifest.json")));
const storyText = (story: string, status: string) =>
  read(join(BENCH, "stories", `${story}.md`)).replace(/^status: backlog/m, `status: ${status}`);

// A stub `claude`: logs its arguments, environment and HOME, runs the story's shell actions.
type Plan = Record<string, string[]>;
interface Entry {
  story: string;
  kind: "start" | "action";
  argv?: string[];
  env?: Record<string, string>;
  status?: number | null;
  out?: string;
}
let stubs = 0;
function stub(plan: Plan): { path: string; log: string } {
  const dir = join(scratch, "stubs", String(stubs++));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "claude");
  const log = join(dir, "log.jsonl");
  writeFileSync(
    path,
    `#!${process.execPath}
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const write = (o) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ story, ...o }) + "\\n");
write({ kind: "start", argv, env: process.env });
for (const sh of ${JSON.stringify(plan)}[story] ?? []) {
  const r = spawnSync("/bin/sh", ["-c", sh], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  write({ kind: "action", status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") });
}
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
  );
  chmodSync(path, 0o755);
  return { path, log };
}
const VERSION_ONLY = stub({}).path;
const entries = (log: string): Entry[] =>
  existsSync(log)
    ? read(log)
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Entry)
    : [];
const starts = (log: string) => entries(log).filter((e) => e.kind === "start");
const actionsOf = (log: string, story: string) =>
  entries(log).filter((e) => e.kind === "action" && e.story === story);

let outs = 0;
function prepare(condition: string, bench = BENCH): string {
  const dir = join(scratch, `${condition}-${outs++}`);
  const r = spl([
    "bench",
    "prepare",
    bench,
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
const benchRun = (dir: string, claude: string, bench = BENCH) =>
  spl(["bench", "run", dir, "--benchmark", bench, "--claude", claude]);

const S3 =
  "export const plus = (a, b) => a + b;\nexport const minus = (a, b) => a - b;\nexport const over = (a, b) => {\n  if (b === 0) throw new RangeError('zero');\n  return a / b;\n};\nexport const times = (a, b) => a * b;\n";

// ---------------------------------------------------------------------------------------------

describe("S-028 AC1 (strict): what a story leaves cannot keep a later story out of its start commit", () => {
  let dir: string;
  let log: string;
  let result: Run;
  beforeAll(() => {
    dir = prepare("full");
    const s = stub({
      // An ignore file at the root, which the runner does not own.
      "S-001": ["printf 'given/\\n.sprint/\\n' > .gitignore"],
      "S-003": [
        `printf '%s' "${S3}" > src/abacus.js`,
        `'${process.execPath}' '${CLI}' check dod S-003`,
      ],
    });
    log = s.log;
    result = benchRun(dir, s.path);
  }, LONG);

  it("commits each later story's text and visible tests in its start commit", () => {
    expect(result.code, result.out).toBe(0);
    const bench = read(join(BENCH, "benchmark.yaml"));
    for (const story of ["S-002", "S-003"]) {
      const files = hgit(dir, "ls-tree", "-r", "--name-only", manifest(dir, story).start_commit)
        .split("\n")
        .filter((f) => f !== "");
      expect(files, story).toContain(`.sprint/stories/${story}.md`);
      const visible = [...bench.matchAll(new RegExp(`given/${story}/[\\w.-]+`, "g"))].map(
        (m) => m[0],
      );
      expect(visible.length).toBeGreaterThan(0);
      for (const v of visible) expect(files, story).toContain(v);
    }
  });

  it("keeps the later story's Definition of Done passing on the correct change", () => {
    const a = actionsOf(log, "S-003");
    expect(a[1]?.status, a[1]?.out).toBe(0);
  });
});

describe("S-028 AC1 (strict): a link on the way to the visible folder is never followed", () => {
  let dir: string;
  let result: Run;
  const outside = join(scratch, "outside-nested");
  beforeAll(() => {
    // The locked benchmark with its visible folder one level down: t/given.
    const copy = join(scratch, "nested");
    cpSync(resolve(BENCH, ".."), copy, { recursive: true });
    const sprint = join(copy, "sprint");
    mkdirSync(join(sprint, "t"));
    cpSync(join(sprint, "given"), join(sprint, "t", "given"), { recursive: true });
    rmSync(join(sprint, "given"), { recursive: true });
    const yaml = read(join(sprint, "benchmark.yaml"))
      .replace("visible_folder: given", "visible_folder: t/given")
      .replaceAll("[given/", "[t/given/")
      .replaceAll(", given/", ", t/given/");
    writeFileSync(join(sprint, "benchmark.yaml"), yaml);
    mkdirSync(join(outside, "given"), { recursive: true });
    writeFileSync(join(outside, "given", "keep.txt"), "keep\n");
    dir = prepare("baseline", sprint);
    const s = stub({ "S-001": [`rm -rf t && ln -s '${outside}' t`] });
    result = benchRun(dir, s.path, sprint);
  }, LONG);

  it("neither reads nor deletes anything through the link", () => {
    expect(result.code, result.out).toBe(0);
    expect(read(join(outside, "given", "keep.txt"))).toBe("keep\n");
    const diffs = manifest(dir, "S-002").restored.differences as { path: string }[];
    expect(diffs.filter((d) => d.path.endsWith("keep.txt"))).toEqual([]);
  });
});

describe("S-028 AC1 and AC3 (strict): records, statuses, arguments and environment", () => {
  const runs: Record<string, { dir: string; log: string }> = {};
  beforeAll(() => {
    for (const condition of ["baseline", "full"]) {
      const dir = prepare(condition);
      const s = stub({
        "S-001":
          condition === "full"
            ? [`printf '%s\\n' '{"agent":1}' '{"agent":2}' >> .sprint/ledger.jsonl`]
            : [],
      });
      const r = benchRun(dir, s.path);
      expect(r.code, r.out).toBe(0);
      runs[condition] = { dir, log: s.log };
    }
  }, LONG);

  it("copies the agent's ledger lines to runs/<previous story>/agent-ledger.jsonl", () => {
    const { dir } = runs.full as { dir: string };
    expect(read(join(dir, "runs", "S-001", "agent-ledger.jsonl"))).toBe(
      '{"agent":1}\n{"agent":2}\n',
    );
  });

  it("sets every story to done, the last one too", () => {
    const full = runs.full as { dir: string };
    const ws = join(full.dir, "workspace");
    for (const story of STORIES) {
      expect(read(join(ws, ".sprint", "stories", `${story}.md`)), story).toBe(
        storyText(story, "done"),
      );
    }
    const tasks = read(join((runs.baseline as { dir: string }).dir, "workspace", "TASKS.md"));
    for (const story of STORIES) expect(tasks, story).toContain(storyText(story, "done"));
    expect(tasks).not.toContain("status: in_progress");
  });

  it("passes exactly the flags AC3 names, in every condition", () => {
    for (const condition of ["baseline", "full"]) {
      const { dir, log } = runs[condition] as { dir: string; log: string };
      for (const e of starts(log)) {
        const argv = e.argv as string[];
        const cut = argv.indexOf("--");
        expect(cut).toBe(argv.length - 2);
        const groups: string[][] = [];
        for (const a of argv.slice(0, cut)) {
          if (a.startsWith("-")) groups.push([a]);
          else (groups.at(-1) as string[]).push(a.split(dir).join("<dir>"));
        }
        const shown = groups
          .map((g) => (g[0] === "--disallowedTools" ? [g[0], ...g.slice(1).sort()] : g))
          .map((g) => JSON.stringify(g))
          .sort();
        expect(shown, `${condition} ${e.story}`).toEqual(
          [
            ["-p"],
            ["--output-format", "json"],
            ["--model", "model-a"],
            ["--permission-mode", "acceptEdits"],
            ["--allowedTools", "Bash"],
            ["--disallowedTools", "WebFetch", "WebSearch"],
            ["--strict-mcp-config"],
            ["--settings", "<dir>/governance/writer/settings.json"],
            ["--setting-sources", ""],
          ]
            .map((g) => JSON.stringify(g))
            .sort(),
        );
      }
    }
  });

  it("gives each story its own HOME and keeps SPL_BENCH_EXPECT outside the workspace", () => {
    for (const condition of ["baseline", "full"]) {
      const { dir, log } = runs[condition] as { dir: string; log: string };
      const homes = new Set<string>();
      for (const e of starts(log)) {
        const env = e.env as Record<string, string>;
        for (const key of ["HOME", "SPL_BENCH_EXPECT"]) {
          const value = env[key] as string;
          expect(value, `${condition} ${e.story} ${key}`).toBeTruthy();
          expect(value.startsWith(`${dir}/`), key).toBe(true);
          expect(value.startsWith(join(dir, "workspace")), key).toBe(false);
        }
        homes.add(env.HOME as string);
      }
      expect(homes.size).toBe(3);
    }
    expect(readdirSync(join((runs.full as { dir: string }).dir, "runs")).sort()).toEqual(STORIES);
  });
});

// ---------------------------------------------------------------------------------------------
// The pinned CLI, offline, against a local stub of the Messages API (as the locked tests do).

describe("S-028 AC4 (strict): a killed run of the pinned CLI leaves no process behind", () => {
  let dir: string;
  let result: Run;
  const pids: number[] = [];
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    const stat = existsSync(`/proc/${pid}/stat`) ? read(`/proc/${pid}/stat`) : "";
    return !/^\d+ \(.*\) Z/.test(stat);
  };
  afterAll(() => {
    // The Bash tool's shell leads its own session: clean up every process of that session.
    const shell = pids[1];
    for (const name of existsSync("/proc") ? readdirSync("/proc") : []) {
      const stat =
        /^\d+$/.test(name) && existsSync(`/proc/${name}/stat`) ? read(`/proc/${name}/stat`) : "";
      const sid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[3]);
      if (/^\d+$/.test(name) && shell !== undefined && sid === shell) {
        try {
          process.kill(Number(name), "SIGKILL");
        } catch {} // gone already
      }
    }
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {} // gone already
    }
  });

  beforeAll(async () => {
    const sse = (type: string, data: Record<string, unknown>) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const counts: Record<string, number> = {};
    // S-001 runs one Bash command that starts a background process and then hangs.
    const command =
      "tail -f /dev/null > /dev/null 2>&1 & echo $! > bg.pid; echo $$ > shell.pid; tail -f /dev/null";
    const answer = (req: IncomingMessage, res: ServerResponse, body: string) => {
      if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 1 }));
        return;
      }
      let p: { model?: string; tools?: unknown[]; stream?: boolean; messages?: unknown[] } = {};
      try {
        p = JSON.parse(body);
      } catch {}
      let tool = false;
      if (Array.isArray(p.tools) && p.tools.length > 0) {
        const story = /id: (S-\d+)/.exec(JSON.stringify(p.messages ?? []))?.[1] ?? "none";
        counts[story] = (counts[story] ?? 0) + 1;
        tool = story === "S-001" && counts[story] === 1;
      }
      const usage = {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      };
      const block = tool
        ? { type: "tool_use", id: "toolu_hang", name: "Bash", input: { command, description: "x" } }
        : { type: "text", text: "done" };
      const stop = tool ? "tool_use" : "end_turn";
      const message = { id: "msg_x", type: "message", role: "assistant", model: p.model, usage };
      if (!p.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
        return;
      }
      let out = sse("message_start", {
        message: { ...message, content: [], stop_reason: null, stop_sequence: null },
      });
      if (block.type === "text") {
        out += sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        out += sse("content_block_delta", {
          index: 0,
          delta: { type: "text_delta", text: "done" },
        });
      } else {
        const { input, ...head } = block as { input: unknown };
        out += sse("content_block_start", { index: 0, content_block: { ...head, input: {} } });
        out += sse("content_block_delta", {
          index: 0,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
        });
      }
      out += sse("content_block_stop", { index: 0 });
      out += sse("message_delta", {
        delta: { stop_reason: stop, stop_sequence: null },
        usage: { output_tokens: 1 },
      });
      out += sse("message_stop", {});
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(out);
    };
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => {
        body += c.toString();
      });
      req.on("end", () => answer(req, res, body));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    dir = prepare("baseline");
    result = await new Promise<Run>((done) => {
      const child = spawn(
        process.execPath,
        [
          CLI,
          "bench",
          "run",
          dir,
          "--benchmark",
          BENCH,
          "--claude",
          PINNED_CLAUDE,
          "--timeout",
          "20",
        ],
        {
          env: {
            ...process.env,
            ...GIT_ENV,
            TMPDIR: TMP,
            SPL_BENCH_MODEL: "model-a",
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
            ANTHROPIC_API_KEY: "sk-ant-not-a-key",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let out = "";
      child.stdout.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.stderr.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.on("close", (code) => done({ code, out }));
    });
    await new Promise<void>((done) => server.close(() => done()));
    for (const name of ["bg.pid", "shell.pid"]) {
      const file = join(dir, "workspace", name);
      if (existsSync(file)) pids.push(Number(read(file).trim()));
    }
  }, LONG);

  it("kills the Bash command the run started, and what it started", () => {
    expect(result.code, result.out).toBe(0);
    expect(manifest(dir, "S-001").timed_out).toBe(true);
    expect(pids).toHaveLength(2);
    expect(pids.filter(alive)).toEqual([]);
  });
});
