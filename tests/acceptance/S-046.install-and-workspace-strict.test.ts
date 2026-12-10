// Strict acceptance tests for S-046 (ADR 0008), written by the security reviewer of pull request
// #179, round 2. They assert only what S-046's criteria already require.
//
// Mutants they kill, which the locked and strict tests at 8fd807f let through:
// - AC1: the install step keeps the head's .npmrc (its git= names a program of the head), skips the
//   base's registry-only lockfile filter, or reads npm-shrinkwrap.json: npm then runs a program
//   of the head, or a git dependency's prepare script, outside the isolating step.
// - AC2: `/` is not made read-only, so the workspace folder that holds head/ and base/ stays
//   writable from inside.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const SCRIPT = resolve("action/isolate-locked-tests.sh");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(prefix: string, parent = tmpdir()): string {
  const dir = realpathSync(mkdtempSync(join(parent, prefix)));
  dirs.push(dir);
  return dir;
}

function write(dir: string, files: Record<string, string>, mode = 0o644) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    chmodSync(full, mode);
  }
}

// ---------------------------------------------------------------------------------------------
// AC1: the install step, run as GitHub runs it (bash -e), against a hostile head
// ---------------------------------------------------------------------------------------------

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}

function installStep(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  const inHead = (s: Step) =>
    /^(\.\/)?head(\/.*)?$|\/head(\/.*)?$/.test((s["working-directory"] ?? "").trim());
  const steps = (jobs[0] as { steps: Step[] }).steps.filter(
    (s) =>
      inHead(s) &&
      /\bnpm\s+ci\b/.test(s.run ?? "") &&
      !/isolate-locked-tests\.sh/.test(s.run ?? ""),
  );
  expect(steps).toHaveLength(1);
  return (steps[0] as Step).run ?? "";
}

const env = (dir: string) => ({
  PATH: process.env.PATH ?? "",
  HOME: join(dir, "home"),
  SPL_RUNNER_BASE: ROOT,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  // No network: anything npm would fetch from a registry fails at once.
  npm_config_registry: "http://127.0.0.1:9/",
  npm_config_cache: join(dir, "cache"),
  npm_config_update_notifier: "false",
  npm_config_fetch_retries: "0",
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

/** A local git repository whose package has a prepare script that leaves a mark. */
function gitDependency(dir: string): string {
  const repo = join(dir, "dep");
  const mark = join(dir, "prepare-ran");
  write(repo, {
    "package.json": JSON.stringify({
      name: "dep",
      version: "1.0.0",
      scripts: { prepare: `touch '${mark}'` },
    }),
  });
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "dep");
  return `git+file://${repo}#${git(repo, "rev-parse", "HEAD")}`;
}

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const lock = (packages: Record<string, unknown>) =>
  JSON.stringify({ name: "h", version: "1.0.0", lockfileVersion: 3, requires: true, packages });

function runInstall(dir: string, head: string) {
  mkdirSync(join(dir, "home"), { recursive: true });
  const r = spawnSync("bash", ["-e", "-c", installStep()], {
    cwd: head,
    encoding: "utf8",
    env: env(dir),
    timeout: 50_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("S-046 AC1 (strict): the install step runs no program of the head and no git prepare", () => {
  it("does not run the program that a head's .npmrc names as git", () => {
    const dir = temp("spl-s046-sec-");
    const spec = gitDependency(dir);
    const head = join(dir, "head");
    const mark = join(dir, "npmrc-git-ran");
    write(head, { "tools/git": `#!/bin/sh\n: > ${JSON.stringify(mark)}\nexit 1\n` }, 0o755);
    write(head, {
      ".npmrc": `git=${join(head, "tools/git")}\n`,
      "package.json": JSON.stringify({ name: "h", version: "1.0.0", dependencies: { dep: spec } }),
      "package-lock.json": lock({
        "": { name: "h", version: "1.0.0", dependencies: { dep: spec } },
        "node_modules/dep": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/dep/-/dep-1.0.0.tgz",
          integrity: INTEGRITY,
        },
      }),
    });
    const r = runInstall(dir, head);
    expect(existsSync(mark), r.out).toBe(false);
  });

  it("refuses a lockfile with a git entry before npm runs its prepare script", () => {
    const dir = temp("spl-s046-sec-");
    const spec = gitDependency(dir);
    const head = join(dir, "head");
    write(head, {
      "package.json": JSON.stringify({ name: "h", version: "1.0.0", dependencies: { dep: spec } }),
      "package-lock.json": lock({
        "": { name: "h", version: "1.0.0", dependencies: { dep: spec } },
        "node_modules/dep": { version: "1.0.0", resolved: spec },
      }),
    });
    const r = runInstall(dir, head);
    expect(r.code, r.out).not.toBe(0);
    expect(existsSync(join(dir, "prepare-ran")), r.out).toBe(false);
  });

  it("refuses an npm-shrinkwrap.json before npm reads it", () => {
    const dir = temp("spl-s046-sec-");
    const spec = gitDependency(dir);
    const head = join(dir, "head");
    write(head, {
      "package.json": JSON.stringify({ name: "h", version: "1.0.0", dependencies: { dep: spec } }),
      "package-lock.json": lock({ "": { name: "h", version: "1.0.0" } }),
      "npm-shrinkwrap.json": lock({
        "": { name: "h", version: "1.0.0", dependencies: { dep: spec } },
        "node_modules/dep": { version: "1.0.0", resolved: spec },
      }),
    });
    const r = runInstall(dir, head);
    expect(r.code, r.out).not.toBe(0);
    expect(existsSync(join(dir, "prepare-ran")), r.out).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: the workspace folder around head/ and base/ cannot be written
// ---------------------------------------------------------------------------------------------

const LOGGER = (name: string, log: string) =>
  `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> ${JSON.stringify(log)}\n`;

/** Same layout as GitHub's runner, as in S-046.runner-folders-strict. */
function runStubbed() {
  let dir: string;
  try {
    dir = temp("spl-s046-sec-", "/var/tmp");
  } catch {
    dir = temp("spl-s046-sec-");
  }
  const work = join(dir, "work");
  const workspace = join(work, "repo", "repo");
  const head = join(workspace, "head");
  const base = join(workspace, "base");
  const report = join(work, "_temp", "spl-report");
  for (const d of [head, join(head, ".git"), join(work, "_actions"), report]) {
    mkdirSync(d, { recursive: true });
  }
  const log = join(dir, "log");
  writeFileSync(log, "");
  write(base, { "node_modules/.bin/vitest": `${LOGGER("base-vitest", log)}exit 0\n` }, 0o755);
  const bin = join(dir, "bin");
  write(
    bin,
    {
      id: `${LOGGER("id", log)}case "$1" in -u|-g) echo 0;; *) echo uid=0;; esac\n`,
      ip: LOGGER("ip", log),
      mount: LOGGER("mount", log),
      npm: LOGGER("npm", log),
      unshare: `${LOGGER("unshare", log)}while [ "$#" -gt 0 ]; do case "$1" in -*) shift;; *) break;; esac; done\nexec "$@"\n`,
      setpriv: `${LOGGER("setpriv", log)}while [ "$#" -gt 0 ]; do if [ "$1" = -- ]; then shift; break; fi; shift; done\nexec "$@"\n`,
    },
    0o755,
  );
  const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  const home = join(work, "_temp", "spl-home");
  const r = spawnSync("sh", [SCRIPT, "1001", "1002", head, base, report, path, home], {
    encoding: "utf8",
    env: { PATH: path },
    timeout: 60_000,
  });
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, lines, work, workspace };
}

/**
 * Whether `path` is read-only at the drop of privileges: the last mount logged before setpriv
 * whose target is `path` or a folder above it decides. A tmpfs on a folder above the runner's
 * work folder is left out: on GitHub's runner the work folder is not below one, and the script
 * says it stops when it is.
 */
function readOnlyAtDrop(lines: string[], path: string, work: string): boolean {
  const drop = lines.findIndex((l) => /^setpriv\b/.test(l));
  let ro = false;
  for (const line of lines.slice(0, drop < 0 ? lines.length : drop)) {
    if (!/^mount\s/.test(line)) continue;
    const words = line.split(/\s+/);
    const target = words[words.length - 1] ?? "";
    const covers = path === target || path.startsWith(target === "/" ? "/" : `${target}/`);
    if (!covers) continue;
    const tmpfs = words.includes("tmpfs");
    if (tmpfs && work.startsWith(`${target}/`)) continue;
    const opts = words.filter((_w, i) => words[i - 1] === "-o").join(",");
    ro = /(^|,)remount(,|$)/.test(opts) && /(^|,)ro(,|$)/.test(opts);
  }
  return ro;
}

describe("S-046 AC2 (strict): only the head, report, temp and home folders can be written", () => {
  it("leaves the workspace folder that holds head/ and base/ read-only at the drop", () => {
    const r = runStubbed();
    expect(r.code, r.out).toBe(0);
    const shown = r.lines.join("\n");
    expect(readOnlyAtDrop(r.lines, r.workspace, r.work), shown).toBe(true);
    expect(readOnlyAtDrop(r.lines, dirname(r.workspace), r.work), shown).toBe(true);
    expect(readOnlyAtDrop(r.lines, join(r.workspace, "head", "src"), r.work), shown).toBe(false);
  });
});
