// Strict acceptance tests for S-046 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 1. They assert only what S-046's criteria already require. Locked oracle:
// do not edit after the commit that adds them.
//
// Mutants they kill, which the spec commit's tests let through:
// - AC1: another step runs a file of the head through "$GITHUB_WORKSPACE/head/..." or `cd head`.
//   (The reviewer's test of the install step's own commands is held back until the install
//   step changes for round 1's install finding.)
// - AC2: the runner's `_actions` and `_temp` folders are left writable, or looked for in the wrong
//   place (the stubbed run of the spec tests never puts them where GitHub's runner does); the
//   Docker socket is not covered (checked where the test machine has one).
// - AC4: the base's own config is loaded with Vite's default loader, which writes into the
//   read-only base when the base is an ES module package, as this repository is.
// - AC5: titles read from the base commit or the work tree instead of the head commit (a locked
//   file new at the head goes unchecked); `.only`, `.sequential` or `.fails` titles not required.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const SCRIPT = resolve("action/isolate-locked-tests.sh");
const CONFIG = resolve("action/vitest-locked.config.mjs");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(prefix = "spl-s046s-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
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
// AC1
// ---------------------------------------------------------------------------------------------

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}

function uploadJob(): Step[] {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  return (jobs[0] as { steps: Step[] }).steps;
}

const isolating = (s: Step) =>
  /\bsudo\s+-n\s+"?\$SPL_RUNNER_BASE\/action\/isolate-locked-tests\.sh"?/.test(s.run ?? "");

describe("S-046 AC1 (strict): no step but the isolating one runs anything of the head", () => {
  it("names no file of the head checkout in any other step", () => {
    for (const s of uploadJob().filter((x) => typeof x.run === "string" && !isolating(x))) {
      const text = s.run ?? "";
      expect(text).not.toMatch(/(GITHUB_WORKSPACE\}?|github\.workspace\s*\}\})\/head\b/);
      expect(text).not.toMatch(/\bcd\s+["']?(\.\/)?head\b/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: GitHub's layout, <work>/<repo>/<repo>/head with <work>/_actions and <work>/_temp
// ---------------------------------------------------------------------------------------------

function stubs(dir: string): string {
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  const logger = (name: string) =>
    `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> ${JSON.stringify(log)}\n`;
  write(
    bin,
    {
      id: `${logger("id")}case "$1" in -u|-g) echo 0;; *) echo uid=0;; esac\n`,
      ip: logger("ip"),
      mount: logger("mount"),
      unshare: `${logger("unshare")}while [ "$#" -gt 0 ]; do case "$1" in -*) shift;; *) break;; esac; done\nexec "$@"\n`,
      setpriv: `${logger("setpriv")}while [ "$#" -gt 0 ]; do if [ "$1" = -- ]; then shift; break; fi; shift; done\nexec "$@"\n`,
      npm: logger("npm"),
    },
    0o755,
  );
  return bin;
}

function runOnRunnerLayout() {
  const dir = temp();
  const work = join(dir, "work");
  const head = join(work, "repo", "repo", "head");
  const base = join(work, "repo", "repo", "base");
  const actions = join(work, "_actions");
  const runnerTemp = join(work, "_temp");
  const report = join(runnerTemp, "spl-report");
  for (const d of [head, actions, report]) mkdirSync(d, { recursive: true });
  write(base, { "node_modules/.bin/vitest": "#!/bin/sh\nexit 0\n" }, 0o755);
  writeFileSync(join(dir, "log"), "");
  const bin = stubs(dir);
  const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  const r = spawnSync("sh", [SCRIPT, "1001", "1002", head, base, report, path, join(dir, "home")], {
    encoding: "utf8",
    env: { PATH: path },
    timeout: 60_000,
  });
  const log = readFileSync(join(dir, "log"), "utf8").split("\n").filter(Boolean);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, log, actions, runnerTemp, report };
}

const at = (log: string[], test: (line: string) => boolean) => log.findIndex(test);
const readOnly = (dir: string) => (line: string) =>
  /^mount\b.*\bremount\b.*\bro\b/.test(line) && line.endsWith(` ${dir}`);

describe("S-046 AC2 (strict): the runner's folders on GitHub's layout", () => {
  it("makes the runner's _actions and _temp read-only before the drop, and the report folder writable after", () => {
    const r = runOnRunnerLayout();
    expect(r.code, r.out).toBe(0);
    const drop = at(r.log, (l) => /^setpriv\b/.test(l));
    const start = at(r.log, (l) => /^unshare\b/.test(l));
    for (const dir of [r.actions, r.runnerTemp]) {
      const i = at(r.log, readOnly(dir));
      expect(i, `${dir}\n${r.log.join("\n")}`).toBeGreaterThan(start);
      expect(i).toBeLessThan(drop);
    }
    const lastRo = r.log.reduce((last, l, i) => (/^mount\b.*\bro\b/.test(l) ? i : last), -1);
    const rw = r.log.findIndex(
      (l, i) => i > lastRo && /^mount\b.*\brw\b/.test(l) && l.endsWith(` ${r.report}`),
    );
    expect(rw, r.log.join("\n")).toBeGreaterThan(lastRo);
    expect(rw).toBeLessThan(drop);
  });

  it("covers each Docker socket this machine has with /dev/null before the drop", () => {
    const r = runOnRunnerLayout();
    const drop = at(r.log, (l) => /^setpriv\b/.test(l));
    for (const sock of ["/var/run/docker.sock", "/run/docker.sock"]) {
      let isSocket = false;
      try {
        isSocket = lstatSync(sock).isSocket();
      } catch {}
      if (!isSocket) continue;
      const i = at(
        r.log,
        (l) => /^mount\b.*--bind\b.*\/dev\/null\b/.test(l) && l.endsWith(` ${sock}`),
      );
      expect(i, sock).toBeGreaterThan(-1);
      expect(i).toBeLessThan(drop);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC4: a base that is an ES module package, like this repository
// ---------------------------------------------------------------------------------------------

describe("S-046 AC4 (strict): the config loads with the base read-only", () => {
  it("runs a head test from a read-only base whose package is an ES module, writing nothing there", () => {
    const dir = temp();
    const base = join(dir, "base");
    write(base, {
      "action/vitest-locked.config.mjs": readFileSync(CONFIG, "utf8"),
      "package.json": '{ "name": "base", "private": true, "type": "module" }\n',
      "vitest.config.ts":
        'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
    });
    const modules = join(base, "node_modules");
    mkdirSync(join(modules, ".bin"), { recursive: true });
    for (const name of readdirSync(join(ROOT, "node_modules"))) {
      if (!name.startsWith(".")) symlinkSync(join(ROOT, "node_modules", name), join(modules, name));
    }
    symlinkSync(join(ROOT, "node_modules/.bin/vitest"), join(modules, ".bin/vitest"));
    for (const d of [join(modules, ".bin"), modules, join(base, "action"), base])
      chmodSync(d, 0o555);
    const head = join(dir, "head");
    const report = join(dir, "report");
    mkdirSync(report);
    write(head, {
      "tests/acceptance/S-947.fixture.test.ts":
        'import { expect, it } from "vitest";\n\nit("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n',
    });
    const bin = stubs(dir);
    rmSync(join(bin, "npm"));
    writeFileSync(join(dir, "log"), "");
    const path = `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;
    const r = spawnSync(
      "sh",
      [SCRIPT, "1001", "1002", head, base, report, path, join(dir, "home")],
      {
        encoding: "utf8",
        env: { PATH: path },
        timeout: 120_000,
      },
    );
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const json = JSON.parse(readFileSync(join(report, "report.json"), "utf8")) as {
      testResults: { name: string; status: string }[];
    };
    expect(json.testResults.map((f) => f.status)).toEqual(["passed"]);
    expect(readdirSync(modules).filter((n) => n.startsWith("."))).toEqual([".bin"]);
    expect(readdirSync(base).sort()).toEqual([
      "action",
      "node_modules",
      "package.json",
      "vitest.config.ts",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC5
// ---------------------------------------------------------------------------------------------

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const WORKFLOW = [
  "version: 1",
  "states:",
  "  - id: in_progress",
  "transitions: []",
  "gates: {}",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  '    - "tests/fixtures/locked/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

const OLD = "tests/acceptance/S-961.old.test.ts";
const NEW = "tests/acceptance/S-962.new.test.ts";
const OLD_SOURCE = [
  'import { it, test } from "vitest";',
  "",
  'it("amber", () => {});',
  'it.only("jade", () => {});',
  'it.sequential("onyx", () => {});',
  'test.fails("pearl", () => {});',
  "",
].join("\n");
const OLD_TITLES = ["amber", "jade", "onyx", "pearl"];

/** A base commit with OLD; the head commit adds NEW, whose one literal title is "violet". */
function repo(): { dir: string; base: string } {
  const dir = temp("spl-s046s-repo-");
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    "vitest.config.ts":
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
    [OLD]: OLD_SOURCE,
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  const base = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, { [NEW]: 'import { it } from "vitest";\n\nit("violet", () => {});\n' });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test: head");
  return { dir, base };
}

function judge(dir: string, base: string, files: Record<string, string[]>) {
  const report = {
    testResults: Object.entries(files).map(([path, titles]) => ({
      name: join(dir, path),
      status: "passed",
      assertionResults: titles.map((title) => ({ ancestorTitles: [], title, status: "passed" })),
    })),
  };
  const file = join(temp("spl-s046s-report-"), "report.json");
  writeFileSync(file, JSON.stringify(report));
  const r = spawnSync(
    process.execPath,
    [CLI, "check", "tests", "--report", file, "--base", base, "--dir", dir],
    { encoding: "utf8", env: GIT_ENV, timeout: 60_000 },
  );
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("S-046 AC5 (strict): the literal titles of the head commit's locked files", () => {
  it("passes when every literal title of both files passed", () => {
    const { dir, base } = repo();
    const r = judge(dir, base, { [OLD]: OLD_TITLES, [NEW]: ["violet"] });
    expect(r.code, r.out).toBe(0);
  });

  it("requires the literal titles of a locked file that is new at the head commit", () => {
    const { dir, base } = repo();
    const r = judge(dir, base, { [OLD]: OLD_TITLES, [NEW]: ["indigo"] });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('"violet"');
  });

  it("requires the titles of .only, .sequential and .fails calls", () => {
    const { dir, base } = repo();
    for (const title of OLD_TITLES) {
      const others = OLD_TITLES.filter((t) => t !== title);
      const r = judge(dir, base, { [OLD]: [...others, "filler"], [NEW]: ["violet"] });
      expect(r.code, title).toBe(1);
      expect(r.out, title).toContain(JSON.stringify(title));
    }
  });

  it("reads the titles from the head commit, not from the work tree", () => {
    const { dir, base } = repo();
    writeFileSync(join(dir, OLD), 'import { it } from "vitest";\n\nit("amber", () => {});\n');
    writeFileSync(join(dir, NEW), "// emptied in the work tree\n");
    expect(existsSync(join(dir, NEW))).toBe(true);
    const r = judge(dir, base, { [OLD]: ["amber", "filler"], [NEW]: ["filler"] });
    expect(r.code, r.out).toBe(1);
    for (const t of ["jade", "onyx", "pearl", "violet"]) expect(r.out).toContain(JSON.stringify(t));
  });
});
