// Round 2 review: tests for two round 1 fixes of S-043 (#149).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "spl-r2-")));
  dirs.push(d);
  return d;
}

describe("an allowlist with a collection key", () => {
  it("fails with the ✗ line alone on stderr: the yaml library prints nothing of the input", () => {
    const d = temp();
    writeFileSync(join(d, "allow.yaml"), 'allow: []\n? ["SECRETVAL", "##[warning]forged"] : y\n');
    writeFileSync(join(d, "report.json"), '{"auditReportVersion":2,"vulnerabilities":{}}');
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        "security",
        "audit",
        "--report",
        join(d, "report.json"),
        "--allowlist",
        join(d, "allow.yaml"),
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(1);
    const err = r.stderr.trim().split("\n");
    expect(err.length, r.stderr).toBe(1);
    expect(err[0]).toMatch(/^✗ /);
    expect(`${r.stdout}${r.stderr}`).not.toContain("SECRETVAL");
    expect(`${r.stdout}${r.stderr}`).not.toContain("##[");
  });
});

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
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
}
function commitFile(repo: string, path: string, text: string, message: string): string {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

describe("the secrets step of ci.yml", () => {
  it("fails on a credential that one commit of the pull request adds and the next removes", () => {
    const root = temp();
    const ws = join(root, "ws");
    const repo = join(ws, "head");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "--template=", "-b", "main");
    const base = commitFile(repo, "src/a.ts", "export const a = 1;\n", "base");
    const token = ["gh", "p_", "R8".repeat(18)].join("");
    commitFile(repo, "config/app.env", `KEY=${token}\n`, "add");
    commitFile(repo, "config/app.env", "KEY=from-env\n", "remove");
    git(repo, "checkout", "-q", "--detach", "HEAD");

    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
    const steps = ci.jobs.security.steps as { run?: string; env?: Record<string, string> }[];
    const step = steps.find((s) => /\bsecurity\s+secrets\b/.test(s.run ?? ""));
    writeFileSync(join(root, "step.sh"), step?.run ?? "exit 0");
    const r = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", join(root, "step.sh")],
      {
        cwd: ws,
        encoding: "utf8",
        env: {
          ...(step?.env ?? {}),
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          HOME: root,
          RUNNER_TEMP: root,
          MERGE_BASE: base,
          SPL_CLI: CLI,
          GITHUB_STEP_SUMMARY: join(root, "summary.md"),
        },
      },
    );
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(1);
    expect(r.stdout).toMatch(/config\/app\.env:1: GitHub token/);
    expect(`${r.stdout}${r.stderr}`).not.toContain(token.slice(4));
  });
});
