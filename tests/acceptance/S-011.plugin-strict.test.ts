// Reviewer-written acceptance tests for S-011 (ADR 0008). Locked oracle once committed.
//
// AC1: Given the repository, When I add it as a marketplace in Claude Code, Then the `sprintloop`
// plugin is listed and installs. The spec tests read `claude plugin list --json` for the id,
// `enabled`, version and folder, but not for the load errors the CLI reports on the same entry,
// so a marketplace whose plugin installs and then fails to load (for example an entry `hooks`
// given as a file path, which `claude plugin validate --strict` passes) passed them.
//
// AC2: Given CI, When it runs, Then `claude plugin validate --strict` passes on the plugin.
// The spec tests run CI's validate steps with `bash -eo pipefail` in the fixture's root,
// whatever the workflow says. GitHub's runner does not: a `run` step with no `shell` runs as
// `bash -e {0}` (no pipefail; the check job's own log prints `shell: /usr/bin/bash -e {0}`), a step
// or a `defaults.run` block can set `shell` and `working-directory`, and the runner sets
// GITHUB_ACTIONS=true. So a step that pipes the validator into `tee`, sets `shell: bash {0}`,
// validates some other folder through `working-directory`, or skips itself under GitHub Actions
// passed the spec tests while real CI would never fail on an invalid plugin. These tests run the
// steps the way the runner does. They also require CI to validate the plugin folder itself, not
// only the marketplace: a strict marketplace validation does not read the plugin's skills.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const LOCKED = join(ROOT, "tests/fixtures/locked/S-011");
const CLAUDE = join(BIN_DIR, "claude");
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

/** A clean environment for the CLI: a fresh HOME, no inherited settings or credentials. */
function cliEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

function claude(
  args: string[],
  home: string,
): { status: number | null; stdout: string; out: string } {
  const r = spawnSync(CLAUDE, args, {
    cwd: home,
    env: cliEnv(home),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout ?? "", out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("S-011 AC1 (strict): the installed plugin loads without errors", () => {
  it(
    "after adding a copy of the marketplace and installing, the CLI reports no load errors for sprintloop",
    () => {
      const market = tempDir("spl-s011-strict-market-");
      cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
      cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
      const home = tempDir("spl-s011-strict-home-");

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
    },
    TIMEOUT * 4,
  );
});

type Env = Record<string, unknown>;

interface Defaults {
  run?: { shell?: string; "working-directory"?: string };
}

interface Step {
  run?: string;
  shell?: string;
  "working-directory"?: string;
  env?: Env;
}

interface Job {
  steps?: Step[];
  defaults?: Defaults;
  env?: Env;
}

interface Workflow {
  defaults?: Defaults;
  env?: Env;
  jobs?: Record<string, Job>;
}

function workflow(): Workflow {
  return parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as Workflow;
}

/** The command line GitHub's Linux runner uses for a `run` step's `shell` (`{0}` is the script). */
function shellCommand(shell: string | undefined, script: string): string[] {
  if (shell === undefined) return ["bash", "-e", script];
  if (shell === "bash") return ["bash", "--noprofile", "--norc", "-eo", "pipefail", script];
  if (shell === "sh") return ["sh", "-e", script];
  expect(shell, `shell "${shell}" is not one this test can run like the runner`).toContain("{0}");
  return shell
    .trim()
    .split(/\s+/)
    .map((part) => part.replace("{0}", script));
}

/** Literal env values, as the runner passes them; expressions are left out. */
function literalEnv(...layers: Array<Env | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer ?? {})) {
      if (["string", "number", "boolean"].includes(typeof value) && !String(value).includes("${{"))
        out[key] = String(value);
    }
  }
  return out;
}

interface Result {
  status: number | null;
  error: string | undefined;
  output: string;
}

/** Runs the check job's validate steps in order, as the runner would in `workspace`. */
function runLikeTheRunner(workspace: string): Result {
  const wf = workflow();
  const job = wf.jobs?.check;
  expect(job).toBeDefined();
  const steps = (job?.steps ?? []).filter((s) =>
    /\bclaude\s+plugin\s+validate\b/.test(s.run ?? ""),
  );
  expect(steps.length).toBeGreaterThan(0);
  const home = tempDir("spl-s011-strict-home-");
  const scripts = tempDir("spl-s011-strict-run-");
  let output = "";
  for (const [i, step] of steps.entries()) {
    const shell = step.shell ?? job?.defaults?.run?.shell ?? wf.defaults?.run?.shell;
    const dirSetting =
      step["working-directory"] ??
      job?.defaults?.run?.["working-directory"] ??
      wf.defaults?.run?.["working-directory"];
    const dirText = (dirSetting ?? ".").replaceAll(/\$\{\{\s*github\.workspace\s*\}\}/g, workspace);
    expect(dirText, "working-directory uses an expression this test cannot resolve").not.toContain(
      "${{",
    );
    const cwd = isAbsolute(dirText) ? dirText : join(workspace, dirText);
    const script = join(scripts, `step-${i}.sh`);
    writeFileSync(script, step.run ?? "");
    const [cmd, ...args] = shellCommand(shell, script);
    const r = spawnSync(cmd ?? "bash", args, {
      cwd,
      env: {
        ...literalEnv(wf.env, job?.env, step.env),
        PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
        HOME: home,
        USERPROFILE: home,
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        CI: "true",
        GITHUB_ACTIONS: "true",
        GITHUB_WORKSPACE: workspace,
        GITHUB_EVENT_NAME: "pull_request",
        RUNNER_OS: "Linux",
        RUNNER_TEMP: scripts,
      },
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    output += `${r.stdout ?? ""}${r.stderr ?? ""}`;
    if (r.error || r.status !== 0) return { status: r.status, error: r.error?.message, output };
  }
  return { status: 0, error: undefined, output };
}

function expectRejected(workspace: string): void {
  expect(existsSync(workspace)).toBe(true);
  const r = runLikeTheRunner(workspace);
  expect(r.error, r.output).toBeUndefined();
  expect(r.status, r.output).not.toBeNull();
  expect(r.status, r.output).not.toBe(0);
}

describe("S-011 AC2 (strict): CI's validate steps, run as GitHub's runner runs them", () => {
  it(
    "pass on this repository",
    () => {
      const r = runLikeTheRunner(ROOT);
      expect(r.error, r.output).toBeUndefined();
      expect(r.status, r.output).toBe(0);
    },
    TIMEOUT * 4,
  );

  it(
    "pass on the valid control marketplace",
    () => {
      const r = runLikeTheRunner(join(LOCKED, "valid"));
      expect(r.error, r.output).toBeUndefined();
      expect(r.status, r.output).toBe(0);
    },
    TIMEOUT * 4,
  );

  for (const fixture of ["unknown-plugin-field", "unknown-marketplace-field"]) {
    it(`fail on ${fixture}`, () => expectRejected(join(LOCKED, fixture)), TIMEOUT * 4);
  }

  it(
    "fail on a plugin whose only problem is one a strict validation of the plugin folder reports",
    () => expectRejected(join(LOCKED, "skill-without-description")),
    TIMEOUT * 4,
  );
});
