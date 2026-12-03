// Reviewer-written acceptance tests for S-012 (ADR 0008). Locked oracle once committed.
//
// The spec tests parse each agent's front matter with the `yaml` library, from the opening `---`
// line to the next line that is exactly `---`. The pinned Claude Code (2.1.331) delimits it
// otherwise: its front matter ends at the first `---` after the opening one, even inside a line.
// So a `---` in a value, such as `description: Clean-context reviewer --- one story`, ends the
// block there for Claude Code and drops every field after it. With `tools` dropped, the reviewer
// or the explorer inherits every tool, Edit, Write and NotebookEdit included (AC1). With
// `isolation` dropped, the implementer runs in the caller's checkout (AC2). The spec tests passed
// these mutants, because the `yaml` library still reads the whole block.
//
// AC1 is checked on the real CLI. Each of the installed plugin's reviewer and explorer starts a
// session with `claude --agent sprintloop:<name> -p`, against a local stub that closes every
// connection, so no request leaves the machine. The CLI reports the session's tools in its first
// stream-json message (`system`, `init`), before any API call. Every one of them must be a
// read-only or shell tool, the same set the spec tests allow.
//
// AC2 cannot be observed without a model turn, so the implementer's `isolation` is read from the
// front matter as the pinned CLI delimits it. The AC1 self-check runs the CLI on a copy whose
// reviewer description holds `---` and shows that the block does end there.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const AGENTS = join(ROOT, "plugin", "agents");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const TIMEOUT = 120_000;
const READ_ONLY = new Set(["Read", "Grep", "Glob", "Bash", "WebFetch", "WebSearch"]);
const DASHED = "description: One Sprintloop role --- see the prompt.";

const dirs: string[] = [];
let stub: Server;
let apiUrl = "";

beforeAll(async () => {
  stub = createServer((socket) => socket.destroy());
  await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
  const address = stub.address();
  if (address === null || typeof address === "string") throw new Error("the stub has no port");
  apiUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => stub.close(() => done()));
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A clean environment: a fresh HOME, no inherited settings, and an API that is a local stub. */
function cliEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: apiUrl,
  };
}

/** Installs a copy of the marketplace, after `change` edits its agents folder, in a new HOME. */
function install(change: (agents: string) => void = () => {}): string {
  const market = tempDir("spl-s012-strict-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  change(join(market, "plugin", "agents"));
  const home = tempDir("spl-s012-strict-home-");
  for (const args of [
    ["marketplace", "add", market],
    ["install", "sprintloop@sprintloop"],
  ]) {
    const r = spawnSync(CLAUDE, ["plugin", ...args], {
      cwd: home,
      env: cliEnv(home),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    expect(r.status, `${r.stdout ?? ""}${r.stderr ?? ""}`).toBe(0);
  }
  return home;
}

interface Init {
  tools: string[];
  agents: string[];
}

/** The `init` message of a `claude --agent sprintloop:<name> -p` session; the CLI is then killed. */
function session(home: string, name: string): Promise<Init> {
  return new Promise((done, fail) => {
    const args = ["--agent", `sprintloop:${name}`, "-p", "Say ok."];
    const child = spawn(CLAUDE, [...args, "--output-format", "stream-json", "--verbose"], {
      cwd: home,
      env: cliEnv(home),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`no init message within ${TIMEOUT} ms:\n${out}`));
    }, TIMEOUT);
    child.stderr.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      out += `${line}\n`;
      let msg: { type?: unknown; subtype?: unknown; tools?: unknown; agents?: unknown };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        return;
      }
      if (msg.type !== "system" || msg.subtype !== "init") return;
      clearTimeout(timer);
      child.kill("SIGKILL");
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
      done({ tools: list(msg.tools), agents: list(msg.agents) });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`the CLI exited (${code}) before its init message:\n${out}`));
    });
  });
}

/** The agent file with its description, now holding `---`, moved to the top of its front matter. */
function dashed(text: string): string {
  const moved = text.replace(/^description: .*\n/m, "").replace(/^---\n/, `---\n${DASHED}\n`);
  expect(moved).not.toBe(text);
  return moved;
}

/** The front matter as the pinned CLI delimits it: up to the first `---` after the opening one. */
function cliFrontMatter(text: string): Record<string, unknown> {
  const match = /^---\s*\n([\s\S]*?)---/.exec(text.replaceAll("\r\n", "\n"));
  if (!match) return {};
  const front = parse(match[1] ?? "") as unknown;
  return front !== null && typeof front === "object" && !Array.isArray(front)
    ? (front as Record<string, unknown>)
    : {};
}

describe("S-012 AC1 (strict): on the CLI, the reviewer and explorer have no Edit or Write tools", () => {
  it(
    "the CLI gives the installed reviewer and explorer only read-only or shell tools",
    async () => {
      const home = install();
      for (const name of ["reviewer", "explorer"]) {
        const init = await session(home, name);
        expect(init.agents, name).toContain(`sprintloop:${name}`);
        expect(init.tools.length, name).toBeGreaterThan(0);
        expect(
          init.tools.filter((t) => !READ_ONLY.has(t)),
          `${name} gets ${init.tools.join(", ")}`,
        ).toEqual([]);
      }
    },
    TIMEOUT * 4,
  );

  it(
    "self-check: a `---` in the reviewer's description ends its front matter and the CLI gives it Edit and Write",
    async () => {
      const home = install((agents) => {
        const file = join(agents, "reviewer.md");
        const text = dashed(readFileSync(file, "utf8"));
        expect(cliFrontMatter(text).tools).toBeUndefined();
        writeFileSync(file, text);
      });
      const init = await session(home, "reviewer");
      expect(init.tools).toEqual(expect.arrayContaining(["Edit", "Write"]));
    },
    TIMEOUT * 4,
  );
});

describe("S-012 AC2 (strict): the implementer's isolation, as the CLI reads its front matter", () => {
  it("is worktree", () => {
    const text = readFileSync(join(AGENTS, "implementer.md"), "utf8");
    expect(cliFrontMatter(text).isolation).toBe("worktree");
  });

  it("self-check: is lost when a value before it holds `---`", () => {
    const text = dashed(readFileSync(join(AGENTS, "implementer.md"), "utf8"));
    expect(cliFrontMatter(text).isolation).toBeUndefined();
  });
});
