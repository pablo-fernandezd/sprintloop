// Acceptance tests for S-076: SessionEnd reads no more of a transcript than the size it checked
// and only the session's own subagent files; ledger writes stay in the project's own `.sprint/`;
// a ledger line's problems are printed without terminal controls; a tier variable's value is
// taken as it is; and a hook prints no YAML warning.
// Locked oracle: do not edit while S-076 is in progress.
//
// Every test runs the built CLI on a temp copy of a fixture project. Files that change during a
// run are changed by tests/fixtures/locked/S-076/fs-preload.mjs, loaded with `node --import`,
// which also logs the sizes checked and the bytes read.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-076/fs-preload.mjs")).href;
const HOOK_PROJECT = resolve("tests/fixtures/locked/S-014/project");
const GATE_PROJECT = resolve("tests/fixtures/locked/S-017/project");
const RESULT = resolve("tests/fixtures/locked/S-017/runs/result.json");
const CAP = 256 * 1024 * 1024;
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

type Json = Record<string, unknown>;
type Tokens = { input: number; output: number; total: number };
type Env = Record<string, string>;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `s076-${name}-`)));
  dirs.push(dir);
  return dir;
}

function cli(cwd: string, args: string[], env: Env = {}, input = "", preload = false) {
  const base: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV };
  for (const name of Object.keys(base)) {
    if (/^(S076_|SPRINTLOOP_|CLAUDE_PROJECT_DIR$|NODE_OPTIONS$|NODE_NO_WARNINGS$)/.test(name)) {
      delete base[name];
    }
  }
  const node = preload ? ["--import", PRELOAD, CLI] : [CLI];
  const r = spawnSync(process.execPath, [...node, ...args], {
    cwd,
    env: { ...base, ...env },
    input,
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function setStatus(dir: string, story: string, status: string): void {
  const file = join(dir, ".sprint", "stories", `${story}.md`);
  writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, `status: ${status}`));
}

/** A copy of a fixture project as a git repository, each locked test in its story's commit. */
function project(source: string, statuses: Record<string, string> = {}): string {
  const dir = join(temp("proj"), "proj");
  cpSync(source, dir, { recursive: true });
  for (const [story, status] of Object.entries(statuses)) setStatus(dir, story, status);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: dir,
      env: { ...process.env, ...GIT_ENV },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
  };
  git("init", "-q", "-b", "main");
  git("add", "-A", "--", ".", ":(exclude)tests");
  git("commit", "-q", "-m", "chore: base");
  for (const name of readdirSync(join(dir, "tests", "acceptance"))) {
    const id = name.slice(0, 5);
    git("add", "--", `tests/acceptance/${name}`);
    const fixtures = `tests/fixtures/locked/${id}`;
    if (existsSync(join(dir, fixtures))) git("add", "--", fixtures);
    git("commit", "-q", "-m", `test(${id}): lock acceptance tests`);
  }
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "chore: the rest");
  return dir;
}

const ledger = (dir: string) => join(dir, ".sprint", "ledger.jsonl");

// ---------------------------------------------------------------------------------------------
// Transcripts.

const entry = (id: string, input: number, output: number, model = "model-a") =>
  `${JSON.stringify({
    type: "assistant",
    uuid: `u-${id}`,
    message: { id, model, usage: { input_tokens: input, output_tokens: output } },
  })}\n`;

/** The tokens of the complete entries in `bytes`. */
function complete(bytes: Buffer): Tokens {
  const sum = { input: 0, output: 0, total: 0 };
  for (const line of bytes.toString("utf8").split("\n")) {
    try {
      const usage = JSON.parse(line).message.usage;
      sum.input += usage.input_tokens;
      sum.output += usage.output_tokens;
    } catch {
      // an incomplete entry
    }
  }
  sum.total = sum.input + sum.output;
  return sum;
}

/** Runs SessionEnd with the preload on a fresh project; the line it recorded and the log. */
function sessionEnd(transcript: string, env: Env = {}) {
  const dir = join(temp("end"), "proj");
  cpSync(HOOK_PROJECT, dir, { recursive: true });
  const logFile = join(temp("log"), "log.jsonl");
  writeFileSync(logFile, "");
  const input = { session_id: "s076", cwd: dir, reason: "other", transcript_path: transcript };
  const r = cli(
    dir,
    ["hook", "session-end"],
    { CLAUDE_PROJECT_DIR: dir, S076_LOG: logFile, ...env },
    JSON.stringify(input),
    true,
  );
  expect(r.code, r.stderr).toBe(0);
  const rows = readFileSync(ledger(dir), "utf8").trimEnd().split("\n");
  expect(rows).toHaveLength(1);
  const line = JSON.parse(rows[0] as string) as {
    tokens: Tokens | null;
    agents?: { agent_id: string; agent_type: string | null; tokens: Tokens; models: Json }[];
  };
  const log = readFileSync(logFile, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { event: string; path: string; size: number; bytes: number });
  return { line, log };
}

/**
 * The size checked before each read of `path`, in order. Fails when more bytes were read than
 * the last size checked.
 */
function boundedReads(log: ReturnType<typeof sessionEnd>["log"], path: string): number[] {
  const sizes: number[] = [];
  let size = -1;
  let read = 0;
  for (const e of log.filter((e) => e.path === path)) {
    if (e.event === "check") {
      size = e.size;
      read = 0;
      continue;
    }
    if (read === 0) sizes.push(size);
    read += e.bytes;
    expect(read, `bytes read of ${path} after checking ${size}`).toBeLessThanOrEqual(size);
  }
  expect(sizes.length, `reads of ${path}`).toBeGreaterThan(0);
  return sizes;
}

describe("S-076 AC1: a transcript that grows is read up to the size checked", () => {
  // The file ends in the middle of an entry when it is checked; the growth completes that entry
  // and adds another, as a session that is still writing does.
  const cut = entry("half", 1000, 2000);
  const start = `${entry("a", 11, 7)}${entry("b", 23, 5)}${cut.slice(0, 40)}`;
  const growth = `${cut.slice(40)}${entry("late", 50_000, 60_000)}`;
  const within = (path: string, size: number) => complete(readFileSync(path).subarray(0, size));

  it("the session transcript: the complete entries within the size checked are counted", () => {
    const file = join(temp("grow"), "s-1.jsonl");
    writeFileSync(file, start);
    const { line, log } = sessionEnd(file, { S076_GROW: JSON.stringify({ [file]: growth }) });
    const [size] = boundedReads(log, file);
    const tokens = within(file, size as number);
    expect(tokens.input).toBeGreaterThanOrEqual(34);
    expect(line.tokens).toMatchObject(tokens);
  });

  it("a subagent transcript: the same, for the session and for the agent", () => {
    const home = temp("grow");
    const file = join(home, "s-1.jsonl");
    const subagents = join(home, "s-1", "subagents");
    mkdirSync(join(subagents, "workflows", "run-1"), { recursive: true });
    writeFileSync(file, entry("main", 100, 200));
    const growing = join(subagents, "agent-one.jsonl");
    const deep = join(subagents, "workflows", "run-1", "agent-two.jsonl");
    writeFileSync(growing, start);
    writeFileSync(deep, `${entry("c", 400, 1)}${entry("d", 5, 1)}`);
    writeFileSync(join(subagents, "agent-zed.jsonl"), entry("z", 3000, 9));
    const grow = JSON.stringify({ [growing]: growth, [deep]: entry("late-2", 70_000, 1) });
    const { line, log } = sessionEnd(file, { S076_GROW: grow });
    const one = boundedReads(log, growing);
    const two = boundedReads(log, deep);
    const first = [within(growing, one[0] as number), within(deep, two[0] as number)] as const;
    expect(line.tokens?.input).toBe(100 + 3000 + first[0].input + first[1].input);
    expect(line.tokens?.output).toBe(200 + 9 + first[0].output + first[1].output);
    const agent = (id: string) => line.agents?.find((a) => a.agent_id === id)?.tokens;
    expect(line.agents).toHaveLength(3);
    expect(agent("one")).toMatchObject(within(growing, one.at(-1) as number));
    expect(agent("two")).toMatchObject(within(deep, two.at(-1) as number));
    expect(agent("zed")).toMatchObject({ input: 3000, output: 9 });
  });

  it("a file already over the cap is refused, unread", () => {
    const home = temp("cap");
    const file = join(home, "s-1.jsonl");
    const big = join(home, "s-1", "subagents", "agent-big.jsonl");
    mkdirSync(dirname(big), { recursive: true });
    writeFileSync(file, entry("main", 100, 200));
    writeFileSync(big, entry("big", 7, 7));
    truncateSync(big, CAP + 1);
    const { line, log } = sessionEnd(file, { S076_GROW: JSON.stringify({ [big]: "" }) });
    expect(line.tokens).toMatchObject({ input: 100, output: 200, total: 300 });
    expect(line.agents).toEqual([]);
    expect(log.filter((e) => e.event === "read")).toEqual([]);
    truncateSync(file, CAP + 1);
    const main = sessionEnd(file, { S076_GROW: JSON.stringify({ [file]: "" }) });
    expect(main.line.tokens).toBeNull();
    expect(main.log.filter((e) => e.event === "read")).toEqual([]);
  });
});

describe("S-076 AC2: only files in the session's own subagents/ folder are counted", () => {
  const meta = (type: string) => JSON.stringify({ agentType: type });

  /** `subagents/` contents: one agent at the top and one of a workflow run. */
  function agents(subagents: string, near: number, deep: number, type: string, model: string) {
    const run = join(subagents, "workflows", "run-1");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(subagents, "agent-near.jsonl"), entry(`near-${near}`, near, 1, model));
    writeFileSync(join(subagents, "agent-near.meta.json"), meta(type));
    writeFileSync(join(run, "agent-deep.jsonl"), entry(`deep-${deep}`, deep, 1, model));
    writeFileSync(join(run, "agent-deep.meta.json"), meta(type));
  }

  function session() {
    const home = temp("session");
    const file = join(home, "s-1.jsonl");
    writeFileSync(file, entry("main", 1, 1));
    const subagents = join(home, "s-1", "subagents");
    agents(subagents, 20, 300, "own-type", "model-a");
    return { home, file, subagents };
  }

  const OTHER = 5_000_000;
  // The folder replaced, and what is still counted when it is replaced before its first open.
  const folders: [string, (s: string) => string, number][] = [
    ["subagents/", (s) => s, 1],
    ["the session's folder", (s) => dirname(s), 1],
    ["subagents/workflows/", (s) => join(s, "workflows"), 21],
    ["subagents/workflows/run-1/", (s) => join(s, "workflows", "run-1"), 21],
  ];
  // Where the link leads: a folder elsewhere, one next to subagents/ whose name starts the same,
  // and another session's folder.
  const places: [string, (home: string) => string][] = [
    ["a folder elsewhere", () => join(temp("elsewhere"), "s-1", "subagents")],
    ["a folder beside it", (home) => join(home, "s-1", "subagents-2")],
    ["another session's folder", (home) => join(home, "s-2", "subagents")],
  ];

  for (const [what, folderOf, left] of folders) {
    for (const [where, place] of places) {
      if (what === "the session's folder" && where === "a folder beside it") continue;
      it(`${what} replaced by a link to ${where} after it was listed`, () => {
        for (const at of [1, 2, 3, 4]) {
          const { home, file, subagents } = session();
          const outside = place(home);
          agents(outside, OTHER, OTHER, "other-type", "model-b");
          const folder = folderOf(subagents);
          const target = join(outside, relative(subagents, folder));
          const swap = JSON.stringify({ folder, target, at });
          const { line, log } = sessionEnd(file, { S076_SWAP: swap });
          if (at === 1) {
            expect(log.map((e) => e.event)).toEqual(["swap"]);
            expect(line.tokens?.input).toBe(left);
          }
          expect(line.tokens?.input).toBeGreaterThanOrEqual(left);
          expect(line.tokens?.input).toBeLessThanOrEqual(321);
          const text = JSON.stringify(line);
          expect(text).not.toContain("model-b");
          expect(text).not.toContain("other-type");
          expect(text).not.toContain(String(OTHER));
        }
      });
    }
  }

  it("without a change every agent is counted, also through a link to the transcripts' folder", () => {
    const { home, file } = session();
    const link = join(temp("link"), "transcripts");
    symlinkSync(home, link);
    for (const path of [file, join(link, "s-1.jsonl"), join(home, "s-1", "..", "s-1.jsonl")]) {
      const { line } = sessionEnd(path);
      expect(line.tokens).toMatchObject({ input: 321, output: 3 });
      const found = (line.agents ?? []).map((a) => [a.agent_id, a.agent_type, a.tokens.input]);
      expect(found.sort()).toEqual([
        ["deep", "own-type", 300],
        ["near", "own-type", 20],
      ]);
    }
  });

  it("docs/model-routing.md states the limit on other systems", () => {
    const text = readFileSync("docs/model-routing.md", "utf8").replace(/\s+/g, " ");
    expect(text).toMatch(/on Linux/i);
    expect(text).toMatch(/other (operating )?systems/i);
  });
});

describe("S-076 AC3: a ledger line's problem is printed without terminal controls", () => {
  const AT = "2026-12-03T10:00:00.000Z";
  const TOKENS = { input: 1, output: 1, cache_creation: 0, cache_read: 0, total: 2 };
  const session = { session_id: "s", story: null, reason: null, ended_at: AT, duration_s: null };
  const agent = { agent_id: "a", agent_type: null, role: null, tier: null, effort: null };
  const run = { kind: "run", story: "S-101", session_id: "r", at: AT, duration_ms: 1, cost_usd: 0 };
  // The key of a run line's model and of a session agent's model, both with invalid tokens.
  const shapes: [string, (key: string) => Json][] = [
    ["a run line", (key) => ({ ...run, tokens: TOKENS, models: { [key]: { input: -1 } } })],
    [
      "a session line's agent",
      (key) => ({
        ...session,
        tokens: TOKENS,
        agents: [{ ...agent, tokens: TOKENS, models: { [key]: 3 } }],
      }),
    ],
  ];
  const odd: [string, string][] = [
    ["ESC and a CSI sequence", "\u001b[2J"],
    ["a one-character CSI", "\u009b31m"],
    ["an OSC sequence", "\u001b]0;title\u0007"],
    ["a carriage return and a line feed", "\r\n"],
    ["U+202E", "\u202e"],
    ["U+2028", "\u2028"],
    ["U+2029", "\u2029"],
  ];
  const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

  for (const [shape, line] of shapes) {
    it(`${shape}: spl ledger check and spl report replace them`, () => {
      const dir = project(GATE_PROJECT);
      mkdirSync(join(dir, ".sprint", "sprints"));
      writeFileSync(
        join(dir, ".sprint", "sprints", "sprint-01.md"),
        "---\nid: sprint-01\ndates: { start: 2026-01-05, end: 2026-01-16 }\nstories: [S-101]\n---\n",
      );
      const rows = odd.map(([, chars], i) => JSON.stringify(line(`left${i}${chars}right${i}`)));
      rows.push(JSON.stringify(line("plain-key")));
      writeFileSync(ledger(dir), `${rows.join("\n")}\n`);
      const clean = (text: string, what: string) => {
        for (const row of text.split("\n")) {
          expect(UNSAFE.test(row), `${what}: ${JSON.stringify(row)}`).toBe(false);
        }
        return text.split("\n").filter((row) => /left\d|plain-key/.test(row));
      };
      const check = cli(dir, ["ledger", "check", "--dir", dir]);
      expect(check.code).toBe(1);
      expect(check.stdout).toBe("");
      const shown = clean(check.stderr, "ledger check");
      expect(shown).toHaveLength(rows.length);
      odd.forEach(([what, chars], i) => {
        const text = chars.replace(new RegExp(UNSAFE, "gu"), "?");
        expect(shown[i], what).toContain(`line ${i + 1}: `);
        expect(shown[i], what).toContain(`left${i}${text}right${i}`);
      });
      expect(shown.at(-1)).toContain("models.plain-key");
      for (const format of ["text", "md"]) {
        const report = cli(dir, ["report", "sprint-01", "--format", format, "--dir", dir]);
        expect(report.code).toBe(1);
        const out = clean(report.stdout.replaceAll("\\", ""), `${format} stdout`);
        const err = clean(report.stderr, `${format} stderr`);
        for (const list of [out, err]) {
          expect(list).toHaveLength(rows.length);
          odd.forEach((_, i) => {
            expect(list[i]).toContain(`left${i}`);
            expect(list[i]).toContain(`right${i}`);
          });
        }
        expect(err[1]).toContain("left1?31mright1");
      }
    });
  }
});

describe("S-076 AC4: a ledger write does not follow a .sprint link", () => {
  /** Moves `.sprint/` out of the project and leaves a link to it; the folder it leads to. */
  function link(dir: string, absolute: boolean): string {
    const store = join(dirname(dir), "store");
    renameSync(join(dir, ".sprint"), store);
    symlinkSync(absolute ? store : "../store", join(dir, ".sprint"));
    return store;
  }

  function files(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const path = join(e.parentPath, e.name);
      out[relative(dir, path)] = e.isFile() ? readFileSync(path, "utf8") : "";
    }
    return out;
  }

  const EARLIER = '{"kind":"later"}\n';
  const variants: [string, boolean, boolean][] = [
    ["an absolute link, no ledger yet", true, false],
    ["a relative link, a ledger there", false, true],
  ];
  type Result = ReturnType<typeof cli>;
  const masked = (r: Result, dir: string): Result => ({
    code: r.code,
    stdout: r.stdout.replaceAll(dir, "<dir>"),
    stderr: r.stderr.replaceAll(dir, "<dir>"),
  });

  const gates: [string, Record<string, string>, string[], string[]][] = [
    ["one failed gate", { "S-101": "refined" }, ["amber"], ["move", "S-101", "specified"]],
    ["two failed gates", { "S-102": "refined" }, ["amber", "dusk"], ["move", "S-102", "specified"]],
  ];
  /** Two results of the same command: the second keeps the first's verdict and adds a warning. */
  function sameButOneWarning(first: Result, second: Result): void {
    const rows = (text: string) => text.split("\n").filter((l) => l.trim() !== "");
    expect(first.code).toBe(1);
    expect(second.code).toBe(1);
    expect(second.stdout).toBe(first.stdout);
    const known = rows(first.stderr);
    const extra = rows(second.stderr).filter((l) => !known.includes(l));
    expect(extra).toHaveLength(1);
    expect(extra[0]).toContain("<dir>/.sprint");
    expect(rows(second.stderr)).toHaveLength(known.length + 1);
  }

  for (const [how, absolute, present] of variants) {
    it(`spl check dod, ${how}: the same verdict and one warning`, () => {
      const run = (linked: boolean) => {
        const dir = project(GATE_PROJECT, { "S-102": "in_progress" });
        writeFileSync(join(dir, "trip-done"), "");
        if (linked && present) writeFileSync(ledger(dir), EARLIER);
        const store = linked ? link(dir, absolute) : join(dir, ".sprint");
        const before = files(store);
        const r = cli(dir, ["check", "dod", "S-102", "--dir", dir]);
        if (linked) expect(files(store)).toEqual(before);
        else expect(readFileSync(ledger(dir), "utf8")).toContain('"kind":"gate"');
        return masked(r, dir);
      };
      sameButOneWarning(run(false), run(true));
    });

    it(`spl move, ${how}: refused before any gate, as today`, () => {
      const dir = project(GATE_PROJECT, { "S-101": "refined" });
      writeFileSync(join(dir, "trip-amber"), "");
      if (present) writeFileSync(ledger(dir), EARLIER);
      const store = link(dir, absolute);
      const before = files(store);
      const r = cli(dir, ["move", "S-101", "specified", "--dir", dir]);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(join(dir, ".sprint"));
      expect(files(store)).toEqual(before);
    });
  }

  // `spl move` checks the story file's folders before the gates run, so its ledger write meets
  // a link only when `.sprint` became one meanwhile: here the first gate's command does that.
  for (const [what, statuses, trips, args] of gates) {
    it(`spl move, ${what}, .sprint a link once the gates ran: the same verdict and one warning`, () => {
      const run = (linked: boolean) => {
        const dir = project(GATE_PROJECT, statuses);
        for (const name of trips) writeFileSync(join(dir, `trip-${name}`), "");
        const store = join(dirname(dir), "store");
        if (linked) {
          const script = join(dir, "tools", "gate.mjs");
          const names = [join(dir, ".sprint"), store].map((p) => JSON.stringify(p));
          const swap = `import * as fs from "node:fs";
if (!fs.existsSync(${names[1]})) {
  fs.renameSync(${names.join(", ")});
  fs.symlinkSync(${names[1]}, ${names[0]});
}
`;
          writeFileSync(script, `${swap}${readFileSync(script, "utf8")}`);
        }
        const before = files(join(dir, ".sprint"));
        const r = cli(dir, [...args, "--dir", dir]);
        if (linked) expect(files(store)).toEqual(before);
        else expect(readFileSync(ledger(dir), "utf8")).toContain('"kind":"gate"');
        return masked(r, dir);
      };
      sameButOneWarning(run(false), run(true));
    });
  }

  const record = {
    id: "session-x",
    updated_at: "2026-12-03T21:00:27.795481Z",
    external_metadata: {
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_write_tokens: 3,
        cache_read_tokens: 4,
        cost_usd: 0.5,
      },
    },
  };
  for (const [how, absolute, present] of variants) {
    it(`spl ledger add-run and add-session, ${how}: exit 1 and name the path`, () => {
      const dir = project(GATE_PROJECT, { "S-101": "in_progress" });
      if (present) writeFileSync(ledger(dir), EARLIER);
      const store = link(dir, absolute);
      const before = files(store);
      const runs: [string[], string][] = [
        [["ledger", "add-run", RESULT, "--story", "S-101"], ""],
        [["ledger", "add-session", "-", "--story", "S-101"], JSON.stringify(record)],
      ];
      for (const [args, input] of runs) {
        // With the project as an absolute path, and as the working directory.
        for (const at of [["--dir", dir], []]) {
          const r = cli(dir, [...args, ...at], {}, input);
          expect(r.code, args.join(" ")).toBe(1);
          expect(r.stdout).toBe("");
          expect(r.stderr).toContain(at.length > 0 ? join(dir, ".sprint") : ".sprint");
          expect(files(store)).toEqual(before);
        }
      }
    });

    it(`SessionEnd, ${how}: says why and exits 1`, () => {
      const dir = project(HOOK_PROJECT, { "S-301": "in_progress" });
      if (present) writeFileSync(ledger(dir), EARLIER);
      const store = link(dir, absolute);
      const before = files(store);
      for (const env of [
        { CLAUDE_PROJECT_DIR: dir },
        { CLAUDE_PROJECT_DIR: dir, SPRINTLOOP_PROJECT_ROOT: dir },
      ]) {
        const input = JSON.stringify({ session_id: "s", cwd: dir, reason: "other" });
        const r = cli(dir, ["hook", "session-end"], env, input);
        expect(r.code).toBe(1);
        expect(r.stdout).toBe("");
        expect(r.stderr).toContain(join(dir, ".sprint"));
        expect(files(store)).toEqual(before);
      }
    });
  }

  it("a project reached through a link to its folder still gets its lines", () => {
    const dir = project(GATE_PROJECT, { "S-101": "in_progress" });
    const alias = join(temp("alias"), "to-proj");
    symlinkSync(dir, alias);
    const run = cli(alias, ["ledger", "add-run", RESULT, "--dir", alias]);
    expect(run.code, run.stderr).toBe(0);
    const input = JSON.stringify({ session_id: "s", cwd: alias, reason: "other" });
    const end = cli(alias, ["hook", "session-end"], { CLAUDE_PROJECT_DIR: alias }, input);
    expect(end.code, end.stderr).toBe(0);
    expect(readFileSync(ledger(dir), "utf8").trimEnd().split("\n")).toHaveLength(2);
  });
});

describe("S-076 AC5: a tier variable's value is taken as it is", () => {
  const tiers: [string, string, string][] = [
    ["explorer", "light", "SPRINTLOOP_MODEL_LIGHT"],
    ["reviewer", "strong", "SPRINTLOOP_MODEL_STRONG"],
  ];
  for (const [role, tier, variable] of tiers) {
    it(`${variable}: white space around the name denies the call, the plain name routes it`, () => {
      const dir = join(temp("route"), "proj");
      cpSync(HOOK_PROJECT, dir, { recursive: true });
      const workflow = join(dir, ".sprint", "workflow.yaml");
      const roles = `roles:\n  ${role}: { tier: ${tier} }\n`;
      writeFileSync(workflow, `${readFileSync(workflow, "utf8")}${roles}`);
      const call = (value: string) =>
        cli(
          dir,
          ["hook", "pre-tool-use"],
          { CLAUDE_PROJECT_DIR: dir, [variable]: value },
          JSON.stringify({
            session_id: "s",
            cwd: dir,
            tool_name: "Agent",
            tool_input: { subagent_type: `sprintloop:${role}`, prompt: "go" },
          }),
        );
      const plain = call("model-b");
      expect(plain.code, plain.stderr).toBe(0);
      expect(JSON.parse(plain.stdout).hookSpecificOutput.updatedInput.model).toBe("model-b");
      for (const value of [" model-b ", " model-b", "model-b ", "model-b\n", "\tmodel-b"]) {
        const r = call(value);
        expect(r.code, JSON.stringify(value)).toBe(2);
        const answer = JSON.parse(r.stdout).hookSpecificOutput;
        expect(answer.permissionDecision).toBe("deny");
        expect(answer.permissionDecisionReason).toContain(variable);
        expect(answer.permissionDecisionReason).toContain("not a plain model identifier");
        expect(answer.updatedInput).toBeUndefined();
      }
    });
  }
});

describe("S-076 AC6: a hook prints no YAML warning", () => {
  const roles = "roles:\n  explorer: { tier: light }\n";
  // An unknown tag, and a key that is a list: `yaml` warns about each in its own way.
  const workflowOdd = "note: !odd text\n? [one, two]\n: three\n";
  const workflowPlain = "note: text\nother: three\n";

  /** The project of one case; `odd` puts values that give a warning in the workflow or stories. */
  function make(odd: "none" | "workflow" | "stories", step: string): string {
    const dir = project(HOOK_PROJECT, { "S-301": "in_progress" });
    const workflow = join(dir, ".sprint", "workflow.yaml");
    const text = readFileSync(workflow, "utf8").replace("amber 0", step);
    writeFileSync(workflow, `${text}${roles}${odd === "workflow" ? workflowOdd : workflowPlain}`);
    if (odd !== "stories") return dir;
    for (const id of ["S-301", "S-302"]) {
      const file = join(dir, ".sprint", "stories", `${id}.md`);
      const story = readFileSync(file, "utf8");
      expect(story).toContain('title: "');
      writeFileSync(file, story.replace('title: "', 'title: !odd "'));
    }
    return dir;
  }

  it("the fixtures give warnings when parsed", () => {
    // One warning comes from the document, the other while it becomes a JavaScript value.
    const seen: string[] = [];
    const spy = vi.spyOn(process, "emitWarning").mockImplementation((w) => {
      seen.push(String(w));
    });
    try {
      parse(readFileSync(join(make("workflow", "amber 0"), ".sprint", "workflow.yaml"), "utf8"));
      expect(seen).toHaveLength(2);
      expect(seen[0]).toContain("!odd");
      expect(seen[1]).toContain("Keys with collection values");
      const story = join(make("stories", "amber 0"), ".sprint", "stories", "S-301.md");
      parse(readFileSync(story, "utf8").split("---\n")[1] as string);
      expect(seen).toHaveLength(3);
      expect(seen[2]).toContain("!odd");
    } finally {
      spy.mockRestore();
    }
  });

  const locked = "tests/acceptance/S-301.alpha.txt";
  type Case = [string, string, (dir: string) => Json, number, string, string?];
  const cases: Case[] = [
    [
      "PreToolUse, a denied write",
      "pre-tool-use",
      (dir) => ({ tool_name: "Write", tool_input: { file_path: join(dir, locked), content: "x" } }),
      2,
      "amber 0",
    ],
    [
      "PreToolUse, an allowed write",
      "pre-tool-use",
      (dir) => ({
        tool_name: "Write",
        tool_input: { file_path: join(dir, "src", "app.txt"), content: "x" },
      }),
      0,
      "amber 0",
    ],
    [
      "PreToolUse, a routed agent",
      "pre-tool-use",
      () => ({ tool_name: "Agent", tool_input: { subagent_type: "explorer", prompt: "go" } }),
      0,
      "amber 0",
    ],
    [
      "PostToolUse, nothing changed",
      "post-tool-use",
      () => ({ tool_name: "Bash", tool_input: { command: "true" }, tool_response: {} }),
      0,
      "amber 0",
    ],
    [
      "PostToolUse, a locked file changed",
      "post-tool-use",
      () => ({ tool_name: "Bash", tool_input: { command: "true" }, tool_response: {} }),
      2,
      "amber 0",
      locked,
    ],
    ["Stop, the checks pass", "stop", () => ({}), 0, "amber 0"],
    ["Stop, a check fails", "stop", () => ({}), 2, "amber 1"],
    ["SessionEnd", "session-end", () => ({ reason: "other" }), 0, "amber 0"],
  ];
  for (const [what, event, input, code, step, changed] of cases) {
    it(`${what}: the same answer and messages as without them`, () => {
      const run = (odd: "none" | "workflow" | "stories") => {
        const dir = make(odd, step);
        if (changed !== undefined) writeFileSync(join(dir, changed), "changed\n");
        const text = JSON.stringify({ session_id: "s", cwd: dir, ...input(dir) });
        const env = { CLAUDE_PROJECT_DIR: dir, SPRINTLOOP_MODEL_LIGHT: "model-b" };
        const r = cli(dir, ["hook", event], env, text);
        const mask = (s: string) =>
          s.replaceAll(dir, "<dir>").replace(/\b[0-9a-f]{7,40}\b/g, "SHA");
        const story =
          event === "session-end" ? JSON.parse(readFileSync(ledger(dir), "utf8")).story : null;
        return { code: r.code, stdout: mask(r.stdout), stderr: mask(r.stderr), story };
      };
      const plain = run("none");
      expect(plain.code, plain.stderr).toBe(code);
      expect(run("workflow")).toEqual(plain);
      expect(run("stories")).toEqual(plain);
    });
  }
});
