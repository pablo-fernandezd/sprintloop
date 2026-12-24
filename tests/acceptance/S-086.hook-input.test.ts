// Acceptance tests for S-086: the hooks and `spl ledger add-run -` / `add-session -` read all of
// their input, however long it is and however slowly it comes.
// Locked oracle: do not edit while S-086 is in progress.
//
// Every test starts this repository's built CLI (dist/cli.js), or the plugin's launcher with that
// CLI as the `spl` on PATH, as a child process and writes to its standard input in parts, with
// pauses. The input goes through a socket pair (what Node's `stdio: "pipe"` makes) or through a
// FIFO (a pipe of the system, 64 KB). The answer to compare with is the one for the same input as a
// file, which is all there from the start.
//
// Projects are copies of S-014's fixture project in a folder whose name holds characters of three
// and four bytes, with S-301 in progress. Where parts end inside those characters, only the input's
// `cwd` names that folder, so a hook that loses a byte of it finds no project.
//
// AC5 (the earlier stories' locked files) has no test here: those files are the test.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  write,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const HOOKS_JSON = resolve("plugin/hooks/hooks.json");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const TRANSCRIPT = resolve(
  "tests/fixtures/locked/S-014/transcript/778bd64b-c57f-4618-b1ae-9394f0127c21.jsonl",
);
const LOCKED = "tests/acceptance/S-301.alpha.txt";
const FOLDER = "work €5 😀";
const TIMEOUT = 180_000;
const EVENTS = ["pre-tool-use", "post-tool-use", "stop", "session-end"] as const;
type Event = (typeof EVENTS)[number];

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s086-")));
  dirs.push(dir);
  return dir;
}

const SPL_BIN = join(temp(), "bin");
mkdirSync(SPL_BIN);
writeFileSync(
  join(SPL_BIN, "spl"),
  `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
);
chmodSync(join(SPL_BIN, "spl"), 0o755);

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV };
  for (const name of Object.keys(env)) {
    if (/^(SPRINTLOOP_|SPL_|CLAUDE_|GIT_(DIR|WORK_TREE|INDEX_FILE)$)/.test(name)) delete env[name];
  }
  env.PATH = [SPL_BIN, dirname(process.execPath), process.env.PATH ?? ""].join(delimiter);
  return env;
}

function git(dir: string, ...args: string[]): void {
  const quiet = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];
  const r = spawnSync("git", [...quiet, ...args], { cwd: dir, encoding: "utf8", env: baseEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function edit(file: string, from: RegExp, to: string): void {
  const before = readFileSync(file, "utf8");
  expect(before, file).toMatch(from);
  writeFileSync(file, before.replace(from, to));
}

/** A repository with the project and S-301 in progress, made once: the projects are copies. */
const TEMPLATE = join(temp(), FOLDER);
beforeAll(() => {
  cpSync(PROJECT, TEMPLATE, { recursive: true });
  appendFileSync(
    join(TEMPLATE, ".sprint", "workflow.yaml"),
    "roles:\n  explorer: { tier: light, effort: low }\n",
  );
  edit(join(TEMPLATE, ".sprint/stories/S-301.md"), /^status: .*$/m, "status: in_progress");
  git(TEMPLATE, "init", "-q", "-b", "main");
  git(TEMPLATE, "add", "-A", "--", ".", ":(exclude)tests");
  git(TEMPLATE, "commit", "-q", "-m", "chore: base");
  git(TEMPLATE, "add", "-A", "--", LOCKED, "tests/fixtures/locked/S-301");
  git(TEMPLATE, "commit", "-q", "-m", "test(S-301): lock acceptance tests");
  git(TEMPLATE, "add", "-A");
  git(TEMPLATE, "commit", "-q", "-m", "test(S-302): lock acceptance tests");
});

/** A new project whose Definition of Done is the step `step`. */
function project(step = "amber 0"): string {
  const dir = join(temp(), FOLDER);
  cpSync(TEMPLATE, dir, { recursive: true });
  const workflow = join(dir, ".sprint", "workflow.yaml");
  edit(workflow, /- node tools\/step\.mjs .*$/m, `- node tools/step.mjs ${step}`);
  return dir;
}

// ---------------------------------------------------------------------------------------------
// Running a command with its input in parts.

/** Bytes to write, or a pause in milliseconds. */
type Step = Buffer | number;

interface Call {
  /** The arguments of `spl`. */
  args: string[];
  steps?: Step[];
  /** Standard input is this file, or closed, instead of `steps`. */
  stdin?: { file: string } | "closed";
  /** Keep the input open after the last step; `every` writes a space again and again. */
  hold?: { every?: number };
  through?: "socket" | "fifo";
  launcher?: boolean;
  env?: Record<string, string>;
}

interface Answer {
  code: number | null;
  stdout: string;
  stderr: string;
  /** From the start of the process until it ended and nothing held its output any more. */
  ms: number;
}

const writeTo = promisify(write);

/** A new FIFO: an end to give to the child and one to write to. */
function fifo(): { read: number; write: number } {
  const file = join(temp(), "input");
  expect(spawnSync("mkfifo", [file]).status).toBe(0);
  const both = openSync(file, "r+"); // so that neither of the next two waits for the other
  const ends = { read: openSync(file, "r"), write: openSync(file, "w") };
  closeSync(both);
  return ends;
}

/** Starts `call` in an empty folder, which is also the launch folder unless `env` names another. */
async function run(call: Call): Promise<Answer> {
  const pipe = call.through === "fifo" ? fifo() : undefined;
  const file =
    typeof call.stdin === "object" ? openSync(call.stdin.file, "r") : (pipe?.read ?? undefined);
  const command = call.launcher
    ? ["/bin/sh", LAUNCHER, ...call.args.slice(1)]
    : [process.execPath, CLI, ...call.args];
  if (call.stdin === "closed") command.unshift("/bin/sh", "-c", 'exec "$@" <&-', "sh");
  const cwd = temp();
  const [program = "", ...args] = command;
  const started = performance.now();
  const child: ChildProcess = spawn(program, args, {
    cwd,
    env: {
      ...baseEnv(),
      CLAUDE_PROJECT_DIR: cwd,
      SPRINTLOOP_CHECKOUTS: dirs.join(delimiter), // whose commands run is S-091's
      ...call.env,
    },
    stdio: [file ?? "pipe", "pipe", "pipe"],
  });
  if (file !== undefined) closeSync(file);
  child.stdin?.on("error", () => {}); // the child may end before it has read everything
  const text = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const) {
    child[name]?.setEncoding("utf8").on("data", (part: string) => {
      text[name] += part;
    });
  }
  let over = false;
  const ended = new Promise<Answer>((done, fail) => {
    child.on("error", fail);
    child.on("close", (code) => {
      over = true;
      done({ code, ...text, ms: performance.now() - started });
    });
  });
  const guard = setTimeout(() => child.kill("SIGKILL"), TIMEOUT / 2);
  // Pauses add up from the start, so that a busy machine does not make the whole input later.
  let due = started;
  const pause = (ms: number) => {
    due += ms;
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<void>((done) => {
      timer = setTimeout(done, due - performance.now());
    });
    return Promise.race([wait, ended]).finally(() => clearTimeout(timer));
  };
  const put = async (bytes: Buffer) => {
    if (pipe === undefined) child.stdin?.write(bytes);
    else {
      for (let at = 0; at < bytes.length && !over; ) {
        const n = await writeTo(pipe.write, bytes, at).then(
          (r) => r.bytesWritten,
          () => bytes.length, // nobody reads any more
        );
        at += n;
      }
    }
  };
  for (const step of call.steps ?? []) {
    if (over) break;
    await (typeof step === "number" ? pause(step) : put(step));
  }
  while (call.hold !== undefined && !over) {
    await (call.hold.every === undefined ? ended : pause(call.hold.every));
    if (call.hold.every !== undefined && !over) await put(Buffer.from(" "));
  }
  if (pipe !== undefined) closeSync(pipe.write);
  child.stdin?.end();
  const answer = await ended;
  clearTimeout(guard);
  child.stdin?.destroy();
  return answer;
}

/** `text` in three parts, the first two of which end inside a character. */
function parts(text: string): [Buffer, Buffer, Buffer] {
  const bytes = Buffer.from(text);
  const one = bytes.indexOf("€") + 1;
  const two = bytes.indexOf("😀", one + 2) + 2;
  expect(one).toBeGreaterThan(0);
  expect(two).toBeGreaterThan(one);
  return [bytes.subarray(0, one), bytes.subarray(one, two), bytes.subarray(two)];
}

/** Parts of `size` bytes with a short pause after each `each`-th one. */
function chunks(text: string, size: number, each: number): Step[] {
  const bytes = Buffer.from(text);
  const steps: Step[] = [];
  for (let at = 0; at < bytes.length; at += size) {
    steps.push(bytes.subarray(at, at + size));
    if ((at / size) % each === each - 1) steps.push(60);
  }
  return steps;
}

// ---------------------------------------------------------------------------------------------
// The calls and what they leave behind.

const inputOf = (dir: string, more: Record<string, unknown>) =>
  JSON.stringify({ cwd: dir, session_id: "s086-€-😀", permission_mode: "default", ...more });

const writeCall = (dir: string, path: string, content = "short") =>
  inputOf(dir, {
    hook_event_name: "PreToolUse",
    tool_name: "Write",
    // The path comes last, so that a hook that stops early never sees it.
    tool_input: { content, file_path: join(dir, path) },
  });

interface Case {
  name: string;
  event: Event;
  /** The Definition of Done step. */
  step?: string;
  prepare?: (dir: string) => void;
  input: (dir: string) => string;
  env?: Record<string, string>;
  /** What the answer to the input as a file is, so that the comparison compares something. */
  code: number;
  says: RegExp;
  leaves?: string[];
}

const PASSES: Record<Event, Case> = {
  "pre-tool-use": {
    name: "a write that is allowed",
    event: "pre-tool-use",
    input: (dir) => writeCall(dir, "src/app.txt"),
    code: 0,
    says: /^$/,
  },
  "post-tool-use": {
    name: "locked files that match HEAD",
    event: "post-tool-use",
    input: (dir) => inputOf(dir, { hook_event_name: "PostToolUse", tool_name: "Bash" }),
    code: 0,
    says: /^$/,
  },
  stop: {
    name: "a Definition of Done that passes",
    event: "stop",
    step: "amber 0",
    input: (dir) => inputOf(dir, { hook_event_name: "Stop" }),
    code: 0,
    says: /S-301/,
    leaves: ["run.log"],
  },
  "session-end": {
    name: "a session with a transcript",
    event: "session-end",
    input: (dir) =>
      inputOf(dir, {
        hook_event_name: "SessionEnd",
        reason: "other",
        transcript_path: TRANSCRIPT,
      }),
    code: 0,
    says: /^$/,
    leaves: [".sprint/ledger.jsonl"],
  },
};

const SPEAKS: Record<Event, Case> = {
  "pre-tool-use": {
    name: "a write to a locked file",
    event: "pre-tool-use",
    input: (dir) => writeCall(dir, LOCKED),
    code: 2,
    says: /tests\/acceptance\/\*\*/,
  },
  "post-tool-use": {
    name: "a locked file that was changed",
    event: "post-tool-use",
    prepare: (dir) => writeFileSync(join(dir, LOCKED), "changed\n"),
    input: (dir) => inputOf(dir, { hook_event_name: "PostToolUse", tool_name: "Bash" }),
    code: 2,
    says: /S-301\.alpha\.txt/,
  },
  stop: {
    name: "a Definition of Done that fails",
    event: "stop",
    step: "cedar 1",
    input: (dir) => inputOf(dir, { hook_event_name: "Stop" }),
    code: 2,
    says: /cedar failed/,
    leaves: ["run.log"],
  },
  "session-end": {
    name: "a session without one",
    event: "session-end",
    input: (dir) => inputOf(dir, { hook_event_name: "SessionEnd", reason: "clear" }),
    code: 0,
    says: /^$/,
    leaves: [".sprint/ledger.jsonl"],
  },
};

const REWRITES: Case = {
  name: "an agent call that is rewritten",
  event: "pre-tool-use",
  input: (dir) =>
    inputOf(dir, {
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: { subagent_type: "sprintloop:explorer", prompt: "find the naïve 😀 for 5 €" },
    }),
  env: { SPRINTLOOP_MODEL_LIGHT: "model-a", CLAUDE_PROJECT_DIR: "" },
  code: 0,
  says: /find the naïve 😀 for 5 €.*"model":"model-a"/,
};

/** `text` without the project's folder and without times. */
const masked = (text: string, dir: string) =>
  text
    .replaceAll(basename(dirname(dir)), "<temp>")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>")
    .replace(/"duration_s":\d+/g, '"duration_s":0')
    .replace(/\d+(\.\d+)? ?m?s\b/g, "<time>");

/** Every file of the project outside `.git`, with its text. */
function files(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    if (name === ".git" || name.startsWith(".git/")) continue;
    if (statSync(join(dir, name)).isFile()) {
      found[name] = masked(readFileSync(join(dir, name), "utf8"), dir);
    }
  }
  return found;
}

/** The case with its input as a file: the answer and the files that the others must give too. */
async function fromFile(c: Case) {
  const dir = project(c.step);
  c.prepare?.(dir);
  const before = files(dir);
  const file = join(temp(), "input.json");
  writeFileSync(file, c.input(dir));
  const r = await run({ args: ["hook", c.event], stdin: { file }, ...(c.env && { env: c.env }) });
  expect(r.code, r.stdout + r.stderr).toBe(c.code);
  expect(r.stdout + r.stderr).toMatch(c.says);
  const after = files(dir);
  expect(Object.keys(after).filter((f) => !(f in before))).toEqual(c.leaves ?? []);
  return shape(r, dir, after);
}

const shape = (r: Answer, dir: string, after = files(dir)) => ({
  code: r.code,
  stdout: masked(r.stdout, dir),
  stderr: masked(r.stderr, dir),
  files: after,
});

/** The case with its input written as `steps(text)`. */
async function inSteps(c: Case, steps: (text: string) => Step[], through: "socket" | "fifo") {
  const dir = project(c.step);
  c.prepare?.(dir);
  const env = c.env === undefined ? {} : { env: c.env };
  const r = await run({ args: ["hook", c.event], steps: steps(c.input(dir)), through, ...env });
  return shape(r, dir);
}

const timeoutOf = (event: Event): number => {
  const name = {
    "pre-tool-use": "PreToolUse",
    "post-tool-use": "PostToolUse",
    stop: "Stop",
    "session-end": "SessionEnd",
  }[event];
  const { hooks } = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, { hooks: { timeout: number }[] }[]>;
  };
  const timeout = hooks[name]?.[0]?.hooks[0]?.timeout;
  expect(typeof timeout, event).toBe("number");
  return Number(timeout) * 1000;
};

/** Asserts that the hook did not judge its input: exit 2 (SessionEnd: no line), and why. */
function expectClosed(event: Event, r: Answer, why: RegExp, label: string): void {
  const said = `${label}\n${r.stdout}${r.stderr}`;
  expect(r.stderr, said).toMatch(why);
  if (event !== "session-end") expect(r.code, said).toBe(2);
  if (event === "pre-tool-use") {
    const answer = JSON.parse(r.stdout).hookSpecificOutput;
    expect(answer.permissionDecision, said).toBe("deny");
    expect(answer.permissionDecisionReason, said).toMatch(why);
  }
  expect(r.ms, said).toBeLessThan(timeoutOf(event));
}

// ---------------------------------------------------------------------------------------------

describe("S-086 AC1: a long input gets the answer of a short one", () => {
  const line = 'const café = "5 €"; // 😀 \\ tests/acceptance/**\n';
  const long = (bytes: number) => line.repeat(Math.ceil(bytes / Buffer.byteLength(line)));

  for (const launcher of [false, true]) {
    for (const [what, path, code] of [
      ["allowed", "src/app.txt", 0],
      ["denied by its rule", LOCKED, 2],
    ] as const) {
      const via = launcher ? "spl-hook.sh" : "spl hook";
      it(
        `${via}: ${what}, at 1 MB and at 6 MB, in one write and in many`,
        async () => {
          const dir = project();
          const args = ["hook", "pre-tool-use"];
          // The launcher finds the project, and so its `spl`, from the launch folder.
          const env = launcher ? { CLAUDE_PROJECT_DIR: dir } : {};
          const short = await run({
            args,
            launcher,
            env,
            steps: [Buffer.from(writeCall(dir, path))],
          });
          expect(short.code, short.stderr).toBe(code);
          if (code === 0) expect(short.stdout + short.stderr).toBe("");
          else {
            const { permissionDecisionReason } = JSON.parse(short.stdout).hookSpecificOutput;
            expect(permissionDecisionReason).toContain("tests/acceptance/**");
            expect(permissionDecisionReason).toContain("S-301");
          }
          const one = writeCall(dir, path, long(1_048_576));
          const six = writeCall(dir, path, long(6 * 1_048_576));
          expect(Buffer.byteLength(one)).toBeGreaterThan(1_048_576);
          for (const through of ["socket", "fifo"] as const) {
            for (const [label, steps] of [
              ["1 MB, one write", [Buffer.from(one)]],
              ["1 MB, in parts of 50,001 bytes", chunks(one, 50_001, 5)],
              ["6 MB, in parts of 1 MB", chunks(six, 1_000_003, 2)],
            ] as const) {
              const r = await run({ args, launcher, env, through, steps: [...steps] });
              const { ms: _, ...answer } = r;
              const { ms: __, ...expected } = short;
              expect(answer, `${label}, ${through}`).toEqual(expected);
            }
          }
        },
        TIMEOUT,
      );
    }
  }
});

describe("S-086 AC2: an input that comes in parts gets the answer of one that is there", () => {
  // The first part after 1 s, a long pause in the middle, and the end 1.5 s after the last part,
  // when the text is already a whole JSON object.
  const slow = (text: string): Step[] => {
    const [one, two, three] = parts(text);
    return [1000, one, 400, two, 3500, three, 1500];
  };
  const all = [...Object.values(PASSES), ...Object.values(SPEAKS), REWRITES];
  for (const event of EVENTS) {
    it(
      `${event}: ${all
        .filter((c) => c.event === event)
        .map((c) => c.name)
        .join("; ")}`,
      async () => {
        const cases = all.filter((c) => c.event === event);
        expect(cases.length).toBeGreaterThan(1);
        await Promise.all(
          cases.map(async (c) => {
            const expected = await fromFile(c);
            const [socket, pipe] = await Promise.all([
              inSteps(c, slow, "socket"),
              inSteps(c, slow, "fifo"),
            ]);
            expect(socket, `${c.name}, socket`).toEqual(expected);
            expect(pipe, `${c.name}, fifo`).toEqual(expected);
          }),
        );
      },
      TIMEOUT,
    );
  }

  it(
    "an input whose first part alone would be judged otherwise",
    async () => {
      const dir = project();
      // A whole JSON object for an allowed call, and then more: together they are not JSON.
      const whole = writeCall(dir, "src/app.txt");
      for (const through of ["socket", "fifo"] as const) {
        const steps = [Buffer.from(whole), 1500, Buffer.from('{"tool_name":"Bash"}')];
        const r = await run({ args: ["hook", "pre-tool-use"], steps, through });
        expectClosed("pre-tool-use", r, /malformed/i, through);
      }
    },
    TIMEOUT,
  );
});

describe("S-086 AC3: an input that is empty or is not a JSON object", () => {
  const bad: [string, RegExp, (dir: string) => Pick<Call, "steps" | "stdin" | "through">][] = [
    ["a pipe that ends at once", /input.*empty/i, () => ({ steps: [] })],
    ["a pipe that ends after 1 s", /input.*empty/i, () => ({ steps: [1000], through: "fifo" })],
    ["/dev/null", /input.*empty/i, () => ({ stdin: { file: "/dev/null" } })],
    ["closed", /input.*empty/i, () => ({ stdin: "closed" })],
    ...["[1, 2]", "[]", "null", "7", '"text"', "nope", "\n"].map((text): (typeof bad)[number] => [
      JSON.stringify(text),
      /input.*malformed/i,
      () => ({ steps: [Buffer.from(text)] }),
    ]),
    [
      "an object cut before its end, late",
      /input.*malformed/i,
      (dir) => ({ steps: [700, Buffer.from(writeCall(dir, "src/app.txt").slice(0, -1))] }),
    ],
    [
      "an object in an array",
      /input.*malformed/i,
      (dir) => ({ steps: [Buffer.from(`[${writeCall(dir, "src/app.txt")}]`)], through: "fifo" }),
    ],
  ];

  for (const event of EVENTS) {
    it(
      `${event} fails closed and says so, directly and through the launcher`,
      async () => {
        const dir = project();
        const before = files(dir);
        for (const [name, why, input] of bad) {
          const call = { args: ["hook", event], env: { CLAUDE_PROJECT_DIR: dir }, ...input(dir) };
          const answers = await Promise.all([run(call), run({ ...call, launcher: true })]);
          answers.forEach((r, i) => {
            expectClosed(event, r, why, `${name}, ${i === 0 ? "directly" : "launcher"}`);
          });
        }
        expect(files(dir)).toEqual(before);
      },
      TIMEOUT,
    );
  }
});

describe.concurrent("S-086 AC3: the 20 seconds", () => {
  // Each holds a whole input that would pass, so a hook that judges what it has exits 0.
  const held: [string, (text: string) => Partial<Call>][] = [
    ["a whole object with no end", (text) => ({ steps: [Buffer.from(text)], hold: {} })],
    [
      "a whole object that ends after 26 s, through the launcher",
      (text) => ({ steps: [Buffer.from(text), 26_000], launcher: true }),
    ],
    ["not one byte", () => ({ hold: {}, through: "fifo" })],
    [
      "a space every 0.4 s after a whole object",
      (text) => ({ steps: [500, Buffer.from(text)], hold: { every: 400 }, through: "fifo" }),
    ],
  ];

  it(
    "an input that has not ended by then is not judged, and the hook ends by itself",
    async () => {
      const calls = EVENTS.flatMap((event) => held.map((h) => ({ event, held: h })));
      await Promise.all(
        calls.map(async ({ event, held: [name, input] }) => {
          const c = PASSES[event];
          const dir = project(c.step);
          const before = files(dir);
          const env = { CLAUDE_PROJECT_DIR: dir };
          const r = await run({ args: ["hook", event], env, ...input(c.input(dir)) });
          const label = `${event}: ${name}`;
          expectClosed(event, r, /input did not end/i, label);
          expect(r.ms, label).toBeGreaterThan(19_500);
          expect(r.ms, label).toBeLessThan(30_000);
          expect(files(dir), label).toEqual(before);
        }),
      );
    },
    TIMEOUT,
  );

  it(
    "an input that ends 16 s after the start is judged as usual",
    async () => {
      const late = (text: string): Step[] => {
        const [one, two, three] = parts(text);
        return [300, one, 15_000, two, 200, three, 500];
      };
      await Promise.all(
        Object.values(SPEAKS).map(async (c) => {
          const [expected, answer] = await Promise.all([fromFile(c), inSteps(c, late, "socket")]);
          expect(answer, c.name).toEqual(expected);
        }),
      );
    },
    TIMEOUT,
  );

  it(
    "after a late input, the check that follows has the time that is left before the timeout",
    async () => {
      const real = (process.env.PATH ?? "")
        .split(delimiter)
        .map((d) => join(d, "git"))
        .find((f) => f.startsWith("/") && existsSync(f));
      /** The check of a changed locked file, with 14 s left and a git that takes `s` more seconds. */
      const slowly = async (s: number) => {
        const bin = temp();
        writeFileSync(join(bin, "git"), `#!/bin/sh\nsleep ${s}\nexec '${real}' "$@"\n`);
        chmodSync(join(bin, "git"), 0o755);
        const c = SPEAKS["post-tool-use"];
        const dir = project();
        c.prepare?.(dir);
        const env = { PATH: `${bin}${delimiter}${baseEnv().PATH}` };
        const steps = [Buffer.from(c.input(dir)), 16_000];
        const r = await run({ args: ["hook", c.event], steps, env });
        expect(r.code, r.stderr).toBe(2);
        expect(r.ms).toBeGreaterThan(16_000);
        expect(r.ms, r.stderr).toBeLessThan(timeoutOf(c.event));
        return r.stderr;
      };
      // The hook starts git about five times: 5 s are enough, 25 s are not.
      const [enough, tooSlow] = await Promise.all([slowly(1), slowly(5)]);
      expect(enough).toMatch(SPEAKS["post-tool-use"].says);
      expect(tooSlow).toMatch(/failed closed/);
      expect(tooSlow).not.toMatch(/input/);
    },
    TIMEOUT,
  );
});

describe.concurrent("S-086 AC4: a record from a pipe gives the line that it gives as a file", () => {
  const usage = {
    input_tokens: 11,
    output_tokens: 222,
    cache_creation_input_tokens: 3333,
    cache_read_input_tokens: 44444,
  };
  const model = {
    inputTokens: 11,
    outputTokens: 222,
    cacheCreationInputTokens: 3333,
    cacheReadInputTokens: 44444,
    costUSD: 0.75,
  };
  const records: [string, string[], (filler: string) => string, RegExp][] = [
    [
      "add-run",
      [],
      (filler) =>
        JSON.stringify({
          type: "result",
          result: filler,
          session_id: "run-€-😀",
          duration_ms: 4567,
          total_cost_usd: 0.75,
          num_turns: 3,
          usage,
          modelUsage: { "model-a": model },
        }),
      /"kind":"run","story":"S-301","session_id":"run-€-😀"/,
    ],
    [
      "add-session",
      ["--story", "S-302"],
      (filler) =>
        JSON.stringify({
          title: filler,
          id: "session-€-😀",
          updated_at: "2026-12-03T21:00:27.795481Z",
          external_metadata: {
            usage: {
              input_tokens: 5,
              output_tokens: 66,
              cache_write_tokens: 777,
              cache_read_tokens: 8888,
              cost_usd: 1.25,
            },
          },
        }),
      /"kind":"session","session_id":"session-€-😀","story":"S-302"/,
    ],
  ];
  // The filler has no character of more than one byte, so that parts() cuts the id.
  const filler = (bytes: number) => "a long answer. ".repeat(Math.ceil(bytes / 15));
  const late = (text: string): Step[] => [1000, Buffer.from(text), 700];
  const inParts = (text: string): Step[] => {
    const [one, two, three] = parts(text);
    return [1000, one, 1200, two, 300, three, 700];
  };

  for (const [command, more, record, expected] of records) {
    const args = (source: string, dir: string) =>
      ["ledger", command, source, "--dir", dir].concat(more);
    const ledger = (dir: string) => {
      const file = join(dir, ".sprint", "ledger.jsonl");
      return existsSync(file) ? masked(readFileSync(file, "utf8"), dir) : "";
    };

    it(
      `spl ledger ${command} -`,
      async () => {
        const inputs: [string, number, (text: string) => Step[], "socket" | "fifo"][] = [
          ["one second late", 1, late, "socket"],
          ["one second late", 1, late, "fifo"],
          ["in parts", 1, inParts, "socket"],
          ["100 KB at once", 100_000, (text) => [Buffer.from(text)], "fifo"],
          ["2 MB at once", 2_000_000, (text) => [Buffer.from(text)], "socket"],
          ["100 KB in parts", 100_000, inParts, "fifo"],
          ["2 MB in parts", 2_000_000, inParts, "socket"],
          ["23 seconds late: it has no time limit", 1, (text) => [23_000, ...late(text)], "fifo"],
        ];
        await Promise.all(
          inputs.map(async ([name, size, steps, through]) => {
            const [a, b] = [project(), project()];
            const text = record(filler(size));
            const file = join(temp(), "record.json");
            writeFileSync(file, text);
            const whole = await run({ args: args(file, a) });
            expect(whole.code, whole.stderr).toBe(0);
            expect(ledger(a)).toMatch(expected);
            const piped = await run({ args: args("-", b), steps: steps(text), through });
            const label = `${name}, ${through}`;
            expect(shape(piped, b), label).toEqual(shape(whole, a));
            expect(ledger(b).split("\n").length, label).toBe(2);
          }),
        );
      },
      TIMEOUT,
    );
  }

  it(
    "a record that is empty or cut writes no line and exits 1, late or not",
    async () => {
      await Promise.all(
        records.flatMap(([command, more, record]) =>
          [[], [1000], [1000, Buffer.from(record("x").slice(0, -1)), 500]].map(async (steps) => {
            const dir = project();
            const before = files(dir);
            const args = ["ledger", command, "-", "--dir", dir, ...more];
            const r = await run({ args, steps, through: "fifo" });
            expect(r.code, r.stdout + r.stderr).toBe(1);
            expect(r.stderr).toMatch(/not JSON/);
            expect(files(dir)).toEqual(before);
          }),
        ),
      );
    },
    TIMEOUT,
  );
});
