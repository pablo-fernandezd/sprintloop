// Acceptance tests for S-011. Locked oracle: do not edit while S-011 is in progress.
//
// AC1 is checked end to end with the real Claude Code CLI, the version pinned as a devDependency
// (node_modules/.bin/claude). `claude plugin marketplace add` and `claude plugin install` work
// offline and without a login when HOME is a fresh temp dir, so the test adds the marketplace and
// installs the plugin exactly as a user would, then reads what the CLI reports as installed.
// It does so from two separate copies of the repository's `.claude-plugin/` and `plugin/`, so a
// marketplace whose source points anywhere else, or to a hard-coded path, fails.
//
// AC2 reads the CI workflow, takes the steps of the required `check` job that run
// `claude plugin validate`, and runs those exact commands: they must pass on this repository and
// fail on locked fixtures that are valid except for one unknown field (a warning, so only a
// strict run fails). A positive control fixture shows the fixtures fail for that field alone.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const FIXTURES = join(ROOT, "tests/fixtures/locked/S-011");
const TIMEOUT = 120_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A clean environment: a fresh HOME, no inherited Claude Code settings or credentials. */
function cleanEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function claude(args: string[], home: string, cwd: string): Run {
  const r = spawnSync(CLAUDE, args, {
    cwd,
    env: cleanEnv(home),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/** A copy of the repository's marketplace and plugin, and nothing else, in a fresh dir. */
function copyOfMarketplace(): string {
  const dir = tempDir("spl-s011-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(dir, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(dir, "plugin"), { recursive: true });
  return dir;
}

describe("S-011 AC1: the repository is a marketplace that lists and installs sprintloop", () => {
  it("the Claude Code CLI is a pinned devDependency", () => {
    const pkg = readJson(join(ROOT, "package.json"));
    const dev = (pkg.devDependencies ?? {}) as Record<string, string>;
    expect(dev["@anthropic-ai/claude-code"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(existsSync(CLAUDE)).toBe(true);
  });

  it("the marketplace manifest lists exactly one plugin, sprintloop, sourced from ./plugin", () => {
    const market = readJson(join(ROOT, ".claude-plugin/marketplace.json"));
    expect(market.name).toBe("sprintloop");
    const plugins = market.plugins as Array<Record<string, unknown>>;
    expect(Array.isArray(plugins)).toBe(true);
    expect(plugins).toHaveLength(1);
    expect(plugins[0]?.name).toBe("sprintloop");
    expect(plugins[0]?.source).toBe("./plugin");
    const manifest = readJson(join(ROOT, "plugin/.claude-plugin/plugin.json"));
    expect(manifest.name).toBe("sprintloop");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    if (plugins[0]?.version !== undefined) expect(plugins[0].version).toBe(manifest.version);
  });

  for (const copy of ["first", "second"]) {
    it(
      `adding a ${copy} copy as a marketplace lists sprintloop and installs it from that copy`,
      () => {
        const market = copyOfMarketplace();
        const home = tempDir("spl-s011-home-");
        const manifest = readJson(join(market, "plugin/.claude-plugin/plugin.json"));

        const added = claude(["plugin", "marketplace", "add", market], home, home);
        expect(added.status, added.stderr + added.stdout).toBe(0);

        const markets = claude(["plugin", "marketplace", "list", "--json"], home, home);
        expect(markets.status, markets.stderr).toBe(0);
        const listed = JSON.parse(markets.stdout) as Array<Record<string, unknown>>;
        expect(listed.map((m) => m.name)).toEqual(["sprintloop"]);
        expect(realpathSync(String(listed[0]?.path))).toBe(market);

        const installed = claude(["plugin", "install", "sprintloop@sprintloop"], home, home);
        expect(installed.status, installed.stderr + installed.stdout).toBe(0);

        const list = claude(["plugin", "list", "--json"], home, home);
        expect(list.status, list.stderr).toBe(0);
        const plugins = (JSON.parse(list.stdout) as Array<Record<string, unknown>>).filter(
          (p) => !String(p.id).endsWith("@builtin"),
        );
        expect(plugins.map((p) => p.id)).toEqual(["sprintloop@sprintloop"]);
        expect(plugins[0]?.enabled).toBe(true);
        expect(plugins[0]?.version).toBe(manifest.version);
        expect(realpathSync(String(plugins[0]?.readFromFolder))).toBe(join(market, "plugin"));
      },
      TIMEOUT * 4,
    );
  }

  it(
    "a plugin name the marketplace does not list does not install",
    () => {
      const market = copyOfMarketplace();
      const home = tempDir("spl-s011-home-");
      expect(claude(["plugin", "marketplace", "add", market], home, home).status).toBe(0);
      expect(
        claude(["plugin", "install", "not-sprintloop@sprintloop"], home, home).status,
      ).not.toBe(0);
    },
    TIMEOUT * 2,
  );
});

interface Step {
  name?: string;
  run?: string;
  uses?: string;
  if?: unknown;
  "continue-on-error"?: unknown;
}

/** The steps of the required `check` job in the CI workflow. */
function checkSteps(): Step[] {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    on?: Record<string, unknown>;
    jobs?: Record<string, { steps?: Step[]; if?: unknown; "continue-on-error"?: unknown }>;
  };
  expect(Object.keys(ci.on ?? {})).toEqual(expect.arrayContaining(["pull_request", "push"]));
  const job = ci.jobs?.check;
  expect(job).toBeDefined();
  expect(job?.if).toBeUndefined();
  expect(job?.["continue-on-error"]).toBeUndefined();
  return job?.steps ?? [];
}

function validateSteps(steps: Step[] = checkSteps()): Step[] {
  return steps.filter((s) => /\bclaude\s+plugin\s+validate\b/.test(s.run ?? ""));
}

/** Runs every validate step of CI, in order, in `cwd`; returns the first failure's status. */
function runValidateSteps(cwd: string): Run {
  const home = tempDir("spl-s011-home-");
  const steps = validateSteps();
  expect(steps.length).toBeGreaterThan(0);
  for (const step of steps) {
    const r = spawnSync("bash", ["-eo", "pipefail", "-c", step.run ?? ""], {
      cwd,
      env: { ...cleanEnv(home), GITHUB_WORKSPACE: cwd, CI: "true" },
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    if (r.status !== 0) return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }
  return { status: 0, stdout: "", stderr: "" };
}

describe("S-011 AC2: CI runs the plugin validator in strict mode", () => {
  it("the check job has unconditional validate steps with --strict, after npm ci", () => {
    const steps = checkSteps();
    const validate = validateSteps(steps);
    expect(validate.length).toBeGreaterThan(0);
    const install = steps.findIndex((s) => /^\s*npm\s+ci\b/.test(s.run ?? ""));
    expect(install).toBeGreaterThanOrEqual(0);
    for (const step of validate) {
      expect(step.run).toMatch(/\bclaude\s+plugin\s+validate\s+(?:\S+\s+)*--strict\b/);
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeUndefined();
      expect(steps.indexOf(step)).toBeGreaterThan(install);
    }
  });

  it(
    "the CI validate steps pass on this repository",
    () => {
      const r = runValidateSteps(ROOT);
      expect(r.status, r.stderr + r.stdout).toBe(0);
    },
    TIMEOUT * 4,
  );

  it(
    "the CI validate steps pass on a valid control marketplace",
    () => {
      const r = runValidateSteps(join(FIXTURES, "valid"));
      expect(r.status, r.stderr + r.stdout).toBe(0);
    },
    TIMEOUT * 4,
  );

  for (const fixture of ["unknown-plugin-field", "unknown-marketplace-field"]) {
    it(
      `the CI validate steps fail on ${fixture}, which only a strict run rejects`,
      () => {
        const r = runValidateSteps(join(FIXTURES, fixture));
        expect(r.status).not.toBe(0);
        expect(r.status).not.toBeNull();
      },
      TIMEOUT * 4,
    );
  }
});
