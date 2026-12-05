// Reviewer-written strict tests for S-043 (ADR 0008): the job's check steps, run the way the
// runner would, against a small git repository. They assert only what AC1, AC2 and AC4 already
// require of the CI job: npm audit reads the head's package files, the secret scan covers the
// diff from the merge base to the head, and the dependency list compares the merge base's files
// with the head's. The locked tests check these steps by their text only.
//
// No credential-shaped string is written in this file: the one it needs is assembled at run time.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const WORKFLOWS = resolve(".github/workflows");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s043-strict-")));
  dirs.push(dir);
  return dir;
}

type Step = { name?: string; uses?: string; run?: string; shell?: string; env?: object };

/** The steps of the one job that runs CodeQL's analyze step (this story's job). */
function jobSteps(): Step[] {
  const found: Step[][] = [];
  for (const f of readdirSync(WORKFLOWS).filter((x) => /\.ya?ml$/.test(x))) {
    const wf = parse(readFileSync(join(WORKFLOWS, f), "utf8"));
    for (const job of Object.values((wf.jobs ?? {}) as Record<string, { steps?: Step[] }>)) {
      const steps = job.steps ?? [];
      if (steps.some((s) => s.uses?.startsWith("github/codeql-action/analyze@"))) found.push(steps);
    }
  }
  expect(found.length).toBe(1);
  return found[0] as Step[];
}

function shellCommand(shell: string | undefined, script: string): string[] {
  if (shell === undefined) return ["bash", "-e", script];
  if (shell === "bash") return ["bash", "--noprofile", "--norc", "-eo", "pipefail", script];
  if (shell === "sh") return ["sh", "-e", script];
  throw new Error(`shell ${shell} is not one this test runs`);
}

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, ...GIT_ENV },
  });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

const manifest = (deps: Record<string, string>) =>
  `${JSON.stringify({ name: "app", version: "1.0.0", dependencies: deps, devDependencies: { devtool: "^1.0.0" } }, null, 2)}\n`;
function lockfile(pkgs: Record<string, string>): string {
  const packages: Record<string, unknown> = {
    "": { name: "app", version: "1.0.0", dependencies: {}, devDependencies: { devtool: "^1.0.0" } },
    "node_modules/devtool": { version: "1.0.0", dev: true },
  };
  for (const [name, version] of Object.entries(pkgs))
    packages[`node_modules/${name}`] = { version };
  return `${JSON.stringify({ name: "app", version: "1.0.0", lockfileVersion: 3, requires: true, packages }, null, 2)}\n`;
}
function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/**
 * main: B (base files), then M (main moves on). The pull request branches from B: P1 adds a file
 * with a credential-shaped string, P2 (the head) adds a runtime package and bumps another.
 */
function repository(ws: string) {
  const repo = join(ws, "head");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "--template=", "-b", "main");
  write(repo, {
    "package.json": manifest({ alpha: "^1.0.0" }),
    "package-lock.json": lockfile({ alpha: "1.0.0" }),
    "docs/security/audit-allowlist.yaml": "allow: []\n",
    "src/a.ts": "export const a = 1;\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "B");
  const b = git(repo, "rev-parse", "HEAD");
  write(repo, { "src/m.ts": "export const m = 1;\n" });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "M");
  const m = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "-b", "pr", b);
  const token = ["gh", "p_", "Q7".repeat(18)].join("");
  write(repo, { "src/key.ts": `export const key = "${token}";\n` });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "P1");
  write(repo, {
    "package.json": manifest({ alpha: "^1.1.0", bravo: "^2.0.0" }),
    "package-lock.json": lockfile({ alpha: "1.1.0", bravo: "2.0.0" }),
    "src/b.ts": "export const b = 2;\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "P2");
  git(repo, "checkout", "-q", "--detach", "HEAD");
  return { base: m, head: readFileSync(join(repo, "package-lock.json"), "utf8"), token };
}

type StepRun = { status: number | null; out: string };

/** Runs the job's git and check steps in order, as the runner would, with a stub npm. */
function runChecks() {
  const root = temp();
  const ws = join(root, "workspace");
  const runnerTemp = join(root, "runner-temp");
  const stubs = join(root, "stubs");
  const seen = join(root, "npm-saw");
  for (const d of [ws, runnerTemp, stubs, seen]) mkdirSync(d, { recursive: true });
  const repo = repository(ws);
  // npm: `npm audit` keeps a copy of the package files it was given and prints an empty report.
  writeFileSync(
    join(stubs, "npm"),
    `#!/bin/sh\nif [ "$1" = audit ]; then\n  pwd -P > "${seen}/cwd"\n  cp package.json "${seen}/package.json"\n  cp package-lock.json "${seen}/package-lock.json"\n  echo '{"auditReportVersion":2,"vulnerabilities":{},"metadata":{}}'\nfi\nexit 0\n`,
  );
  chmodSync(join(stubs, "npm"), 0o755);
  const envFile = join(root, "github_env");
  writeFileSync(envFile, `SPL_CLI=${CLI}\n`);
  const summary = join(root, "summary.md");
  writeFileSync(summary, "");
  const results = new Map<string, StepRun>();
  const wanted: [string, RegExp][] = [
    ["merge-base", /\bmerge-base\b/],
    ["audit", /\bsecurity\s+audit\b/],
    ["secrets", /\bsecurity\s+secrets\b/],
    ["deps", /\bsecurity\s+deps\b/],
  ];
  const steps = jobSteps();
  for (const [key, re] of wanted) {
    const matching = steps.filter((s) => typeof s.run === "string" && re.test(s.run));
    expect(matching.length, `one step runs ${re}`).toBe(1);
    const step = matching[0] as Step;
    const script = join(root, `${key}.sh`);
    writeFileSync(script, step.run ?? "");
    const env: Record<string, string> = {
      PATH: `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      RUNNER_TEMP: runnerTemp,
      GITHUB_WORKSPACE: ws,
      GITHUB_ENV: envFile,
      GITHUB_STEP_SUMMARY: summary,
    };
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
    }
    for (const [k, v] of Object.entries(step.env ?? {})) {
      env[k] = String(v)
        .replace(/\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}/g, repo.base)
        .replace(/\$\{\{\s*runner\.temp\s*\}\}/g, runnerTemp);
    }
    const [cmd, ...args] = shellCommand(step.shell, script);
    const r = spawnSync(cmd as string, args, { cwd: ws, encoding: "utf8", env, timeout: 60_000 });
    results.set(key, { status: r.status, out: `${r.stdout}\n${r.stderr}` });
  }
  return { results, repo, seen, ws, summary: readFileSync(summary, "utf8") };
}

describe("S-043 strict: the job's check steps read the pull request's whole change", () => {
  it("AC2: the secret scan covers every commit from the merge base, not only the last one", () => {
    const { results, repo } = runChecks();
    expect(results.get("merge-base")?.status, results.get("merge-base")?.out).toBe(0);
    const secrets = results.get("secrets") as StepRun;
    expect(secrets.status, secrets.out).toBe(1);
    expect(secrets.out).toMatch(/src\/key\.ts:1\b/);
    expect(secrets.out).not.toContain(repo.token.slice(4));
  });

  it("AC1: npm audit reads copies of the head's package files, outside the head's checkout", () => {
    const { results, repo, seen, ws } = runChecks();
    expect(results.get("audit")?.status, results.get("audit")?.out).toBe(0);
    expect(readFileSync(join(seen, "package-lock.json"), "utf8")).toBe(repo.head);
    const cwd = readFileSync(join(seen, "cwd"), "utf8").trim();
    const head = join(ws, "head");
    expect(cwd === head || cwd.startsWith(head + sep)).toBe(false);
  });

  it("AC4: the dependency list compares the merge base's files with the head's", () => {
    const { results, summary } = runChecks();
    const deps = results.get("deps") as StepRun;
    expect(deps.status, deps.out).toBe(0);
    for (const text of [deps.out, summary]) {
      const lines = text.split("\n");
      expect(
        lines.some((l) => /\bbravo\b/.test(l) && /2\.0\.0/.test(l)),
        text,
      ).toBe(true);
      expect(
        lines.some((l) => /\balpha\b/.test(l) && /1\.0\.0/.test(l) && /1\.1\.0/.test(l)),
        text,
      ).toBe(true);
      expect(lines.some((l) => /\bdevtool\b/.test(l))).toBe(false);
    }
  });
});
