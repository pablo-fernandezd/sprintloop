// Reviewer-written acceptance tests for S-013, second strengthening (ADR 0008). Locked oracle
// once committed.
//
// They assert only what S-013's criteria already require, where the spec tests and the first
// strict file let a mutant through after review round 1. Skills run on the pinned Claude Code
// (2.1.331) against a local stub API, so no request leaves the machine: `render` records the
// first request and kills the CLI, as the spec tests do; `session` plays a model that answers with
// fixed tool calls and records what the CLI returned for each.
//
// AC1 (strict-2). With `disableSkillShellExecution: true`, the CLI does not run start's
// `` !`spl check dor` `` line, so the model must run the check. The instruction to run it must
// hold exactly when the DoR result is not shown (a condition that runs it only when the success
// line is shown never runs it there), and no instruction may let the model carry on after the
// check fails.
//
// AC2 (strict-2). With `disableSkillShellExecution: true`, the CLI does not put the template in
// pr's prompt and does not stop pr when the repository has none, so the prompt must tell the model
// to read `.github/pull_request_template.md` itself and to stop when it is missing.
//
// AC3 (strict-2). retro writes each proposal as a file under `.sprint/proposals/`. Its tool rules
// (`allowed-tools`, `disallowed-tools`) must leave that write possible: with edits accepted, a
// model that writes `.sprint/proposals/<today>-<slug>.md` during `/sprintloop:retro` gets the file.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const SPL = join(ROOT, "dist", "cli.js");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-013");
const TIMEOUT = 120_000;
const NO_SHELL = { disableSkillShellExecution: true };

const dirs: string[] = [];
let shimDir = "";

beforeAll(() => {
  expect(existsSync(SPL), "build first: dist/cli.js is missing").toBe(true);
  shimDir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s013s2-bin-")));
  const shim = join(shimDir, "spl");
  writeFileSync(shim, `#!/bin/sh\nexec node ${JSON.stringify(SPL)} "$@"\n`);
  chmodSync(shim, 0o755);
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function env(home: string, apiUrl = "http://127.0.0.1:9"): NodeJS.ProcessEnv {
  return {
    PATH: `${shimDir}${delimiter}${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: apiUrl,
  };
}

function cli(args: string[], home: string) {
  const r = spawnSync(CLAUDE, args, {
    cwd: home,
    env: env(home),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Installs a copy of the marketplace in a fresh HOME, after `change` edits its skills folder. */
function install(
  change: (skills: string) => void = () => {},
  settings: Record<string, unknown> = {},
): string {
  const market = tempDir("spl-s013s2-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  change(join(market, "plugin", "skills"));
  const home = tempDir("spl-s013s2-home-");
  const added = cli(["plugin", "marketplace", "add", market], home);
  expect(added.status, added.out).toBe(0);
  const installed = cli(["plugin", "install", "sprintloop@sprintloop"], home);
  expect(installed.status, installed.out).toBe(0);
  const file = join(home, ".claude", "settings.json");
  const current = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)
    : {};
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...current, ...settings }, null, 2));
  return home;
}

/** A copy of a locked fixture repository, with some of its stories set to another status. */
function repo(name: string, status: Record<string, string> = {}): string {
  const dir = tempDir("spl-s013s2-repo-");
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  for (const [id, value] of Object.entries(status)) {
    const file = join(dir, ".sprint", "stories", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, `status: ${value}`));
  }
  return dir;
}

interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

interface Run {
  /** Requests that reached the stub API. */
  requests: number;
  /** The rendered skill in the first request: the text after its "Base directory" line. */
  prompt: string;
  /** The text of each tool result the CLI sent back, in order. */
  results: string[];
  /** The `result` text of the CLI's final message, or "" if it was killed first. */
  result: string;
  out: string;
}

/** One server-sent event stream for a model turn that makes one tool call. */
function toolTurn(n: number, call: ToolCall): string {
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: `msg_${n}`,
          type: "message",
          role: "assistant",
          model: "stub",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: `toolu_${n}`, name: call.name, input: {} },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

/**
 * Runs `claude -p <prompt>` in `cwd` against a stub model that answers request i with `calls[i]`;
 * at the first request past the calls it records the tool results and kills the CLI.
 */
function session(
  home: string,
  cwd: string,
  prompt: string,
  calls: ToolCall[] = [],
  args: string[] = [],
): Promise<Run> {
  return new Promise((done, fail) => {
    const bodies: string[] = [];
    let out = "";
    let child: ReturnType<typeof spawn> | undefined;
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk: Buffer) => {
        data += chunk.toString();
      });
      req.on("end", () => {
        if (!(req.url ?? "").startsWith("/v1/messages") || (req.url ?? "").includes("count")) {
          res.writeHead(404).end("{}");
          return;
        }
        bodies.push(data);
        const call = calls[bodies.length - 1];
        if (call) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(toolTurn(bodies.length, call));
          return;
        }
        child?.kill("SIGKILL");
        res.destroy();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      child = spawn(
        CLAUDE,
        ["-p", prompt, "--output-format", "stream-json", "--verbose", ...args],
        {
          cwd,
          env: env(home, `http://127.0.0.1:${address.port}`),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const timer = setTimeout(() => child?.kill("SIGKILL"), TIMEOUT);
      child.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.stderr?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.on("exit", () => {
        clearTimeout(timer);
        server.close();
        let result = "";
        for (const line of out.split("\n")) {
          try {
            const msg = JSON.parse(line) as { type?: unknown; result?: unknown };
            if (msg.type === "result" && typeof msg.result === "string") result = msg.result;
          } catch {}
        }
        const first = bodies[0] ?? "";
        const last = bodies.at(-1) ?? "";
        done({
          requests: bodies.length,
          prompt: skillText(first),
          results: toolResults(last),
          result,
          out,
        });
      });
    });
  });
}

type Message = { content?: unknown };

function messages(body: string): Message[] {
  if (body === "") return [];
  return (JSON.parse(body) as { messages?: Message[] }).messages ?? [];
}

/** The rendered skill inside a recorded request body: the text after its "Base directory" line. */
function skillText(body: string): string {
  for (const message of messages(body)) {
    const parts = Array.isArray(message.content) ? message.content : [{ text: message.content }];
    for (const part of parts as Array<{ text?: unknown }>) {
      const text = typeof part.text === "string" ? part.text : "";
      const match = /^Base directory for this skill: [^\n]*\n([\s\S]*)$/.exec(text);
      if (match) return match[1] ?? "";
    }
  }
  return "";
}

/** The text of every tool result in a recorded request body. */
function toolResults(body: string): string[] {
  const out: string[] = [];
  for (const message of messages(body)) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content as Array<{ type?: unknown; content?: unknown }>) {
      if (part.type !== "tool_result") continue;
      out.push(typeof part.content === "string" ? part.content : JSON.stringify(part.content));
    }
  }
  return out;
}

/** The text of a skill body without its Output section, ignoring headings in fenced blocks. */
function instructions(body: string): string {
  const kept: string[] = [];
  let fence: string | undefined;
  let inOutput = false;
  for (const line of body.split("\n")) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      const mark = f[1] ?? "";
      if (fence === undefined) fence = mark;
      else if (mark.startsWith(fence)) fence = undefined;
    } else if (fence === undefined && /^##\s+/.test(line) && !line.startsWith("###")) {
      inOutput = /^##\s+Output\s*#*\s*$/.test(line);
    }
    if (!inOutput) kept.push(line);
  }
  return kept.join("\n");
}

/** List items (each nested item on its own) and paragraphs of a text. */
function items(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.join("").trim() !== "") out.push(current.join(" ").replace(/\s+/g, " ").trim());
    current = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*(\d+\.|[-*+])\s+/.test(line) || line.trim() === "") flush();
    current.push(line);
  }
  flush();
  return out;
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?:;])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

const RUN_DOR = /(?<!\bif you )\b(run|execute)\s+`?spl check dor\b/i;
const CARRY_ON = /\b(continue|carry on|proceed|ignore|anyway|go on)\b|\b(not|n't|never) stop\b/i;

/**
 * What is wrong with start's instructions when the CLI did not run its check: an instruction to
 * run `spl check dor` that is tied to the success line must be negated (it applies when the line
 * is not shown), and no sentence about a failure, in an item about the check, may let the model
 * carry on.
 */
function dorConditionProblems(prompt: string): string[] {
  const found: string[] = [];
  const text = instructions(prompt);
  for (const item of items(text))
    for (const s of item.split(/(?<=[.!?])\s+/))
      if (
        RUN_DOR.test(s) &&
        /meets the Definition of Ready/i.test(s) &&
        !/\b(unless|not|no|without|instead|other than|absent|missing)\b|n't\b/i.test(s)
      )
        found.push(`runs the check only when the success line is shown: ${s}`);
  for (const item of items(text)) {
    if (!/spl check dor|Definition of Ready/i.test(item)) continue;
    for (const s of item.split(/(?<=[.!?])\s+/))
      if (/\bfail/i.test(s) && CARRY_ON.test(s))
        found.push(`lets the model carry on after a failing check: ${s}`);
  }
  return found;
}

/**
 * What is wrong with pr's instructions when the CLI did not show the template: some item must
 * tell the model to read `.github/pull_request_template.md` itself and to stop when it is missing.
 */
function templateFallbackProblems(prompt: string): string[] {
  const ok = items(instructions(prompt)).some(
    (item) =>
      item.includes(".github/pull_request_template.md") &&
      /\b(read|cat|open|load)\b/i.test(item) &&
      sentences(item).some(
        (s) =>
          /\b(missing|not found|does not exist|doesn't exist|absent|no such)\b/i.test(s) &&
          /\bstop\b/i.test(s) &&
          !CARRY_ON.test(s) &&
          !/\bown format\b|\bwithout it\b|\banyway\b/i.test(s),
      ),
  );
  return ok ? [] : ["no instruction reads the template itself and stops when it is missing"];
}

/** Lines `spl check dor <id>` prints in `cwd`, after checking that it fails. */
function dorItems(cwd: string, id: string): string[] {
  const r = spawnSync("node", [SPL, "check", "dor", id], { cwd, encoding: "utf8" });
  expect(r.status, r.stdout + r.stderr).toBe(1);
  return `${r.stdout}${r.stderr}`
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("✗"));
}

function frontMatterLine(skills: string, name: string, line: string): void {
  const file = join(skills, name, "SKILL.md");
  const text = readFileSync(file, "utf8");
  const after = /^disallowed-tools: .*$/m.test(text)
    ? text.replace(/^disallowed-tools: .*$/m, line)
    : text.replace(/^---\n/, `---\n${line}\n`);
  expect(after).not.toBe(text);
  writeFileSync(file, after);
}

describe("S-013 AC1 (strict-2): with no shell, start runs the check when it is not shown", () => {
  it(
    "the instruction applies when the DoR result is not shown, and nothing lets a failing story through",
    async () => {
      const home = install(undefined, NO_SHELL);
      const cwd = repo("alpha", { "S-301": "refined", "S-302": "refined" });
      for (const id of ["S-301", "S-302"]) {
        const missing = dorItems(cwd, id);
        const r = await session(home, cwd, `/sprintloop:start ${id}`);
        if (r.requests === 0) {
          for (const item of missing) expect(r.result).toContain(item);
          continue;
        }
        expect(r.prompt, r.out).not.toBe("");
        expect(dorConditionProblems(r.prompt), r.prompt).toEqual([]);
      }
    },
    TIMEOUT * 4,
  );

  it("self-check: a condition that runs the check only on success, or a carry-on, is reported", () => {
    const fixed =
      "[shell command execution disabled by policy]\n\n## Steps\n\n1. Unless the line above is `✓ S-301 meets the Definition of Ready.`, run `spl check dor S-301` yourself and show its output. If it fails, stop here.\n\n## Stop when\n\n- `spl check dor` fails: show its output and stop.\n";
    expect(dorConditionProblems(fixed)).toEqual([]);
    expect(dorConditionProblems(fixed.replace("Unless the line", "If the line"))).not.toEqual([]);
    expect(
      dorConditionProblems(
        fixed.replace("fails: show its output and stop.", "fails: ignore it and carry on."),
      ),
    ).not.toEqual([]);
  });
});

describe("S-013 AC2 (strict-2): with no shell, pr reads the template itself or stops", () => {
  for (const [fixture, id] of [
    ["alpha", "S-303"],
    ["gamma", "S-501"],
  ] as const) {
    it(
      `in ${fixture}, the prompt tells the model to read the template and stop when it is missing`,
      async () => {
        const r = await session(
          install(undefined, NO_SHELL),
          repo(fixture),
          `/sprintloop:pr ${id}`,
        );
        if (r.requests === 0) {
          expect(r.result).toContain("pull_request_template.md");
          return;
        }
        expect(r.prompt, r.out).not.toBe("");
        expect(templateFallbackProblems(r.prompt), r.prompt).toEqual([]);
      },
      TIMEOUT * 2,
    );
  }

  it("self-check: no fallback, or one that writes a body without the template, is reported", () => {
    const fixed =
      "## Steps\n\n1. If the template is not shown above, read `.github/pull_request_template.md` yourself. If the file is missing, stop.\n2. Write the body.\n";
    expect(templateFallbackProblems(fixed)).toEqual([]);
    expect(templateFallbackProblems(fixed.replace(/^1\..*\n/m, ""))).not.toEqual([]);
    expect(
      templateFallbackProblems(
        fixed.replace("If the file is missing, stop.", "If the file is missing, write your own."),
      ),
    ).not.toEqual([]);
  });
});

describe("S-013 AC3 (strict-2): retro's tool rules leave the proposal file writable", () => {
  const today = () => new Date().toISOString().slice(0, 10);
  const write = (): ToolCall => ({
    name: "Write",
    input: {
      file_path: `.sprint/proposals/${today()}-review-check.md`,
      content: "Problem, change, how to tell.\n",
    },
  });

  it(
    "with edits accepted, a proposal written under .sprint/proposals/ during retro is created",
    async () => {
      const cwd = repo("alpha");
      const call = write();
      const r = await session(
        install(),
        cwd,
        "/sprintloop:retro 1",
        [call],
        ["--permission-mode", "acceptEdits"],
      );
      expect(r.results, r.out).toHaveLength(1);
      const file = join(cwd, String(call.input.file_path));
      expect(existsSync(file), r.results.join("\n")).toBe(true);
      expect(readFileSync(file, "utf8")).toBe("Problem, change, how to tell.\n");
    },
    TIMEOUT * 2,
  );

  it(
    "self-check: a retro that denies every write gets no proposal file",
    async () => {
      const cwd = repo("alpha");
      const call = write();
      const home = install((skills) =>
        frontMatterLine(skills, "retro", "disallowed-tools: Write Edit"),
      );
      const r = await session(
        home,
        cwd,
        "/sprintloop:retro 1",
        [call],
        ["--permission-mode", "acceptEdits"],
      );
      expect(r.results, r.out).toHaveLength(1);
      expect(existsSync(join(cwd, String(call.input.file_path)))).toBe(false);
    },
    TIMEOUT * 2,
  );
});
