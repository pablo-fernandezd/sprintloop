// Acceptance tests for S-013. Locked oracle: do not edit while S-013 is in progress.
//
// The plugin ships exactly seven ceremony skills, `plugin/skills/<name>/SKILL.md` for refine,
// plan-sprint, start, verify, pr, standup and retro, invoked as `/sprintloop:<name>`.
//
// A skill is a prompt, so most of what it does needs a model turn. These tests use what the
// pinned Claude Code (2.1.331) does locally, before any API call: it substitutes the arguments
// (`$0`, `$ARGUMENTS`) and runs every `` !`command` `` line of the skill, and it aborts the
// invocation, showing the command's output, when one of those commands exits non-zero. Each
// skill is rendered by the real CLI: `claude -p "/sprintloop:<name> <args>"` in a copy of a
// fixture repository, with the API pointed at a local stub that records the first request and
// then kills the CLI, so no request leaves the machine. The rendered skill is the text the CLI
// sends after "Base directory for this skill:". A skill that the CLI aborts sends no request.
// `spl` is put on PATH as a shim for this repository's `dist/cli.js`.
//
// Front matter is read the way the pinned CLI delimits it: from the opening `---` to the first
// `---` after it, even in the middle of a line (see the S-012 strict tests). It must also parse
// to the same fields as the whole block, so no field is lost to a stray `---`.
//
// AC1. `/sprintloop:start S-xxx` on a story that fails the Definition of Ready is aborted by the
// CLI with no request to the model, and the CLI's result shows every missing item `spl check dor`
// reports for that story. A story that passes reaches the model, with the DoR result in the
// prompt. An unknown story, no argument, or an argument with shell syntax is aborted too.
//
// AC2. `/sprintloop:pr S-xxx` puts the repository's own `.github/pull_request_template.md` in its
// prompt verbatim (two different templates, so a template copied into the skill fails), and the
// skill's own text sets `Story: S-xxx`, the evidence (`spl check dod S-xxx` and its output, the
// `Acceptance evidence` section) and the cost (`.sprint/ledger.jsonl`, or "unknown" when no line
// names the story). With no template, the CLI aborts it and nothing reaches the model.
//
// AC3. `/sprintloop:retro` writes proposals only under `.sprint/proposals/`, in a file named with
// today's date (rendered by the CLI), and its text forbids applying them to `CLAUDE.md` or
// `plugin/`. No skill pre-approves an unscoped Edit or Write, and retro may pre-approve writes
// only under `.sprint/proposals/`.
//
// Every skill body has the level-2 sections `## Steps`, `## Stop when` and `## Output`, once
// each and in that order, with a fenced block in Output, and names the `spl` command it runs.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const SKILLS = join(ROOT, "plugin", "skills");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const SPL = join(ROOT, "dist", "cli.js");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-013");
const TIMEOUT = 120_000;

const NAMES = ["plan-sprint", "pr", "refine", "retro", "standup", "start", "verify"];
const SECTIONS = ["Steps", "Stop when", "Output"];
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** What each skill's raw text must contain: the `spl` command it runs, or its proposals path. */
const COMMANDS: Record<string, RegExp[]> = {
  refine: [/spl check dor "?\$0"?/, /spl move "?\$0"? refined/],
  "plan-sprint": [/spl validate/],
  start: [/^!`spl check dor "?\$0"?`$/m],
  verify: [/spl move "?\$0"? verified/],
  pr: [/^!`cat \.github\/pull_request_template\.md`$/m, /spl check dod "?\$0"?/],
  standup: [/spl validate/],
  retro: [/\.sprint\/proposals\//],
};

const dirs: string[] = [];
let shimDir = "";

beforeAll(() => {
  expect(existsSync(SPL), "build first: dist/cli.js is missing").toBe(true);
  shimDir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s013-bin-")));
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

function cli(args: string[], home: string, cwd = home) {
  const r = spawnSync(CLAUDE, args, { cwd, env: env(home), encoding: "utf8", timeout: TIMEOUT });
  return { status: r.status, stdout: r.stdout ?? "", out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** A copy of the marketplace and plugin; `change` may edit its skills folder first. */
function market(change: (skills: string) => void = () => {}): string {
  const dir = tempDir("spl-s013-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(dir, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(dir, "plugin"), { recursive: true });
  change(join(dir, "plugin", "skills"));
  return dir;
}

/** Installs a marketplace copy in a fresh HOME and returns that HOME. */
function install(change?: (skills: string) => void): string {
  const home = tempDir("spl-s013-home-");
  const added = cli(["plugin", "marketplace", "add", market(change)], home);
  expect(added.status, added.out).toBe(0);
  const installed = cli(["plugin", "install", "sprintloop@sprintloop"], home);
  expect(installed.status, installed.out).toBe(0);
  return home;
}

/** A copy of a fixture repository. */
function repo(name: string): string {
  const dir = tempDir(`spl-s013-repo-`);
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  return dir;
}

interface Rendered {
  /** Requests that reached the stub API. */
  requests: number;
  /** The skill text the CLI sent to the model, or "" if no request was made. */
  prompt: string;
  /** The `result` text of the CLI's final message, or "" if it was killed first. */
  result: string;
  /** Everything the CLI printed. */
  out: string;
}

/** Runs `claude -p <prompt>` in `cwd` against a stub API; kills the CLI at its first request. */
function render(home: string, cwd: string, prompt: string): Promise<Rendered> {
  return new Promise((done, fail) => {
    let requests = 0;
    let body = "";
    let out = "";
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
    let child: ReturnType<typeof spawn> | undefined;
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

/** The front matter as the pinned CLI delimits it, and as the whole `---` block parses. */
function frontMatter(text: string): { cli: unknown; block: unknown; body: string } {
  const t = text.replaceAll("\r\n", "\n");
  const cli = /^---\s*\n([\s\S]*?)---/.exec(t);
  const block = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(t);
  const safe = (s: string | undefined) => {
    try {
      return parse(s ?? "") as unknown;
    } catch {
      return undefined;
    }
  };
  return { cli: safe(cli?.[1]), block: safe(block?.[1]), body: block?.[2] ?? "" };
}

/** The body's level-2 sections, ignoring headings inside fenced blocks. */
function sections(body: string): Array<{ heading: string; lines: string[] }> {
  const out: Array<{ heading: string; lines: string[] }> = [];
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

/** `allowed-tools` as a list of entries such as `Bash(spl check dor:*)` or `Read`. */
function allowedTools(front: Record<string, unknown>): string[] {
  const value = front["allowed-tools"];
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim());
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of String(value)) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if ((ch === "," || ch === " ") && depth === 0) {
      if (current.trim() !== "") out.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim() !== "") out.push(current.trim());
  return out;
}

/** Every problem with the skills folder `dir`; empty when it is right. */
function problems(dir: string): string[] {
  const found: string[] = [];
  const names = existsSync(dir) ? readdirSync(dir).sort() : [];
  if (JSON.stringify(names) !== JSON.stringify(NAMES))
    found.push(`skills are ${names.join(", ")}, expected ${NAMES.join(", ")}`);
  for (const name of names) {
    const file = join(dir, name, "SKILL.md");
    if (!statSync(join(dir, name)).isDirectory() || !existsSync(file)) {
      found.push(`${name}: no SKILL.md`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const { cli, block, body } = frontMatter(text);
    if (cli === null || typeof cli !== "object" || Array.isArray(cli)) {
      found.push(`${name}: front matter is not a mapping`);
      continue;
    }
    if (JSON.stringify(cli) !== JSON.stringify(block))
      found.push(`${name}: the CLI reads a different front matter than the block holds`);
    const front = cli as Record<string, unknown>;
    if (front.name !== name) found.push(`${name}: front matter name is ${String(front.name)}`);
    if (typeof front.description !== "string" || front.description.trim().length < 20)
      found.push(`${name}: no description`);
    for (const entry of allowedTools(front)) {
      const tool = entry.replace(/\(.*$/, "");
      const spec = /\((.*)\)$/.exec(entry)?.[1]?.trim();
      if (WRITE_TOOLS.has(tool) && (spec === undefined || spec === "" || spec === "*"))
        found.push(`${name}: pre-approves ${entry}`);
      if (tool === "Bash" && (spec === undefined || /^[*:\s]*$/.test(spec)))
        found.push(`${name}: pre-approves ${entry}`);
      if (name === "retro" && WRITE_TOOLS.has(tool) && !spec?.startsWith(".sprint/proposals/"))
        found.push(`${name}: pre-approves ${entry} outside .sprint/proposals/`);
    }
    const heads = sections(body).map((s) => s.heading);
    if (JSON.stringify(heads) !== JSON.stringify(SECTIONS))
      found.push(`${name}: sections are ${heads.join(", ")}`);
    const output = sections(body).find((s) => s.heading === "Output");
    if (output && !output.lines.some((l) => /^\s*(```|~~~)/.test(l)))
      found.push(`${name}: Output has no fenced block`);
    const steps = sections(body).find((s) => s.heading === "Steps");
    if (steps && !steps.lines.some((l) => /^\s*(\d+\.|-)\s+\S/.test(l)))
      found.push(`${name}: Steps has no list item`);
    const stop = sections(body).find((s) => s.heading === "Stop when");
    if (stop && !stop.lines.some((l) => /^\s*(\d+\.|-)\s+\S/.test(l)))
      found.push(`${name}: Stop when has no list item`);
    for (const command of COMMANDS[name] ?? [])
      if (!command.test(body)) found.push(`${name}: does not run ${command.source}`);
  }
  return found;
}

/** The text of one level-2 section of a rendered or raw skill body. */
function section(body: string, heading: string): string {
  return (
    sections(body)
      .find((s) => s.heading === heading)
      ?.lines.join("\n") ?? ""
  );
}

function edit(skills: string, name: string, change: (text: string) => string): void {
  const file = join(skills, name, "SKILL.md");
  const before = readFileSync(file, "utf8");
  const after = change(before);
  expect(after, `the ${name} mutant changed nothing`).not.toBe(before);
  writeFileSync(file, after);
}

function copyOfSkills(change: (skills: string) => void): string {
  const dir = tempDir("spl-s013-skills-");
  cpSync(SKILLS, dir, { recursive: true });
  change(dir);
  return dir;
}

/** Lines `spl check dor <id>` prints in `cwd`, after checking that it fails. */
function dorItems(cwd: string, id: string): string[] {
  const r = spawnSync("node", [SPL, "check", "dor", id], { cwd, encoding: "utf8" });
  expect(r.status, r.stdout + r.stderr).toBe(1);
  const lines = `${r.stdout}${r.stderr}`.split("\n").map((l) => l.trim());
  return lines.filter((l) => l !== "" && !l.startsWith("✗"));
}

describe("S-013: the plugin ships the seven ceremony skills", () => {
  it("the skills folder is right: names, front matter, sections and commands", () => {
    expect(problems(SKILLS)).toEqual([]);
  });

  it("self-check: the shape check reports a missing, extra or renamed skill", () => {
    const missing = copyOfSkills((s) => rmSync(join(s, "standup"), { recursive: true }));
    expect(problems(missing).join("\n")).toContain("skills are");
    const extra = copyOfSkills((s) =>
      cpSync(join(s, "pr"), join(s, "release"), { recursive: true }),
    );
    expect(problems(extra).join("\n")).toContain("skills are");
    const renamed = copyOfSkills((s) =>
      edit(s, "verify", (t) => t.replace(/^name: .*$/m, "name: check")),
    );
    expect(problems(renamed)).toContain("verify: front matter name is check");
  });

  it("self-check: the shape check reports a stray `---`, a lost section and a lost command", () => {
    const dashed = copyOfSkills((s) =>
      edit(s, "refine", (t) =>
        t
          .replace(/^description: .*\n/m, "")
          .replace(/^---\n/, "---\ndescription: Refine one story --- the long form.\n"),
      ),
    );
    expect(problems(dashed).join("\n")).toMatch(
      /refine: (the CLI reads a different|front matter|no description)/,
    );
    const noStop = copyOfSkills((s) =>
      edit(s, "standup", (t) => t.replace("## Stop when", "## Notes")),
    );
    expect(problems(noStop).join("\n")).toContain("standup: sections are");
    const noCheck = copyOfSkills((s) =>
      edit(s, "verify", (t) =>
        t.replaceAll(/spl move ("?)\$0("?) verified/g, "spl move $1$$0$2 in_review"),
      ),
    );
    expect(problems(noCheck).join("\n")).toContain("verify: does not run spl move");
    const grant = copyOfSkills((s) =>
      edit(s, "retro", (t) =>
        t.replace(
          /^allowed-tools: .*$/m,
          "allowed-tools: Write(.sprint/proposals/**) Write(CLAUDE.md)",
        ),
      ),
    );
    expect(problems(grant).join("\n")).toContain("retro: pre-approves Write(CLAUDE.md)");
  });

  it(
    "the strict validator passes the plugin and reports exactly the seven skills",
    () => {
      const r = cli(
        ["plugin", "validate", "--strict", join(market(), "plugin")],
        tempDir("spl-s013-home-"),
      );
      expect(r.status, r.out).toBe(0);
      const listed = [...r.out.matchAll(/skills: (sprintloop:[\w-]+)/g)].map((m) => m[1]).sort();
      expect(listed).toEqual(NAMES.map((n) => `sprintloop:${n}`));
    },
    TIMEOUT * 2,
  );

  it(
    "an installed copy loads with no errors and the CLI offers the seven skills",
    async () => {
      const home = install();
      const list = cli(["plugin", "list", "--json"], home);
      expect(list.status, list.out).toBe(0);
      const mine = (JSON.parse(list.stdout) as Array<Record<string, unknown>>).filter(
        (p) => p.id === "sprintloop@sprintloop",
      );
      expect(mine).toHaveLength(1);
      expect(mine[0]?.errors ?? []).toEqual([]);
      expect(mine[0]?.errorDetails ?? []).toEqual([]);
      const r = await render(home, home, "Say ok.");
      const init = r.out
        .split("\n")
        .map((l) => {
          try {
            return JSON.parse(l) as { type?: unknown; subtype?: unknown; skills?: unknown };
          } catch {
            return {};
          }
        })
        .find((m) => m.type === "system" && m.subtype === "init");
      const skills = (Array.isArray(init?.skills) ? init.skills.map(String) : [])
        .filter((s) => s.startsWith("sprintloop:"))
        .sort();
      expect(skills).toEqual(NAMES.map((n) => `sprintloop:${n}`));
    },
    TIMEOUT * 4,
  );
});

describe("S-013 AC1: start stops on a story that fails the Definition of Ready", () => {
  it(
    "stops before the model and shows every missing item, for two different stories",
    async () => {
      const home = install();
      const cwd = repo("alpha");
      const s301 = dorItems(cwd, "S-301");
      const s302 = dorItems(cwd, "S-302");
      expect(s301).toEqual(expect.arrayContaining(["scope.include is empty"]));
      expect(s302).toEqual(["depends on S-301, which is backlog, not merged or done"]);
      for (const [id, items, other] of [
        ["S-301", s301, s302],
        ["S-302", s302, s301],
      ] as const) {
        const r = await render(home, cwd, `/sprintloop:start ${id}`);
        expect(r.requests, `${id} reached the model:\n${r.out}`).toBe(0);
        expect(r.result).toContain(`${id} does not meet the Definition of Ready`);
        for (const item of items) expect(r.result).toContain(item);
        for (const item of other) expect(r.result).not.toContain(item);
      }
    },
    TIMEOUT * 6,
  );

  it(
    "stops before the model on an unknown story or no story, and runs no shell syntax it is given",
    async () => {
      const home = install();
      const cwd = repo("alpha");
      for (const args of ["S-398", "S-3O1", ""]) {
        const r = await render(home, cwd, `/sprintloop:start ${args}`.trim());
        expect(r.requests, `"${args}" reached the model:\n${r.out}`).toBe(0);
      }
      const marker = join(cwd, "marker");
      for (const args of [
        `S-303; touch ${marker}`,
        `S-303$(touch ${marker})`,
        `S-303\` touch ${marker}\``,
        `S-303" ; touch ${marker} ; "`,
        `S-301 && touch ${marker}`,
      ]) {
        const r = await render(home, cwd, `/sprintloop:start ${args}`);
        expect(existsSync(marker), `"${args}" ran a command:\n${r.out}`).toBe(false);
        if (args.startsWith("S-301")) expect(r.requests, r.out).toBe(0);
      }
    },
    TIMEOUT * 8,
  );

  it(
    "a ready story reaches the model with its own DoR result in the prompt",
    async () => {
      const home = install();
      const cwd = repo("alpha");
      for (const [id, other] of [
        ["S-303", "S-304"],
        ["S-304", "S-303"],
      ]) {
        const r = await render(home, cwd, `/sprintloop:start ${id}`);
        expect(r.requests, r.out).toBeGreaterThan(0);
        expect(r.prompt).toContain(`✓ ${id} meets the Definition of Ready.`);
        expect(r.prompt).not.toContain(`${other} meets`);
        expect(r.prompt).not.toContain("$0");
      }
    },
    TIMEOUT * 6,
  );

  it(
    "self-check: a start that ignores the check's exit status reaches the model on a failing story",
    async () => {
      const home = install((skills) =>
        edit(skills, "start", (t) =>
          t
            .replace(/^!`spl check dor[^`]*`$/m, "!`spl validate`")
            .replace(/^allowed-tools: .*$/m, "allowed-tools: Bash(spl validate)"),
        ),
      );
      const r = await render(home, repo("alpha"), "/sprintloop:start S-301");
      expect(r.requests).toBeGreaterThan(0);
    },
    TIMEOUT * 4,
  );
});

describe("S-013 AC2: pr writes the body from the repository's template", () => {
  const template = (name: string) =>
    readFileSync(join(FIXTURES, name, ".github", "pull_request_template.md"), "utf8").trim();

  for (const [fixture, id, foreign] of [
    ["alpha", "S-303", "## Screenshots"],
    ["beta", "S-401", "## Rollback plan"],
  ] as const) {
    it(
      `in ${fixture}, the prompt holds that template verbatim, the story id, evidence and cost`,
      async () => {
        const home = install();
        const r = await render(home, repo(fixture), `/sprintloop:pr ${id}`);
        expect(r.requests, r.out).toBeGreaterThan(0);
        expect(r.prompt).toContain(template(fixture));
        expect(r.prompt).not.toContain(foreign);
        const own = r.prompt.replace(template(fixture), "");
        expect(own).not.toContain("$0");
        // The instructions, not only the report format, set the id, the evidence and the cost.
        const steps = section(own, "Steps");
        expect(steps).toContain(`Story: ${id}`);
        expect(steps).toContain(`spl check dod ${id}`);
        expect(steps).toContain("Acceptance evidence");
        expect(steps).toContain("Cost");
        expect(steps).toContain(".sprint/ledger.jsonl");
        expect(steps).toMatch(/"unknown"|`unknown`/);
      },
      TIMEOUT * 4,
    );
  }

  it(
    "with no template in the repository, the CLI stops it before the model",
    async () => {
      const home = install();
      const r = await render(home, repo("gamma"), "/sprintloop:pr S-501");
      expect(r.requests, r.out).toBe(0);
      expect(r.result).toContain("pull_request_template.md");
    },
    TIMEOUT * 4,
  );
});

describe("S-013 AC3: retro writes proposals and does not apply them", () => {
  it(
    "the prompt sends proposals to a dated file under .sprint/proposals/ and forbids applying them",
    async () => {
      const home = install();
      const before = new Date().toISOString().slice(0, 10);
      const r = await render(home, repo("alpha"), "/sprintloop:retro 1");
      const after = new Date().toISOString().slice(0, 10);
      expect(r.requests, r.out).toBeGreaterThan(0);
      const dated = [before, after].some((d) => r.prompt.includes(`.sprint/proposals/${d}-`));
      expect(dated, r.prompt).toBe(true);
      const stop = section(r.prompt, "Stop when");
      expect(stop).toMatch(/(never|do not|don't) (edit|apply|change)[^\n]*CLAUDE\.md/i);
      expect(stop).toMatch(/(never|do not|don't) (edit|apply|change)[^\n]*plugin\//i);
      expect(stop).toMatch(/never apply/i);
    },
    TIMEOUT * 4,
  );

  it("retro's front matter pre-approves no write outside .sprint/proposals/", () => {
    const front = frontMatter(readFileSync(join(SKILLS, "retro", "SKILL.md"), "utf8"))
      .cli as Record<string, unknown>;
    for (const entry of allowedTools(front)) {
      const tool = entry.replace(/\(.*$/, "");
      if (WRITE_TOOLS.has(tool)) expect(entry).toMatch(/^\w+\(\.sprint\/proposals\/[^)]*\)$/);
      expect(entry).not.toMatch(/CLAUDE\.md|plugin\//);
    }
  });
});
