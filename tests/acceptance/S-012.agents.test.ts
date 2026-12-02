// Acceptance tests for S-012. Locked oracle: do not edit while S-012 is in progress.
//
// The plugin ships exactly five role agents, `plugin/agents/<name>.md` for refiner, test-author,
// implementer, reviewer and explorer. Each file's YAML front matter is parsed with the `yaml`
// library (a front matter that does not parse fails), because the pinned Claude Code validator
// accepts unknown or misspelled fields and unknown tool names: `claude plugin validate --strict`
// passes `isolaton: worktree`, `isolation: worktrees` and a reviewer with no `tools` line. The
// CLI is still used for what it does check: the strict validation of `./plugin`, the agent names
// it reports the plugin provides, and that an installed copy of the plugin loads with no errors.
//
// AC1. An omitted `tools` field means the agent inherits every tool, Edit and Write included.
// Least privilege is checked on the effective tool set (`tools` minus `disallowedTools`): for the
// reviewer and the explorer, `tools` must be an explicit, non-empty allowlist whose effective
// entries are all read-only or shell tools (Read, Grep, Glob, Bash, WebFetch, WebSearch), so
// MultiEdit, NotebookEdit and Agent (which could start a subagent that writes) fail too; and
// `disallowedTools` must name Edit, Write, MultiEdit and NotebookEdit as a second line of defence.
// Writes through Bash are a known limit, enforced by the hooks (S-008, S-014), not here.
//
// AC2. The implementer's front matter has `isolation: worktree`, the exact value, at the top
// level of the front matter (not in the body).
//
// AC3. Every agent body has the level-2 sections `## Inputs`, `## Output` and `## Stop when`,
// once each and in that order. Inputs and Stop when each hold at least one list item, and Output
// holds a fenced block with the concrete format the agent returns.
//
// Each check is a function of an agents folder, so the tests also run it on mutated copies of
// the real agents and require it to report each mutant: the oracle is shown to kill them.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

const ROOT = resolve(".");
const AGENTS = join(ROOT, "plugin", "agents");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const TIMEOUT = 120_000;

const NAMES = ["explorer", "implementer", "refiner", "reviewer", "test-author"];
const READ_ONLY_ROLES = ["reviewer", "explorer"];
const ALLOWED_FOR_READ_ONLY = new Set(["Read", "Grep", "Glob", "Bash", "WebFetch", "WebSearch"]);
const MUST_DENY = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const SECTIONS = ["Inputs", "Output", "Stop when"];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

interface Agent {
  file: string;
  front: Record<string, unknown>;
  body: string;
}

/** Splits a Markdown file into its parsed YAML front matter and its body. Throws if it cannot. */
function readAgent(path: string): Agent {
  const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${path}: no front matter block`);
  const front = parse(match[1] ?? "") as unknown;
  if (front === null || typeof front !== "object" || Array.isArray(front))
    throw new Error(`${path}: front matter is not a mapping`);
  return { file: path, front: front as Record<string, unknown>, body: match[2] ?? "" };
}

function writeAgent(agent: Agent): void {
  writeFileSync(agent.file, `---\n${stringify(agent.front)}---\n${agent.body}`);
}

/** A `tools` or `disallowedTools` value as tool names, specifiers such as `Bash(git *)` dropped. */
function toolList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const items = Array.isArray(value) ? value.map(String) : String(value).split(",");
  return items.map((t) => t.trim().replace(/\(.*$/, "").trim()).filter((t) => t.length > 0);
}

/** The body's level-2 sections, by heading, ignoring headings inside fenced blocks. */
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
      if (h) {
        out.push({ heading: h[1] ?? "", lines: [] });
        continue;
      }
    }
    out.at(-1)?.lines.push(line);
  }
  return out;
}

function hasListItem(lines: string[]): boolean {
  return lines.some((l) => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(l));
}

function hasNonEmptyFence(lines: string[]): boolean {
  let open: string | undefined;
  let content = false;
  for (const line of lines) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      const mark = f[1] ?? "";
      if (open === undefined) {
        open = mark;
        content = false;
      } else if (mark.startsWith(open)) {
        if (content) return true;
        open = undefined;
      }
    } else if (open !== undefined && line.trim().length > 0) content = true;
  }
  return false;
}

/** Every problem the oracle finds in an agents folder; empty when S-012's criteria hold. */
function problems(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return [`${dir} does not exist`];
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => join(e.parentPath, e.name));
  const stems = files.map((f) => f.slice(dir.length + 1, -".md".length)).sort();
  if (JSON.stringify(stems) !== JSON.stringify(NAMES))
    out.push(`agent files are [${stems.join(", ")}], expected [${NAMES.join(", ")}]`);

  for (const name of NAMES) {
    const path = join(dir, `${name}.md`);
    if (!existsSync(path)) continue;
    let agent: Agent;
    try {
      agent = readAgent(path);
    } catch (e) {
      out.push(`${name}: ${(e as Error).message}`);
      continue;
    }
    const { front, body } = agent;
    if (front.name !== name) out.push(`${name}: front matter name is ${String(front.name)}`);
    if (typeof front.description !== "string" || front.description.trim() === "")
      out.push(`${name}: no description`);

    if (READ_ONLY_ROLES.includes(name)) {
      const tools = toolList(front.tools);
      const denied = toolList(front.disallowedTools) ?? [];
      if (tools === undefined || tools.length === 0) {
        out.push(`${name}: no explicit tools allowlist, so it inherits every tool`);
      } else {
        for (const tool of tools.filter((t) => !denied.includes(t))) {
          if (!ALLOWED_FOR_READ_ONLY.has(tool)) out.push(`${name}: tool ${tool} is not read-only`);
        }
      }
      for (const tool of MUST_DENY) {
        if (!denied.includes(tool)) out.push(`${name}: disallowedTools does not name ${tool}`);
      }
    }

    if (name === "implementer" && front.isolation !== "worktree")
      out.push(`implementer: isolation is ${JSON.stringify(front.isolation)}, not "worktree"`);

    const found = sections(body);
    const headings = found.map((s) => s.heading).filter((h) => SECTIONS.includes(h));
    if (JSON.stringify(headings) !== JSON.stringify(SECTIONS))
      out.push(`${name}: sections are [${headings.join(", ")}], expected [${SECTIONS.join(", ")}]`);
    const section = (h: string) => found.find((s) => s.heading === h)?.lines ?? [];
    if (!hasListItem(section("Inputs"))) out.push(`${name}: Inputs lists no artifact`);
    if (!hasNonEmptyFence(section("Output")))
      out.push(`${name}: Output has no fenced block with the format`);
    if (!hasListItem(section("Stop when"))) out.push(`${name}: Stop when lists no condition`);
  }
  return out;
}

/** A temp copy of the real agents folder, for mutants. */
function copyAgents(): string {
  const dir = join(tempDir("spl-s012-mutant-"), "agents");
  cpSync(AGENTS, dir, { recursive: true });
  return dir;
}

function mutate(dir: string, name: string, change: (agent: Agent) => void): string {
  const agent = readAgent(join(dir, `${name}.md`));
  change(agent);
  writeAgent(agent);
  return dir;
}

function replaceSection(body: string, heading: string, text: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  expect(start, `no ## ${heading} in the real agent`).toBeGreaterThanOrEqual(0);
  let end = lines.length;
  let fence = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i] ?? "")) fence = !fence;
    else if (!fence && /^##\s/.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  return [...lines.slice(0, start + 1), text, "", ...lines.slice(end)].join("\n");
}

describe("S-012: the oracle passes the real agents", () => {
  it("finds no problem in plugin/agents", () => {
    expect(problems(AGENTS)).toEqual([]);
  });
});

describe("S-012 AC1: the reviewer and explorer agents have no Edit or Write tools", () => {
  for (const name of READ_ONLY_ROLES) {
    it(`reports ${name} with its tools line removed`, () => {
      const dir = mutate(copyAgents(), name, (a) => {
        delete a.front.tools;
      });
      expect(problems(dir).some((p) => p.startsWith(`${name}: no explicit tools`))).toBe(true);
    });

    for (const tool of ["Edit", "Write", "MultiEdit", "NotebookEdit", "Agent", "*"]) {
      it(`reports ${name} with ${tool} added to its tools`, () => {
        const dir = mutate(copyAgents(), name, (a) => {
          a.front.tools = [...(toolList(a.front.tools) ?? []), tool].join(", ");
          if (tool !== "Agent" && tool !== "*")
            a.front.disallowedTools = (toolList(a.front.disallowedTools) ?? [])
              .filter((t) => t !== tool)
              .join(", ");
        });
        expect(problems(dir).some((p) => p.startsWith(`${name}:`))).toBe(true);
      });
    }

    for (const tool of MUST_DENY) {
      it(`reports ${name} when disallowedTools stops naming ${tool}`, () => {
        const dir = mutate(copyAgents(), name, (a) => {
          a.front.disallowedTools = (toolList(a.front.disallowedTools) ?? [])
            .filter((t) => t !== tool)
            .join(", ");
        });
        expect(problems(dir)).toContain(`${name}: disallowedTools does not name ${tool}`);
      });
    }

    it(`reports ${name} with its tools line moved into the body`, () => {
      const dir = mutate(copyAgents(), name, (a) => {
        a.body = `tools: ${String(a.front.tools)}\n${a.body}`;
        delete a.front.tools;
      });
      expect(problems(dir).some((p) => p.startsWith(`${name}: no explicit tools`))).toBe(true);
    });
  }
});

describe("S-012 AC2: the implementer runs with isolation: worktree", () => {
  const variants: Array<[string, (a: Agent) => void]> = [
    ["removed", (a) => delete a.front.isolation],
    ["misspelled as worktrees", (a) => (a.front.isolation = "worktrees")],
    [
      "with a misspelled key",
      (a) => {
        delete a.front.isolation;
        a.front.isolaton = "worktree";
      },
    ],
    [
      "moved into the body",
      (a) => {
        delete a.front.isolation;
        a.body = `isolation: worktree\n${a.body}`;
      },
    ],
    [
      "nested under another key",
      (a) => {
        delete a.front.isolation;
        a.front.experimental = { isolation: "worktree" };
      },
    ],
  ];
  for (const [label, change] of variants) {
    it(`reports the implementer with isolation ${label}`, () => {
      const dir = mutate(copyAgents(), "implementer", change);
      expect(problems(dir).some((p) => p.startsWith("implementer: isolation"))).toBe(true);
    });
  }
});

describe("S-012 AC3: each prompt states its inputs, its output format and when to stop", () => {
  for (const name of NAMES) {
    it(`reports ${name} when Output mentions output but gives no format`, () => {
      const dir = mutate(copyAgents(), name, (a) => {
        a.body = replaceSection(a.body, "Output", "Report your output clearly.");
      });
      expect(problems(dir)).toContain(`${name}: Output has no fenced block with the format`);
    });

    it(`reports ${name} with an empty Inputs section`, () => {
      const dir = mutate(copyAgents(), name, (a) => {
        a.body = replaceSection(a.body, "Inputs", "");
      });
      expect(problems(dir)).toContain(`${name}: Inputs lists no artifact`);
    });

    it(`reports ${name} without a Stop when section`, () => {
      const dir = mutate(copyAgents(), name, (a) => {
        a.body = a.body.replace(/^## Stop when\s*$/m, "## When done");
      });
      expect(problems(dir).some((p) => p.startsWith(`${name}: sections are`))).toBe(true);
    });
  }
});

describe("S-012: exactly the five role agents, and they load", () => {
  it("reports a missing agent, an extra agent and a renamed agent", () => {
    const missing = copyAgents();
    rmSync(join(missing, "explorer.md"));
    expect(problems(missing).some((p) => p.startsWith("agent files are"))).toBe(true);

    const extra = copyAgents();
    cpSync(join(extra, "reviewer.md"), join(extra, "security-reviewer.md"));
    expect(problems(extra).some((p) => p.startsWith("agent files are"))).toBe(true);

    const renamed = mutate(copyAgents(), "reviewer", (a) => {
      a.front.name = "review";
    });
    expect(problems(renamed)).toContain("reviewer: front matter name is review");
  });

  function cliEnv(home: string): NodeJS.ProcessEnv {
    return {
      PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
      HOME: home,
      USERPROFILE: home,
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
  }

  function claude(args: string[], home: string) {
    const r = spawnSync(CLAUDE, args, {
      cwd: home,
      env: cliEnv(home),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    return { status: r.status, stdout: r.stdout ?? "", out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  }

  it(
    "pass claude plugin validate --strict, which reports exactly the five agents",
    () => {
      const home = tempDir("spl-s012-home-");
      const r = claude(["plugin", "validate", "--strict", join(ROOT, "plugin")], home);
      expect(r.status, r.out).toBe(0);
      const provided = [...r.out.matchAll(/^\s*\S\s+agents:\s*(\S+)\s*$/gm)]
        .map((m) => m[1])
        .sort();
      expect(provided, r.out).toEqual(NAMES.map((n) => `sprintloop:${n}`));
    },
    TIMEOUT * 2,
  );

  it(
    "install from a copy of the marketplace and load with no errors and five agents",
    () => {
      const market = tempDir("spl-s012-market-");
      cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
      cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
      const home = tempDir("spl-s012-home-");

      const added = claude(["plugin", "marketplace", "add", market], home);
      expect(added.status, added.out).toBe(0);
      const installed = claude(["plugin", "install", "sprintloop@sprintloop"], home);
      expect(installed.status, installed.out).toBe(0);

      const list = claude(["plugin", "list", "--json"], home);
      expect(list.status, list.out).toBe(0);
      const entries = JSON.parse(list.stdout) as Array<Record<string, unknown>>;
      const mine = entries.filter((p) => p.id === "sprintloop@sprintloop");
      expect(mine).toHaveLength(1);
      expect(mine[0]?.enabled).toBe(true);
      expect(mine[0]?.errors ?? [], JSON.stringify(mine[0])).toEqual([]);
      expect(mine[0]?.errorDetails ?? [], JSON.stringify(mine[0])).toEqual([]);

      const details = claude(["plugin", "details", "sprintloop@sprintloop"], home);
      expect(details.status, details.out).toBe(0);
      const line = /^\s*Agents \((\d+)\)\s*(.*)$/m.exec(details.stdout);
      expect(line?.[1], details.out).toBe("5");
      const listed = (line?.[2] ?? "")
        .split(/[,\s]+/)
        .filter(Boolean)
        .sort();
      expect(listed, details.out).toEqual(NAMES);
    },
    TIMEOUT * 4,
  );
});
