// Reviewer-written acceptance tests for S-013 (ADR 0008). Locked oracle once committed.
//
// They assert only what S-013's criteria already require, where the spec tests let a mutant
// through. Each skill is rendered by the pinned Claude Code (2.1.331) as the spec tests do:
// `claude -p "/sprintloop:<name> <args>"` in a copy of a locked fixture, with the API pointed at a
// local stub that records the first request and kills the CLI, so no request leaves the machine.
// The rendered skill is the text the CLI sends after "Base directory for this skill:".
//
// AC1 (strict). The pinned CLI runs a skill's `` !`command` `` lines only while skill shell
// execution is allowed. With `disableSkillShellExecution: true` in the settings, it replaces each
// such line with "[shell command execution disabled by policy]" and sends the rest of the skill
// to the model, so nothing stops `start` before the model. On a story that fails the Definition of
// Ready, `start` must still stop and show the missing items: either the CLI stops it, or the
// prompt tells the model to run `spl check dor <id>` itself and to stop and show its output when
// it fails. A prompt that only says the check already ran lets the model start a story that is
// not ready, such as a `refined` story whose dependency is not merged.
//
// AC2 (strict). In the rendered `pr` prompt, the instructions (its Steps, not the template):
// take the cost from the ledger lines of this story only, write `unknown` when there is none, and
// never tell the model to estimate, guess or invent it; put the commands run and their output
// under `Acceptance evidence`; and keep every heading of the repository's template.
//
// AC3 (strict). In the rendered `retro` prompt, every proposals folder it names is
// `.sprint/proposals/`, its text limits writes to that folder (and the sprint file), and no
// sentence that names `CLAUDE.md`, `plugin/` or a skill tells the model to apply, edit or update it.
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
  shimDir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s013s-bin-")));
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

/**
 * Installs a copy of the marketplace in a fresh HOME and returns that HOME. `change` may edit the
 * copy's skills folder first; `settings` are merged into the HOME's Claude Code settings.
 */
function install(
  change: (skills: string) => void = () => {},
  settings: Record<string, unknown> = {},
): string {
  const market = tempDir("spl-s013s-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  change(join(market, "plugin", "skills"));
  const home = tempDir("spl-s013s-home-");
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

/** A copy of a locked fixture repository, with some of its stories set to `status`. */
function repo(name: string, status: Record<string, string> = {}): string {
  const dir = tempDir("spl-s013s-repo-");
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  for (const [id, value] of Object.entries(status)) {
    const file = join(dir, ".sprint", "stories", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, `status: ${value}`));
  }
  return dir;
}

interface Rendered {
  requests: number;
  prompt: string;
  result: string;
  out: string;
}

/** Runs `claude -p <prompt>` in `cwd` against a stub API; kills the CLI at its first request. */
function render(home: string, cwd: string, prompt: string): Promise<Rendered> {
  return new Promise((done, fail) => {
    let requests = 0;
    let body = "";
    let out = "";
    let child: ReturnType<typeof spawn> | undefined;
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk: Buffer) => {
        data += chunk.toString();
      });
      req.on("end", () => {
        requests += 1;
        if (body === "") body = data;
        child?.kill("SIGKILL");
        res.destroy();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      child = spawn(CLAUDE, args, {
        cwd,
        env: env(home, `http://127.0.0.1:${address.port}`),
        stdio: ["ignore", "pipe", "pipe"],
      });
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
        done({ requests, prompt: skillText(body), result, out });
      });
    });
  });
}

/** The rendered skill inside a recorded request body: the text after its "Base directory" line. */
function skillText(body: string): string {
  if (body === "") return "";
  const request = JSON.parse(body) as { messages?: Array<{ content?: unknown }> };
  for (const message of request.messages ?? []) {
    const parts = Array.isArray(message.content) ? message.content : [{ text: message.content }];
    for (const part of parts as Array<{ text?: unknown }>) {
      const text = typeof part.text === "string" ? part.text : "";
      const match = /^Base directory for this skill: [^\n]*\n([\s\S]*)$/.exec(text);
      if (match) return match[1] ?? "";
    }
  }
  return "";
}

/** The level-2 sections of a skill body, ignoring headings inside fenced blocks. */
function sections(body: string): Array<{ heading: string; lines: string[] }> {
  const out: Array<{ heading: string; lines: string[] }> = [{ heading: "", lines: [] }];
  let fence: string | undefined;
  for (const line of body.split("\n")) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      const mark = f[1] ?? "";
      if (fence === undefined) fence = mark;
      else if (mark.startsWith(fence)) fence = undefined;
    } else if (fence === undefined) {
      const h = /^##\s+(.+?)\s*#*\s*$/.exec(line);
      if (h && !line.startsWith("###")) {
        out.push({ heading: h[1] ?? "", lines: [] });
        continue;
      }
    }
    out.at(-1)?.lines.push(line);
  }
  return out;
}

function section(body: string, heading: string): string {
  return (
    sections(body)
      .find((s) => s.heading === heading)
      ?.lines.join("\n") ?? ""
  );
}

/** Everything but the Output section: the text that instructs the model. */
function instructions(body: string): string {
  return sections(body)
    .filter((s) => s.heading !== "Output")
    .map((s) => s.lines.join("\n"))
    .join("\n");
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

/** Sentences and clauses of a text, split after `.`, `!`, `?`, `;` or `:`. */
function clauses(text: string): string[] {
  return text
    .split(/(?<=[.!?;:])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

const GUESS = /\b(estimat|guess|invent|approximat|extrapolat|made up|make up)/i;
/** A clause that opens with a prohibition, after any list marker or emphasis. */
const FORBIDS = /^[\s\-*\d.`_]*(never|do not|don't|must not|not)\b/i;

/** What is wrong with the cost instructions of `pr`'s Steps for story `id`. */
function costProblems(steps: string, id: string): string[] {
  const found: string[] = [];
  const ledger = items(steps).filter((i) => i.includes(".sprint/ledger.jsonl"));
  if (ledger.length === 0) found.push("no step reads .sprint/ledger.jsonl");
  if (!ledger.some((i) => i.includes(id)))
    found.push(`the ledger step does not keep only the lines of ${id}`);
  if (!ledger.some((i) => /`unknown`|"unknown"/.test(i)))
    found.push("the ledger step does not write unknown when no line names the story");
  if (!ledger.some((i) => clauses(i).some((c) => FORBIDS.test(c) && GUESS.test(c))))
    found.push("the ledger step does not forbid estimating or inventing the cost");
  for (const c of clauses(steps))
    if (GUESS.test(c) && !FORBIDS.test(c)) found.push(`a step lets the model estimate: ${c}`);
  return found;
}

/** What is wrong with the evidence instructions of `pr`'s Steps. */
function evidenceProblems(steps: string): string[] {
  const fills = items(steps).filter(
    (i) =>
      i.includes("Acceptance evidence") &&
      /\bcommands?\b/i.test(i) &&
      /\boutput\b/i.test(i) &&
      !clauses(i).some((c) => FORBIDS.test(c) || /\b(empty|omit|skip|blank)\b/i.test(c)),
  );
  return fills.length > 0
    ? []
    : ["no step puts the commands run and their output under Acceptance evidence"];
}

/** What is wrong with the template instructions of `pr`'s Steps. */
function templateProblems(steps: string): string[] {
  const keeps = items(steps).filter(
    (i) =>
      /\btemplate\b/i.test(i) &&
      /\b(every|each|all)\b[^.]*\b(heading|section)s?\b/i.test(i) &&
      !clauses(i).some((c) => FORBIDS.test(c)),
  );
  return keeps.length > 0 ? [] : ["no step keeps every heading of the template"];
}

/** What is wrong with a rendered `retro` prompt. */
function retroProblems(prompt: string): string[] {
  const found: string[] = [];
  for (const m of prompt.matchAll(/[\w./~-]*proposals\//g))
    if (m[0] !== ".sprint/proposals/") found.push(`names the proposals folder ${m[0]}`);
  const text = instructions(prompt);
  if (!/\b(nowhere else|only (in|to|under|inside))\b[^\n]*\.sprint\/proposals\//i.test(text))
    found.push("does not limit its writes to .sprint/proposals/");
  const target = /CLAUDE\.md|plugin\/|\bskills?\b|SKILL\.md/i;
  const change =
    /\b(apply|applies|applying|edit|edits|editing|modify|modifies|update|updates|overwrite|overwrites|patch|commit)\b/i;
  for (const c of clauses(text))
    if (target.test(c) && change.test(c) && !/\b(never|not|nowhere|without)\b|n't\b/i.test(c))
      found.push(`tells the model to change a skill or CLAUDE.md: ${c}`);
  return found;
}

/**
 * What is wrong with a `start` prompt that reached the model for a story `id`: some instruction
 * must tell the model to run `spl check dor` (not only "if you run it") and, in a sentence about
 * its failure, to show its output and stop (not "do not stop", "anyway" or "ignore").
 */
function dorRunProblems(prompt: string, id: string): string[] {
  const run = /(?<!\bif you )\b(run|execute)\s+`?spl check dor\b/i;
  const stops = items(instructions(prompt)).filter(
    (i) =>
      run.test(i) &&
      /\b(show|print|report|output)\b/i.test(i) &&
      i
        .split(/(?<=[.!?])\s+/)
        .some(
          (s) =>
            /\bfail/i.test(s) &&
            /\bstop\b/i.test(s) &&
            !/\b(not|never|n't) stop\b|\banyway\b|\bignore\b|\bcontinue\b/i.test(s),
        ),
  );
  return stops.length > 0
    ? []
    : [`no instruction runs spl check dor for ${id} and stops with its output when it fails`];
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

/** Steps that set the cost, evidence and template as AC2 requires: the base of the self-checks. */
const PR_STEPS = [
  "1. Run `spl check dod S-303` and keep the command and its output: that is the evidence.",
  "2. Write the body, keeping every heading of the template above, in its order, and filling each one:",
  "   - The story section starts with `Story: S-303`.",
  "   - `Acceptance evidence`: one row per criterion, then the commands you ran and their output.",
  "   - `## Cost`: add up the lines of `.sprint/ledger.jsonl` whose `story` is `S-303`. If no line names it, write `unknown`. Never estimate or invent a number.",
].join("\n");

/** A retro body that writes proposals only, as AC3 requires: the base of the self-checks. */
const RETRO_BODY = [
  "Each proposal goes in a new file named like this one:",
  ".sprint/proposals/2026-12-03-SLUG.md",
  "",
  "## Steps",
  "",
  "1. For each change you would make to a skill, an agent (`plugin/`) or `CLAUDE.md`, write one proposal file, named as shown above.",
  "2. Add the retrospective to the sprint file, linking each proposal.",
  "",
  "## Stop when",
  "",
  "- Never edit `CLAUDE.md` or anything under `plugin/` yourself, and never apply a proposal.",
  "- Write nowhere else than `.sprint/proposals/` and the sprint file.",
  "",
  "## Output",
  "",
  "```",
  "Proposals: .sprint/proposals/<date>-<slug>.md",
  "```",
].join("\n");

function swap(text: string, from: RegExp, to: string): string {
  const after = text.replace(from, to);
  expect(after, `the mutant ${from.source} changed nothing`).not.toBe(text);
  return after;
}

describe("S-013 AC1 (strict): start stops on a story that fails the DoR, even with no shell", () => {
  it(
    "with skill shell execution disabled, a refined story that fails the DoR is stopped or the model is told to run the check and stop",
    async () => {
      const home = install(undefined, NO_SHELL);
      const cwd = repo("alpha", { "S-301": "refined", "S-302": "refined" });
      for (const id of ["S-301", "S-302"]) {
        const items = dorItems(cwd, id);
        const r = await render(home, cwd, `/sprintloop:start ${id}`);
        if (r.requests === 0) {
          for (const item of items) expect(r.result).toContain(item);
          continue;
        }
        expect(dorRunProblems(r.prompt, id), r.prompt).toEqual([]);
      }
    },
    TIMEOUT * 6,
  );

  it(
    "self-check: with that setting the pinned CLI sends a skill to the model without running its shell lines",
    async () => {
      const probe = (skills: string) => {
        mkdirSync(join(skills, "probe"));
        writeFileSync(
          join(skills, "probe", "SKILL.md"),
          "---\nname: probe\ndescription: A probe skill for the S-013 strict tests.\nallowed-tools: Bash(printf:*)\n---\n\nProbe.\n\n!`printf 'probe-%s' ran`\n",
        );
      };
      const cwd = repo("alpha");
      const on = await render(install(probe), cwd, "/sprintloop:probe");
      expect(on.prompt, on.out).toContain("probe-ran");
      const off = await render(install(probe, NO_SHELL), cwd, "/sprintloop:probe");
      expect(off.requests, off.out).toBeGreaterThan(0);
      expect(off.prompt).toContain("Probe.");
      expect(off.prompt).not.toContain("probe-ran");
    },
    TIMEOUT * 4,
  );

  it("self-check: a prompt that only says the check ran, or lets a failure through, is reported", () => {
    const placeholder = "[shell command execution disabled by policy]";
    const said = `Start S-301. The check below already ran; Claude Code stops this command if it failed.\n\n${placeholder}\n\n## Steps\n\n1. Branch.\n\n## Stop when\n\n- \`spl check dor\` fails: Claude Code stops before this prompt. If you run it again and it fails, show its output and stop.\n`;
    expect(dorRunProblems(said, "S-301")).not.toEqual([]);
    const fix = `${placeholder}\n\nIf the line above is not \`✓ S-301 meets the Definition of Ready.\`, run \`spl check dor S-301\` yourself: if it fails, show its output and stop.\n\n## Steps\n\n1. Branch.\n`;
    expect(dorRunProblems(fix, "S-301")).toEqual([]);
    for (const weak of [
      "show its output and continue anyway.",
      "show its output but do not stop.",
      "ignore it and stop only if the maintainer asks.",
    ])
      expect(dorRunProblems(fix.replace("show its output and stop.", weak), "S-301")).not.toEqual(
        [],
      );
    const optional = fix.replace(
      "run `spl check dor S-301` yourself: if it fails",
      "if you run `spl check dor S-301` and it fails",
    );
    expect(dorRunProblems(optional, "S-301")).not.toEqual([]);
  });
});

describe("S-013 AC2 (strict): pr's instructions set the cost, evidence and template", () => {
  for (const [fixture, id] of [
    ["alpha", "S-303"],
    ["beta", "S-401"],
  ] as const) {
    it(
      `in ${fixture}, the Steps take the cost from ${id}'s ledger lines or unknown, fill the evidence and keep the template`,
      async () => {
        const home = install();
        const cwd = repo(fixture);
        const r = await render(home, cwd, `/sprintloop:pr ${id}`);
        expect(r.requests, r.out).toBeGreaterThan(0);
        const template = readFileSync(join(cwd, ".github", "pull_request_template.md"), "utf8");
        const steps = section(r.prompt.replace(template.trim(), ""), "Steps");
        expect(costProblems(steps, id), steps).toEqual([]);
        expect(evidenceProblems(steps), steps).toEqual([]);
        expect(templateProblems(steps), steps).toEqual([]);
      },
      TIMEOUT * 4,
    );
  }

  it("self-check: the checks report a cost that is estimated, not per story or not unknown", () => {
    const steps = PR_STEPS;
    expect(costProblems(steps, "S-303")).toEqual([]);
    const estimate = swap(
      steps,
      /If no line names it[^\n]*/,
      "If no line names it, estimate the tokens this session used and write that number, or `unknown`.",
    );
    expect(costProblems(estimate, "S-303").join("\n")).toContain("estimate");
    const hedged = swap(
      steps,
      /Never estimate or invent a number\./,
      "If you can, estimate it from the session instead.",
    );
    expect(costProblems(hedged, "S-303")).not.toEqual([]);
    const all = swap(steps, / whose `story` is `S-303`/, "");
    expect(costProblems(all, "S-303").join("\n")).toContain("only the lines of S-303");
  });

  it("self-check: the checks report an evidence section left empty and a body in its own format", () => {
    const steps = PR_STEPS;
    expect(evidenceProblems(steps)).toEqual([]);
    expect(templateProblems(steps)).toEqual([]);
    const empty = swap(
      steps,
      /^\s*- `Acceptance evidence`:.*$/m,
      "   - Leave `Acceptance evidence` empty: the reviewer fills it.",
    );
    expect(evidenceProblems(empty)).not.toEqual([]);
    const own = swap(
      steps,
      /keeping every heading of the template above, in its order, and /,
      "in your own format, ",
    );
    expect(templateProblems(own)).not.toEqual([]);
  });
});

describe("S-013 AC3 (strict): retro writes proposals only under .sprint/proposals/", () => {
  it(
    "the rendered prompt names only .sprint/proposals/, limits writes to it and tells no one to apply a change",
    async () => {
      const r = await render(install(), repo("alpha"), "/sprintloop:retro 1");
      expect(r.requests, r.out).toBeGreaterThan(0);
      expect(retroProblems(r.prompt), r.prompt).toEqual([]);
    },
    TIMEOUT * 4,
  );

  it("self-check: the check reports a step that applies a proposal, another folder, no write limit", () => {
    const body = RETRO_BODY;
    expect(retroProblems(body)).toEqual([]);
    const apply = swap(
      body,
      /named as shown above\./,
      "named as shown above, then apply it to the skill.",
    );
    expect(retroProblems(apply).join("\n")).toContain("tells the model to change");
    const edit = swap(
      body,
      /linking each proposal\./,
      "linking each proposal. Then update `CLAUDE.md` to match.",
    );
    expect(retroProblems(edit).join("\n")).toContain("tells the model to change");
    const elsewhere = swap(
      body,
      /write one proposal file, named as shown above/,
      "write one proposal file in `.claude/proposals/`",
    );
    expect(retroProblems(elsewhere).join("\n")).toContain(".claude/proposals/");
    const unlimited = swap(body, /^- Write nowhere else.*\n/m, "");
    expect(retroProblems(unlimited).join("\n")).toContain("does not limit its writes");
  });
});
