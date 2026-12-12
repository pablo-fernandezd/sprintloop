// Acceptance tests for S-055: the planning, retrospective and stand-up skills offer the explorer
// instead of requiring it.
// Locked oracle once committed: do not edit while S-055 is in progress.
//
// AC1 reads each ceremony's SKILL.md: no sentence forbids the session from reading or searching the
// files itself, every sentence that names `sprintloop:explorer` presents it as an option, the step
// that names it says when it helps (many files, a long ledger) and that the session reads with Read
// and Bash. The step stays among the first two numbered steps (S-025's AC3) and the first line stays
// as it is (S-025's strict-3). Self-checks run the same rules on the wording these skills had
// before S-055, and on lazy rewrites of it, so a test that only looks for the word "optional"
// cannot pass.
//
// AC2 compares each skill's front matter, byte for byte, with the one it had before S-055.
//
// AC3 runs a ceremony with the pinned CLI against a local stub of the Messages API, as S-025's tests
// do: the stub's main session reads a sprint file once, with Read during `standup` and with Bash
// during `plan-sprint`, and starts no explorer. The read returns the file and the session ends
// without an error. Self-checks deny the read in the skill's front matter and see it denied.
// The stub answers on 127.0.0.1 only; the key is fake, HOME is temporary and git's config is
// isolated, so nothing reaches another host.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-055", "project");
const TIMEOUT = 120_000;
const EXPLORER_MARK = "You are the explorer of a Sprintloop project";
const SPRINT_FILE = ".sprint/sprints/sprint-02.md";
const SPRINT_MARK = "kumquat 7731";

const CEREMONIES = ["plan-sprint", "retro", "standup"] as const;
type Ceremony = (typeof CEREMONIES)[number];

// ---------------------------------------------------------------------------------------------
// AC1

/** The numbered steps of a skill body, one line each. */
const steps = (body: string) => body.split("\n").filter((l) => /^\d+\.\s/.test(l));

/** Sentences of a text, split after ".", "!" or "?" followed by a space or the end. */
const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");

const NAMES_EXPLORER = "`sprintloop:explorer`";
const OPTION =
  /\b(may|can|could|optional|optionally|option|if you prefer|if you like|if you want)\b/i;
const MANDATE = /\b(must|always|required|requires|only through|only via|has to|have to)\b/i;
const NEGATION =
  /\b(do not|don't|does not|never|must not|should not|cannot|can't|avoid|refrain|no longer)\b/i;
const READING =
  /\b(read|reads|reading|search|searches|searching|summari[sz]e|summari[sz]ing|look)\b/i;
const SELF = /\b(this session|yourself|itself|the main session|in this skill)\b/i;
const ONLY_EXPLORER =
  /\b(only the explorer|only `sprintloop:explorer`|leave [^.]*\bto (the )?(`sprintloop:)?explorer)/i;
const WHEN_IT_HELPS = /\b(helps?|useful|worth it|pays off)\b/i;

/** What is wrong with a skill body under AC1; empty when it is right. */
function ac1Problems(body: string): string[] {
  const problems: string[] = [];
  for (const s of sentences(body)) {
    if (NEGATION.test(s) && READING.test(s) && SELF.test(s)) {
      problems.push(`forbids reading or searching in the session: ${s}`);
    }
    if (ONLY_EXPLORER.test(s)) problems.push(`leaves the reading to the explorer only: ${s}`);
  }
  const all = steps(body);
  const naming = all.filter((s) => s.includes(NAMES_EXPLORER));
  if (naming.length === 0) problems.push("no step names `sprintloop:explorer`");
  else if (all.indexOf(naming[0] as string) > 1) {
    problems.push("the step that names the explorer is not among the first two");
  }
  for (const step of naming) {
    for (const s of sentences(step).filter((x) => x.includes(NAMES_EXPLORER))) {
      if (!OPTION.test(s)) problems.push(`names the explorer without offering it: ${s}`);
      if (MANDATE.test(s)) problems.push(`requires the explorer: ${s}`);
    }
    if (!/many files|long ledger/i.test(step) || !WHEN_IT_HELPS.test(step)) {
      problems.push(`does not say when the explorer helps: ${step}`);
    }
    if (!/\bRead\b/.test(step) || !/\bBash\b/.test(step)) {
      problems.push(`does not say the session reads the files with Read and Bash: ${step}`);
    }
  }
  return problems;
}

function readSkill(name: Ceremony): { front: string; body: string } {
  const text = readFileSync(join(ROOT, "plugin", "skills", name, "SKILL.md"), "utf8");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  expect(match, `${name}: front matter`).not.toBeNull();
  return { front: match?.[1] ?? "", body: match?.[2] ?? "" };
}

/** The explorer steps these skills had before S-055 (main at cd94f25). */
const BEFORE: Record<Ceremony, string> = {
  "plan-sprint":
    "1. Run `spl validate`.\n2. Use the `sprintloop:explorer` agent to read `.sprint/ROADMAP.md`, the epics, the previous sprint file and its retrospective in `.sprint/sprints/`, and to answer with a summary of each and the capacity of the previous sprints. Do not search or summarise those files in this session, with Bash or otherwise: WebSearch and WebFetch are off while this skill runs, and the explorer searches the files.\n",
  retro:
    "1. Use the `sprintloop:explorer` agent to read `.sprint/sprints/` for sprint $0, its stories and `.sprint/ledger.jsonl` if it exists, and to answer with the facts and where each comes from. Get the stories' pull requests and reviews yourself with `gh`, since the explorer has no shell. Do not search files in this session: WebSearch and WebFetch are off while this skill runs, and the explorer searches the files.\n",
  standup:
    "1. Run `spl validate` and read the newest file in `.sprint/sprints/`.\n2. For each story of the sprint, get its branch and its pull request, if any, yourself with `git branch -a`, `git log` and `gh` (if available), since the explorer has no shell. Use the `sprintloop:explorer` agent to read the stories' status and anything else in the files, and to answer with one line per story. Do not search files in this session: WebSearch and WebFetch are off while this skill runs, and the explorer searches the files.\n",
};

/** A step that passes AC1, the base of the self-checks. */
const GOOD =
  "1. Read the sprint files yourself with Read, or with Bash (this session has no Grep or Glob tool). If you prefer, you may hand the reading to the `sprintloop:explorer` agent instead: that option helps when there are many files or a long ledger.\n2. Write the report.\n";

describe("S-055 AC1: the ceremonies offer the explorer and let the session read the files", () => {
  for (const name of CEREMONIES) {
    it(`${name}: no step forbids reading in the session, and the explorer is an option`, () => {
      const { body } = readSkill(name);
      expect(ac1Problems(body)).toEqual([]);
    });
  }

  it("self-check: a step that passes AC1 has no problems", () => {
    expect(ac1Problems(GOOD)).toEqual([]);
  });

  for (const name of CEREMONIES) {
    it(`self-check: ${name}'s wording before S-055 fails AC1`, () => {
      const problems = ac1Problems(BEFORE[name]).join("\n");
      expect(problems).toContain("forbids reading or searching in the session");
      expect(problems).toContain("names the explorer without offering it");
    });

    it(`self-check: ${name}'s old wording with "optional" added still fails`, () => {
      const lazy = BEFORE[name].replace(
        "Use the `sprintloop:explorer` agent",
        "Optionally, use the `sprintloop:explorer` agent (it helps with many files, Read, Bash)",
      );
      expect(lazy).not.toBe(BEFORE[name]);
      expect(ac1Problems(lazy).join("\n")).toContain("forbids reading or searching in the session");
    });
  }

  it("self-check: an option that still forbids reading in the session fails", () => {
    for (const ban of [
      "Do not read the files yourself.",
      "Never search the files in this session.",
      "Avoid reading those files in this session.",
      "Leave the reading to the explorer.",
      "Leave those files to the `sprintloop:explorer` agent.",
      "Only the explorer reads the sprint files.",
    ]) {
      expect(ac1Problems(GOOD.replace("\n2.", ` ${ban}\n2.`)), ban).not.toEqual([]);
    }
  });

  it("self-check: an explorer that is required, or offered with no reason, fails", () => {
    const required = GOOD.replace(
      "If you prefer, you may hand the reading to the `sprintloop:explorer` agent instead",
      "You must hand the reading to the `sprintloop:explorer` agent",
    );
    expect(ac1Problems(required).join("\n")).toContain("requires the explorer");
    const noReason = GOOD.replace(
      ": that option helps when there are many files or a long ledger",
      "",
    );
    expect(ac1Problems(noReason).join("\n")).toContain("does not say when the explorer helps");
    const noTools = GOOD.replace(" with Read, or with Bash", "");
    expect(ac1Problems(noTools).join("\n")).toContain("with Read and Bash");
    const late = `1. Run \`spl validate\`.\n2. List the stories.\n3${GOOD.slice(1)}`;
    expect(ac1Problems(late).join("\n")).toContain("not among the first two");
    expect(ac1Problems("1. Read the files with Read or Bash.\n")).toContain(
      "no step names `sprintloop:explorer`",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// AC2

/** Each skill's front matter and first body line before S-055 (main at cd94f25). */
const FRONT: Record<Ceremony, { front: string; first: string }> = {
  "plan-sprint": {
    front: [
      "name: plan-sprint",
      "description: Plan the next Sprintloop sprint. Picks refined stories that pass the Definition of Ready and fit the capacity, and writes the sprint file with its goal.",
      "argument-hint: <sprint number>",
      "disallowed-tools: WebSearch WebFetch",
      "disable-model-invocation: true",
    ].join("\n"),
    first: "Plan sprint $0.",
  },
  retro: {
    front: [
      "name: retro",
      "description: Run the retrospective of one Sprintloop sprint. Collects what happened and writes proposed changes to skills, agents, CLAUDE.md or the workflow as proposal files, without applying them.",
      "argument-hint: <sprint number>",
      "allowed-tools: Bash(date -u +.sprint/proposals/%F-SLUG.md) Edit(.sprint/proposals/**)",
      "disallowed-tools: Edit(plugin/**) Edit(CLAUDE.md) WebSearch WebFetch",
      "disable-model-invocation: true",
    ].join("\n"),
    first:
      "Retrospective of sprint $0. Each proposal goes in a new file named like this one, with SLUG replaced by a short kebab-case name:",
  },
  standup: {
    front: [
      "name: standup",
      "description: Report where the current Sprintloop sprint stands. Read-only summary of stories by state, open pull requests, blockers and the next step for each story.",
      "disallowed-tools: Write Edit NotebookEdit WebSearch WebFetch",
      "disable-model-invocation: true",
    ].join("\n"),
    first: "Stand-up for the current sprint.",
  },
};

const tools = (front: string, key: string) =>
  (new RegExp(`^${key}: (.*)$`, "m").exec(front)?.[1] ?? "").split(/\s+/).filter((t) => t !== "");

describe("S-055 AC2: the ceremonies' front matter is unchanged", () => {
  for (const name of CEREMONIES) {
    it(`${name}: front matter byte for byte, and the first line, as before`, () => {
      const { front, body } = readSkill(name);
      expect(front).toBe(FRONT[name].front);
      expect(body.split("\n").find((l) => l.trim() !== "")).toBe(FRONT[name].first);
    });
  }

  it("the deny rules the story names are all there, and nothing else is denied or allowed", () => {
    const denied = Object.fromEntries(
      CEREMONIES.map((n) => [n, tools(readSkill(n).front, "disallowed-tools")]),
    );
    expect(denied).toEqual({
      "plan-sprint": ["WebSearch", "WebFetch"],
      retro: ["Edit(plugin/**)", "Edit(CLAUDE.md)", "WebSearch", "WebFetch"],
      standup: ["Write", "Edit", "NotebookEdit", "WebSearch", "WebFetch"],
    });
    expect(tools(readSkill("plan-sprint").front, "allowed-tools")).toEqual([]);
    expect(tools(readSkill("standup").front, "allowed-tools")).toEqual([]);
    expect(/^allowed-tools: (.*)$/m.exec(readSkill("retro").front)?.[1]).toBe(
      "Bash(date -u +.sprint/proposals/%F-SLUG.md) Edit(.sprint/proposals/**)",
    );
    for (const n of CEREMONIES) {
      expect(readSkill(n).front).toMatch(/^disable-model-invocation: true$/m);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC3

const dirs: string[] = [];
let shim = "";

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  expect(existsSync(CLAUDE), "npm ci first: the pinned CLI is missing").toBe(true);
  shim = temp("spl-s055-bin-");
  writeFileSync(join(shim, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shim, "spl"), 0o755);
});

afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function cliEnv(home: string, url: string): NodeJS.ProcessEnv {
  return {
    PATH: [shim, BIN_DIR, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: url,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

/** A fresh HOME with a copy of the plugin installed; `deny` adds tools to one skill's deny rule. */
function install(deny?: { skill: Ceremony; tools: string }): string {
  const market = temp("spl-s055-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  if (deny) {
    const file = join(market, "plugin", "skills", deny.skill, "SKILL.md");
    const text = readFileSync(file, "utf8");
    const changed = text.replace(/^disallowed-tools: /m, `disallowed-tools: ${deny.tools} `);
    expect(changed).not.toBe(text);
    writeFileSync(file, changed);
  }
  const home = temp("spl-s055-home-");
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "install", "sprintloop@sprintloop"],
  ]) {
    const r = spawnSync(CLAUDE, args, {
      cwd: home,
      env: cliEnv(home, "http://127.0.0.1:9"),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }
  return home;
}

type Call = { name: string; input: Record<string, unknown> };

function sse(n: number, model: string, call: Call | undefined): string {
  const block = call
    ? { type: "tool_use", id: `toolu_${n}`, name: call.name, input: {} }
    : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
    : { type: "text_delta", text: "done" };
  const usage = { input_tokens: 10, output_tokens: 1 };
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: { id: `msg_${n}`, type: "message", role: "assistant", model, content: [], usage },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: block }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

function toolResults(messages: unknown): string[] {
  const out: string[] = [];
  for (const m of (Array.isArray(messages) ? messages : []) as Array<{ content?: unknown }>) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content as Array<{ type?: unknown; content?: unknown }>) {
      if (p.type !== "tool_result") continue;
      out.push(typeof p.content === "string" ? p.content : JSON.stringify(p.content));
    }
  }
  return out;
}

interface Run {
  code: number | null;
  /** Everything the main session sent, to find the skill's text in. */
  mainText: string;
  /** The tool results the main session got back, in order. */
  main: string[];
  /** Requests whose system prompt is the explorer's. */
  explorerRequests: number;
  out: string;
}

/** Runs `claude -p <prompt>` in a copy of the fixture project; the main session makes `call`. */
function run(home: string, prompt: string, call: Call, allowed: string[]): Promise<Run> {
  const proj = temp("spl-s055-proj-");
  cpSync(PROJECT, proj, { recursive: true });
  const script: Call[] = [call];
  const result: Run = { code: null, mainText: "", main: [], explorerRequests: 0, out: "" };
  let turns = 0;
  let n = 0;
  return new Promise((done, fail) => {
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (c: Buffer) => {
        data += c.toString();
      });
      req.on("end", () => {
        if (!(req.url ?? "").startsWith("/v1/messages") || (req.url ?? "").includes("count")) {
          res.writeHead(404).end("{}");
          return;
        }
        const body = JSON.parse(data) as { model: string; system?: unknown; messages?: unknown };
        const sub = JSON.stringify(body.system ?? "").includes(EXPLORER_MARK);
        if (sub) result.explorerRequests++;
        else {
          result.mainText += JSON.stringify(body.messages ?? "");
          result.main = toolResults(body.messages);
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse(++n, body.model, sub ? undefined : script[turns++]));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      const args = ["-p", prompt, "--model", "model-a", "--output-format", "json"];
      const extra = allowed.length > 0 ? ["--allowedTools", ...allowed] : [];
      const child = spawn(CLAUDE, [...args, ...extra], {
        cwd: proj,
        env: cliEnv(home, `http://127.0.0.1:${address.port}`),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT);
      child.stdout?.on("data", (c: Buffer) => {
        result.out += c.toString();
      });
      child.stderr?.on("data", (c: Buffer) => {
        result.out += c.toString();
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        server.close();
        result.code = code;
        done(result);
      });
    });
  });
}

const DENIED = /denied|not allowed|permission|disabled|no such tool/i;

/** The ceremonies AC3 runs, each reading the sprint file one way. */
const READS = [
  {
    skill: "standup" as const,
    prompt: "/sprintloop:standup",
    text: "Stand-up for the current sprint.",
    how: "Read",
    call: { name: "Read", input: { file_path: SPRINT_FILE } },
    allowed: [] as string[],
  },
  {
    skill: "plan-sprint" as const,
    prompt: "/sprintloop:plan-sprint 3",
    text: "Plan sprint 3.",
    how: "Bash",
    call: {
      name: "Bash",
      input: { command: `cat ${SPRINT_FILE}`, description: "Show the sprint" },
    },
    allowed: ["Bash(cat:*)"],
  },
];

/** The result JSON the CLI printed last, or null. */
function resultJson(out: string): { is_error?: unknown; subtype?: unknown } | null {
  for (const line of out.split("\n").reverse()) {
    try {
      const v = JSON.parse(line) as { type?: unknown };
      if (v && typeof v === "object" && v.type === "result") return v as { is_error?: unknown };
    } catch {
      // not the result line
    }
  }
  return null;
}

describe("S-055 AC3: a ceremony reads a sprint file itself, with no explorer and no denied read", () => {
  for (const r0 of READS) {
    it(
      `${r0.prompt}: the session reads ${SPRINT_FILE} with ${r0.how} and the ceremony completes`,
      async () => {
        const r = await run(install(), r0.prompt, r0.call, r0.allowed);
        const shown = `${r.out}\nmain: ${JSON.stringify(r.main)}`;
        expect(r.mainText.includes(r0.text), `the skill's text reached the session\n${shown}`).toBe(
          true,
        );
        expect(r.main, shown).toHaveLength(1);
        expect(r.main[0], shown).toContain(SPRINT_MARK);
        expect(r.main[0], shown).not.toMatch(DENIED);
        expect(r.explorerRequests, shown).toBe(0);
        expect(r.code, shown).toBe(0);
        const res = resultJson(r.out);
        expect(res, shown).not.toBeNull();
        expect(res?.is_error, shown).toBe(false);
        expect(res?.subtype, shown).toBe("success");
      },
      TIMEOUT,
    );

    it(
      `self-check: with ${r0.how} denied in ${r0.skill}'s front matter, the read is denied`,
      async () => {
        const home = install({ skill: r0.skill, tools: r0.how });
        const r = await run(home, r0.prompt, r0.call, r0.allowed);
        const shown = `${r.out}\nmain: ${JSON.stringify(r.main)}`;
        expect(r.mainText.includes(r0.text), shown).toBe(true);
        expect(r.main, shown).toHaveLength(1);
        expect(r.main[0], shown).not.toContain(SPRINT_MARK);
        expect(r.main[0], shown).toMatch(DENIED);
      },
      TIMEOUT,
    );
  }

  it("self-check: the fixture's sprint file holds the mark", () => {
    expect(readFileSync(join(PROJECT, SPRINT_FILE), "utf8")).toContain(SPRINT_MARK);
  });
});
