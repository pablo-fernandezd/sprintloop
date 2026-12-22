// S-066, round 1, clean-context reviewer: package.json is judged as the filter reads it, changed or
// not, and the pilot's files are compared as a pull request changes them (ADR 0008).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const FILTER = join(ROOT, "action/registry-only.jq");
const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s066-strict-")));
  dirs.push(dir);
  return dir;
}

/** Files by path: text, or a link to `to`. */
type Files = Record<string, string | { to: string }>;
function write(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "string") writeFileSync(full, content);
    else {
      rmSync(full, { force: true });
      symlinkSync(content.to, full);
    }
  }
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const pkg = (extra: object = {}) =>
  JSON.stringify({ name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" }, ...extra });
const LOCK = JSON.stringify({
  name: "h",
  version: "1.0.0",
  lockfileVersion: 3,
  packages: {
    "": { name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } },
    "node_modules/a": {
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz",
      integrity: "sha512-AA==",
    },
  },
});
const PROJECT: Files = {
  ".sprint/workflow.yaml": `version: 1
states:
  - id: in_progress
transitions: []
gates: {}
oracle:
  protected_paths:
    - "tests/acceptance/**"
limits:
  max_pr_changed_lines: 600
`,
  ".sprint/stories/S-901.md": `---
id: S-901
title: "Fixture S-901"
epic: E1
status: in_progress
risk: low
sprint: 1
depends_on: []
scope:
  include: ["src/**"]
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`,
  "package.json": pkg(),
  "package-lock.json": LOCK,
  "bench/actions/one.yml": "on: workflow_dispatch\n",
};
const NOTHING = "✓ workflow: no change to .github/workflows/ or action/";

function filterAccepts(pkgText: string): boolean {
  const dir = temp();
  write(dir, { "package.json": pkgText, "package-lock.json": LOCK });
  const files = ["--slurpfile", "pkg", join(dir, "package.json"), "-f", FILTER];
  const r = spawnSync("jq", ["-n", "-e", ...files, join(dir, "package-lock.json")]);
  expect(r.error).toBeUndefined();
  return r.status === 0;
}

/** `spl check pr` for the changes `head`, with `main` moved on by `later` after the branch point. */
function checkPr(head: Files, { base = {}, later }: { base?: Files; later?: Files } = {}) {
  const dir = temp();
  const commit = (message: string, files: Files) => {
    write(dir, files);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", message);
    return git(dir, "rev-parse", "HEAD");
  };
  git(dir, "init", "-q", "-b", "main");
  let baseSha = commit("chore: base", { ...PROJECT, ...base });
  git(dir, "branch", "topic");
  if (later) baseSha = commit("chore: main moves on", later);
  git(dir, "checkout", "-q", "topic");
  const sha = commit("S-901 change", head);
  const event = join(temp(), "event.json");
  const pull_request = {
    number: 7,
    title: "S-901 fixture change",
    body: "",
    labels: [],
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha },
  };
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request }));
  const r = spawnSync(
    process.execPath,
    [join(ROOT, "dist/cli.js"), "check", "pr", "--dir", dir, "--event", event],
    { encoding: "utf8", env: ENV },
  );
  return { code: r.status, out: r.stdout, all: r.stdout + r.stderr };
}

describe("S-066 AC1: every package.json that the filter refuses", () => {
  it("names a package.json that the filter refuses and the pull request does not touch", () => {
    const text = pkg({ workspaces: ["w"] });
    expect(filterAccepts(text)).toBe(false);
    const r = checkPr({ "src/a.ts": "export {};\n" }, { base: { "package.json": text } });
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^ {6}"package\.json" \(.*key "workspaces"/m);
  });

  it("names a key that changes the tree even when its value is null or false", () => {
    const text = pkg({ workspaces: null, bundleDependencies: false });
    expect(filterAccepts(text)).toBe(false);
    const r = checkPr({ "package.json": text });
    expect(r.code, r.all).toBe(0);
    expect(r.out).toMatch(/^ {6}"package\.json" \(.*key "workspaces".*key "bundleDependencies"/m);
  });
});

describe("S-066 AC2: every change to the pilot's files, and only this pull request's", () => {
  it("names a file that becomes a link", () => {
    const r = checkPr({ "bench/actions/one.yml": { to: "../../package.json" } });
    expect(r.out).toMatch(/^! workflow: .*run with the pilot's key/m);
    expect(r.out.split("\n")).toContain('      "bench/actions/one.yml"');
  });

  it("does not name a change that main made after the branch point", () => {
    const r = checkPr({ "src/a.ts": "x\n" }, { later: { "bench/actions/one.yml": "on: push\n" } });
    expect(r.code, r.all).toBe(0);
    expect(r.out.split("\n")).toContain(NOTHING);
  });
});

describe("S-066 AC3: today's line for a package.json that the filter accepts", () => {
  for (const [what, text] of Object.entries({
    "that starts with a byte order mark": `\uFEFF${pkg()}`,
    "with a null dependency field": pkg({ optionalDependencies: null }),
  })) {
    it(`prints it for one ${what}`, () => {
      expect(filterAccepts(text)).toBe(true);
      const r = checkPr({ "package.json": text });
      expect(r.out.split("\n")).toContain(NOTHING);
    });
  }
});
