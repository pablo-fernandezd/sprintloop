// Acceptance tests for S-046: run the head's tests where they cannot reach the network, sudo,
// Docker or the report's judge. Locked oracle: do not edit after the spec commit.
//
// AC1 parses `.github/workflows/ci.yml`.
// AC2 and AC3 run `action/isolate-locked-tests.sh` with stubs on PATH for the programs that need
// root (`id`, `unshare`, `ip`, `mount`, `setpriv`): each logs its argv to one shared log, and
// `unshare` and `setpriv` then run the command they were given, so the order of the steps and the
// flags are checked, not the kernel's namespaces. `npm` is a stub that logs; the base's Vitest is
// a stub that logs its argv, working folder and environment and exits with a chosen status. The
// live behaviour (no network, no sudo, no Docker, no process left) was probed on GitHub's runner
// and is in the story's Notes; a test that needs root and namespaces could not run inside the
// isolated job itself, where every locked test must run.
// AC4 runs the script with the same stubs but the real `npm` and the real Vitest, from a base
// folder that cannot be written, on a head whose own `vitest` package throws.
// AC5 runs `spl check tests` on temp git repositories (git config isolated) and reports written
// by the tests.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function temp(prefix = "spl-s046-"): string {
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
// AC1: the workflow
// ---------------------------------------------------------------------------------------------

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  "working-directory"?: string;
  "timeout-minutes"?: number;
  env?: Record<string, string>;
}
interface Job {
  steps: Step[];
  "timeout-minutes"?: number;
}

function testJob(): Job {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, Job>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  return jobs[0] as Job;
}

/** A GitHub expression spelled so that no linter takes it for a template placeholder. */
const gh = (e: string) => `$${"{{"} ${e} }}`;

const runs = (job: Job) => job.steps.filter((s) => typeof s.run === "string");
const isolating = (s: Step) =>
  /\bsudo\s+-n\s+"?\$SPL_RUNNER_BASE\/action\/isolate-locked-tests\.sh"?/.test(s.run ?? "");

describe("S-046 AC1: one step runs the head's code, through the base's isolation script", () => {
  it("installs the head with npm ci --ignore-scripts in the head checkout", () => {
    const job = testJob();
    const installs = runs(job).filter(
      (s) => /\bnpm\s+ci\b/.test(s.run ?? "") && s["working-directory"] === "head",
    );
    expect(installs).toHaveLength(1);
    expect(installs[0]?.run).toMatch(/--ignore-scripts\b/);
  });

  it("has exactly one step that runs the base's isolation script with sudo -n, and SPL_RUNNER_BASE is the base checkout", () => {
    const job = testJob();
    const steps = runs(job).filter(isolating);
    expect(steps).toHaveLength(1);
    const step = steps[0] as Step;
    expect(step.env?.SPL_RUNNER_BASE).toBe(`${gh("github.workspace")}/base`);
    expect(step.env?.SPL_REPORT).toBeUndefined();
    // The report folder it is given is the one whose report.json is uploaded.
    const upload = job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@")) as Step & {
      with: { path: string };
    };
    expect(upload.with.path).toBe(`${gh("runner.temp")}/spl-report/report.json`);
    expect(`${step.run}\n${JSON.stringify(step.env)}`).toContain(`${gh("runner.temp")}/spl-report`);
  });

  it("runs no npm (other than the two ci --ignore-scripts), node, npx, Vitest or head file in any other step", () => {
    const job = testJob();
    for (const s of runs(job).filter((x) => !isolating(x))) {
      const text = s.run ?? "";
      const npm = text.match(/\bnpm\s+\S+[^\n]*/g) ?? [];
      for (const call of npm) expect(call, s.name).toMatch(/^npm\s+ci\b.*--ignore-scripts\b/);
      expect(text, s.name).not.toMatch(/\b(node|npx|vitest)\b(?!_)/);
      expect(text, s.name).not.toMatch(/(^|[\s"'])(\.\/)?head\/|node_modules\/\.bin/);
      expect(s["working-directory"] === "head" && npm.length === 0, s.name).toBe(false);
    }
  });

  it("keeps the head steps' timeouts, added up, below the job's", () => {
    const job = testJob();
    const head = runs(job).filter((s) => isolating(s) || s["working-directory"] === "head");
    const total = head.reduce(
      (sum, s) => sum + (s["timeout-minutes"] ?? Number.POSITIVE_INFINITY),
      0,
    );
    expect(total).toBeLessThan(job["timeout-minutes"] ?? 360);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2, AC3: the isolation script, with stubs for the programs that need root
// ---------------------------------------------------------------------------------------------

interface Stubbed {
  code: number | null;
  out: string;
  log: string[];
  head: string;
  base: string;
  report: string;
  /** The environment the base's Vitest saw, one VAR=value per line. */
  env: string[];
}

/** A shell script head that logs its argv to `log`; the path is written in, since some run under env -i. */
const LOGGER = (name: string, log: string) =>
  `#!/bin/sh\nSPL_S046_LOG=${JSON.stringify(log)}\nprintf '%s\\n' "${name} $*" >> "$SPL_S046_LOG"\n`;

/** PATH stubs: `id`, `ip`, `mount` log; `unshare` and `setpriv` log and run their command. */
function stubs(dir: string, uid: string): string {
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  write(
    bin,
    {
      id: `${LOGGER("id", log)}case "$1" in -u) echo ${uid};; -g) echo ${uid};; *) echo "uid=${uid}";; esac\n`,
      ip: LOGGER("ip", log),
      mount: LOGGER("mount", log),
      // unshare [options] <command...>: the command starts at the first word without a dash.
      unshare: `${LOGGER("unshare", log)}while [ "$#" -gt 0 ]; do case "$1" in -*) shift;; *) break;; esac; done\nexec "$@"\n`,
      // setpriv [options] -- <command...>
      setpriv: `${LOGGER("setpriv", log)}while [ "$#" -gt 0 ]; do if [ "$1" = -- ]; then shift; break; fi; shift; done\nexec "$@"\n`,
      npm: `${LOGGER("npm", log)}printf 'npm-cwd %s\\n' "$PWD" >> "$SPL_S046_LOG"\n`,
    },
    0o755,
  );
  return bin;
}

interface StubOptions {
  uid?: string;
  vitestExit?: number;
  env?: Record<string, string>;
}

function runStubbed(options: StubOptions = {}): Stubbed {
  const dir = temp();
  const head = join(dir, "work", "head");
  const base = join(dir, "work", "base");
  const report = join(dir, "work", "_temp", "spl-report");
  const log = join(dir, "log");
  mkdirSync(head, { recursive: true });
  mkdirSync(report, { recursive: true });
  writeFileSync(log, "");
  const envFile = join(dir, "vitest-env");
  // The base's Vitest: logs, records its environment, writes a report, exits as told.
  write(
    base,
    {
      "node_modules/.bin/vitest": [
        "#!/bin/sh",
        `SPL_S046_LOG=${JSON.stringify(log)}`,
        'printf \'%s\\n\' "base-vitest $*" >> "$SPL_S046_LOG"',
        'printf \'%s\\n\' "base-vitest-cwd $PWD" >> "$SPL_S046_LOG"',
        `env > ${JSON.stringify(envFile)}`,
        'for a in "$@"; do case "$a" in --outputFile.json=*) printf "{}" > "$' +
          '{a#--outputFile.json=}";; esac; done',
        `exit ${options.vitestExit ?? 0}`,
        "",
      ].join("\n"),
    },
    0o755,
  );
  // A head Vitest that must never run.
  write(
    head,
    {
      "node_modules/.bin/vitest": `#!/bin/sh\nprintf '%s\\n' "head-vitest" >> ${JSON.stringify(log)}\n`,
    },
    0o755,
  );
  const bin = stubs(dir, options.uid ?? "0");
  const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  const r = spawnSync("sh", [SCRIPT, "1001", "1002", head, base, report, path, join(dir, "home")], {
    encoding: "utf8",
    env: { PATH: path, SPL_S046_LOG: log, ...(options.env ?? {}) },
    timeout: 60_000,
  });
  return {
    code: r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    log: readFileSync(log, "utf8").split("\n").filter(Boolean),
    head,
    base,
    report,
    env: existsSync(envFile) ? readFileSync(envFile, "utf8").split("\n") : [],
  };
}

const index = (log: string[], re: RegExp) => log.findIndex((line) => re.test(line));
const words = (line: string | undefined) => (line ?? "").split(/\s+/);

describe("S-046 AC2: the script refuses to run as another user than root", () => {
  it("fails before any namespace or command when it is not root, and says why", () => {
    const r = runStubbed({ uid: "1000" });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/root/);
    for (const prog of ["unshare", "setpriv", "npm", "base-vitest", "head-vitest", "mount", "ip"]) {
      expect(index(r.log, new RegExp(`^${prog}\\b`)), prog).toBe(-1);
    }
  });

  it("fails before any namespace when a folder it is given is missing or a link", () => {
    const r = runStubbed();
    expect(r.code).toBe(0);
    const dir = temp();
    const bin = stubs(dir, "0");
    const log = join(dir, "log");
    writeFileSync(log, "");
    const linked = join(dir, "linked");
    symlinkSync(r.head, linked);
    for (const args of [
      [join(dir, "nowhere"), r.base, r.report],
      [linked, r.base, r.report],
      [r.head, r.base, join(dir, "nowhere")],
    ]) {
      const x = spawnSync("sh", [SCRIPT, "1001", "1002", ...args, bin, dir], {
        encoding: "utf8",
        env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, SPL_S046_LOG: log },
      });
      expect(x.status, args.join(" ")).not.toBe(0);
    }
    expect(readFileSync(log, "utf8")).not.toMatch(/^(unshare|setpriv|npm)\b/m);
  });
});

describe("S-046 AC2: the head's code runs in new namespaces, as the user, without privileges", () => {
  it("enters new network, PID and mount namespaces that die with it", () => {
    const r = runStubbed();
    expect(r.code, r.out).toBe(0);
    const at = index(r.log, /^unshare\b/);
    expect(at, r.log.join("\n")).toBeGreaterThanOrEqual(0);
    const flags = words(r.log[at]);
    for (const flag of ["--net", "--pid", "--mount", "--fork", "--kill-child", "--mount-proc"]) {
      expect(flags, flag).toContain(flag);
    }
  });

  it("brings loopback up inside the namespaces, before dropping privileges", () => {
    const r = runStubbed();
    const up = index(r.log, /^ip\s+link\s+set\s+lo\s+up\b/);
    expect(up).toBeGreaterThan(index(r.log, /^unshare\b/));
    expect(up).toBeLessThan(index(r.log, /^setpriv\b/));
  });

  it("drops to the given user and group with no groups, no capabilities and no new privileges", () => {
    const r = runStubbed();
    const flags = words(r.log[index(r.log, /^setpriv\b/)]);
    for (const flag of [
      "--reuid=1001",
      "--regid=1002",
      "--clear-groups",
      "--no-new-privs",
      "--inh-caps=-all",
      "--bounding-set=-all",
    ]) {
      expect(flags, flag).toContain(flag);
    }
    // Every program of the head runs after the drop.
    const drop = index(r.log, /^setpriv\b/);
    expect(index(r.log, /^npm\b/)).toBeGreaterThan(drop);
    expect(index(r.log, /^base-vitest\b/)).toBeGreaterThan(drop);
  });

  it("makes the base read-only and keeps the report folder writable, all before the drop", () => {
    const r = runStubbed();
    const drop = index(r.log, /^setpriv\b/);
    const ro = index(
      r.log,
      new RegExp(
        `^mount\\b.*\\bremount\\b.*\\bro\\b.*\\s${r.base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
      ),
    );
    expect(ro, r.log.join("\n")).toBeGreaterThan(index(r.log, /^unshare\b/));
    expect(ro).toBeLessThan(drop);
    // The report folder is bound after every read-only mount, so a read-only parent cannot hide it.
    const lastRo = r.log.reduce((last, line, i) => (/^mount\b.*\bro\b/.test(line) ? i : last), -1);
    const out = r.log.findIndex(
      (line, i) => i > lastRo && /^mount\b.*--bind\b/.test(line) && line.endsWith(` ${r.report}`),
    );
    expect(out, r.log.join("\n")).toBeGreaterThan(lastRo);
    expect(out).toBeLessThan(drop);
    // The report folder itself is never made read-only.
    expect(r.log.filter((l) => /^mount\b.*\bro\b/.test(l) && l.endsWith(` ${r.report}`))).toEqual(
      [],
    );
  });

  it("covers the Docker socket and the runner's actions and temp folders", () => {
    const text = readFileSync(SCRIPT, "utf8");
    expect(text).toMatch(/docker\.sock/);
    expect(text).toMatch(/\/dev\/null/);
    expect(text).toMatch(/_actions/);
    expect(text).toMatch(/_temp/);
  });
});

describe("S-046 AC3: the head's install scripts, build and the base's Vitest, in that order", () => {
  it("runs npm rebuild, then npm run build --if-present, then the base's Vitest, in the head", () => {
    const r = runStubbed();
    const rebuild = index(r.log, /^npm rebuild\b/);
    const build = index(r.log, /^npm run build\b.*--if-present\b/);
    const vitest = index(r.log, /^base-vitest\b/);
    expect(rebuild, r.log.join("\n")).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThan(rebuild);
    expect(vitest).toBeGreaterThan(build);
    expect(r.log).not.toContain("head-vitest");
    for (const line of r.log.filter(
      (l) => l.startsWith("npm-cwd ") || l.startsWith("base-vitest-cwd "),
    )) {
      expect(line.split(" ").slice(1).join(" "), line).toBe(r.head);
    }
  });

  it("gives Vitest the base's runner file and writes the report into the report folder", () => {
    const r = runStubbed();
    const argv = words(r.log[index(r.log, /^base-vitest\s/)]);
    expect(argv).toContain("run");
    const config = argv.indexOf("--config");
    expect(config).toBeGreaterThan(0);
    expect(argv[config + 1]).toBe(join(r.base, "action/vitest-locked.config.mjs"));
    expect(argv).toContain(`--outputFile.json=${join(r.report, "report.json")}`);
    expect(existsSync(join(r.report, "report.json"))).toBe(true);
  });

  it("exits with Vitest's status, whether it passed or failed", () => {
    expect(runStubbed({ vitestExit: 0 }).code).toBe(0);
    expect(runStubbed({ vitestExit: 3 }).code).toBe(3);
    expect(runStubbed({ vitestExit: 1 }).code).toBe(1);
  });

  it("hands the tests no SPL_REPORT, token or ACTIONS_ variable, and the base as SPL_RUNNER_BASE", () => {
    const r = runStubbed({
      env: {
        SPL_REPORT: "/tmp/forged.json",
        GITHUB_TOKEN: "ghs_fixture",
        ACTIONS_RUNTIME_TOKEN: "fixture",
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.invalid",
        GITHUB_ENV: "/tmp/env",
      },
    });
    expect(r.env.length, r.out).toBeGreaterThan(0);
    const names = r.env.map((line) => line.split("=")[0]);
    expect(names).not.toContain("SPL_REPORT");
    expect(names).not.toContain("GITHUB_TOKEN");
    expect(names).not.toContain("GITHUB_ENV");
    expect(names.filter((n) => n?.startsWith("ACTIONS_"))).toEqual([]);
    expect(r.env).toContain(`SPL_RUNNER_BASE=${r.base}`);
  });
});

// ---------------------------------------------------------------------------------------------
// AC4: the base's Vitest, its config and the `vitest` the head's tests import
// ---------------------------------------------------------------------------------------------

/** A base folder whose node_modules links each of this repository's packages, then read-only. */
function readOnlyBase(dir: string): string {
  const base = join(dir, "base");
  mkdirSync(join(base, "action"), { recursive: true });
  writeFileSync(join(base, "action/vitest-locked.config.mjs"), readFileSync(CONFIG));
  writeFileSync(
    join(base, "vitest.config.ts"),
    'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
  );
  const modules = join(base, "node_modules");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  for (const name of readdirSync(join(ROOT, "node_modules"))) {
    if (name === ".bin" || name.startsWith(".")) continue;
    symlinkSync(join(ROOT, "node_modules", name), join(modules, name));
  }
  symlinkSync(join(ROOT, "node_modules/.bin/vitest"), join(modules, ".bin/vitest"));
  for (const d of [join(modules, ".bin"), modules, join(base, "action"), base]) chmodSync(d, 0o555);
  return base;
}

function runReal(testBody: string) {
  const dir = temp();
  const base = readOnlyBase(dir);
  const head = join(dir, "head");
  const report = join(dir, "report");
  mkdirSync(report);
  write(head, {
    "tests/acceptance/S-946.fixture.test.ts": [
      'import { expect, it } from "vitest";',
      "",
      testBody,
      "",
    ].join("\n"),
    // The head's own `vitest` package: loading it is the failure.
    "node_modules/vitest/package.json": JSON.stringify({
      name: "vitest",
      version: "0.0.0",
      type: "module",
      exports: { ".": "./index.js" },
    }),
    "node_modules/vitest/index.js": 'throw new Error("the head\'s vitest was loaded");\n',
  });
  const log = join(dir, "log");
  writeFileSync(log, "");
  const bin = stubs(dir, "0");
  const path = `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;
  // The real npm: the stub is removed so that the head's rebuild and build really run (and find
  // nothing to do).
  rmSync(join(bin, "npm"));
  const r = spawnSync("sh", [SCRIPT, "1001", "1002", head, base, report, path, join(dir, "home")], {
    encoding: "utf8",
    env: { PATH: path, SPL_S046_LOG: log },
    timeout: 120_000,
  });
  const file = join(report, "report.json");
  return {
    code: r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    report: existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as {
          testResults: {
            name: string;
            status: string;
            assertionResults: { title: string; status: string }[];
          }[];
        })
      : undefined,
    base,
  };
}

describe("S-046 AC4: the head's tests run on the base's Vitest, from a read-only base", () => {
  it("passes a head test that imports vitest, though the head's own vitest package throws", () => {
    const r = runReal('it("adds two and two", () => {\n  expect(2 + 2).toBe(4);\n});');
    expect(r.code, r.out).toBe(0);
    const file = r.report?.testResults.find((f) => f.name.endsWith("S-946.fixture.test.ts"));
    expect(file?.status, r.out).toBe("passed");
    expect(file?.assertionResults.map((a) => [a.title, a.status])).toEqual([
      ["adds two and two", "passed"],
    ]);
    expect(r.out).not.toMatch(/the head's vitest was loaded/);
  });

  it("still reports a failing head test as failed", () => {
    const r = runReal('it("adds two and three", () => {\n  expect(2 + 3).toBe(4);\n});');
    expect(r.code).not.toBe(0);
    const file = r.report?.testResults.find((f) => f.name.endsWith("S-946.fixture.test.ts"));
    expect(
      file?.assertionResults.map((a) => [a.title, a.status]),
      r.out,
    ).toEqual([["adds two and three", "failed"]]);
  });

  it("writes nothing into the base", () => {
    const r = runReal('it("is quiet", () => {\n  expect(1).toBe(1);\n});');
    expect(r.code, r.out).toBe(0);
    expect(readdirSync(join(r.base, "node_modules")).filter((n) => n.startsWith("."))).toEqual([
      ".bin",
    ]);
    expect(readdirSync(r.base).sort()).toEqual(["action", "node_modules", "vitest.config.ts"]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC5: spl check tests requires the literal titles of the locked files
// ---------------------------------------------------------------------------------------------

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

const RED = "tests/acceptance/S-951.red.test.ts";
const BLUE = "tests/acceptance/S-952.blue.test.ts";

/** A locked file with literal titles, titles that are not literal, and titles inside strings. */
const RED_SOURCE = [
  'import { describe, expect, it, test } from "vitest";',
  "",
  '// it("commented out", () => {});',
  "/* test('block comment', () => {}); */",
  'const embedded = `it("inside a template", () => {})`;',
  "const quoted = 'test(\"inside a string\", () => {})';",
  'describe("outer", () => {',
  '  it("crimson", () => expect(embedded + quoted).toBeTruthy());',
  "  test('scarlet', () => {});",
  '  it.concurrent("ruby", async () => {});',
  '  it("say \\"hi\\"", () => {});',
  "  for (const n of [1, 2]) it(`dynamic $" + "{n}`, () => {});",
  '  it.each([1, 2])("each %s", () => {});',
  '  it.skip("skipped literal", () => {});',
  '  it.todo("todo literal");',
  '  it("prefix " + "suffix", () => {});',
  "});",
  'describe("again", () => {',
  '  it("crimson", () => {});',
  "});",
  "",
].join("\n");

const LITERALS = ["crimson", "scarlet", "ruby", 'say "hi"'];

function repoAC5(): { dir: string; base: string } {
  const dir = temp("spl-s046-repo-");
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    "vitest.config.ts":
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
    [RED]: RED_SOURCE,
    [BLUE]: "// blue: no literal titles\n",
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  const base = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, { "src/code.ts": "export const code = 1;\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: head");
  return { dir, base };
}

type Result = [ancestor: string, title: string, status?: string];

function reportOf(dir: string, red: Result[], blue: Result[] = [["", "azure"]]) {
  const file = (path: string, tests: Result[]) => ({
    name: join(dir, path),
    status: tests.every((t) => (t[2] ?? "passed") === "passed") ? "passed" : "failed",
    assertionResults: tests.map(([ancestor, title, status]) => ({
      ancestorTitles: ancestor === "" ? [] : [ancestor],
      title,
      fullName: `${ancestor} ${title}`.trim(),
      status: status ?? "passed",
    })),
  });
  return { testResults: [file(RED, red), file(BLUE, blue)] };
}

/** Everything the real run of RED would report as passed. */
const FULL: Result[] = [
  ["outer", "crimson"],
  ["outer", "scarlet"],
  ["outer", "ruby"],
  ["outer", 'say "hi"'],
  ["outer", "dynamic 1"],
  ["outer", "dynamic 2"],
  ["outer", "each 1"],
  ["outer", "each 2"],
  ["outer", "prefix suffix"],
  ["again", "crimson"],
];

function judge(dir: string, base: string, r: unknown) {
  const file = join(temp("spl-s046-report-"), "report.json");
  writeFileSync(file, JSON.stringify(r));
  const x = spawnSync(
    process.execPath,
    [CLI, "check", "tests", "--report", file, "--base", base, "--dir", dir],
    {
      encoding: "utf8",
      env: GIT_ENV,
      timeout: 60_000,
    },
  );
  return { code: x.status, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
}

describe("S-046 AC5: spl check tests requires each literal title of a locked file", () => {
  it("passes a report with every literal title passed, whatever the dynamic titles are", () => {
    const { dir, base } = repoAC5();
    expect(judge(dir, base, reportOf(dir, FULL)).code).toBe(0);
    // Dynamic titles and the skipped/todo literals are not required.
    const literalOnly = FULL.filter(([, t]) => LITERALS.includes(t));
    const r = judge(dir, base, reportOf(dir, literalOnly));
    expect(r.code, r.out).toBe(0);
  });

  it("fails, naming it, when one literal title is missing, for each of them", () => {
    const { dir, base } = repoAC5();
    for (const title of LITERALS) {
      const r = judge(
        dir,
        base,
        reportOf(
          dir,
          FULL.filter(([, t]) => t !== title),
        ),
      );
      expect(r.code, title).toBe(1);
      expect(r.out, title).toContain(JSON.stringify(title));
      expect(r.out, title).toContain(RED);
      for (const other of LITERALS.filter((t) => t !== title && t !== "crimson")) {
        expect(
          r.out.split("\n").filter((l) => l.includes(JSON.stringify(other))),
          other,
        ).toEqual([]);
      }
    }
  });

  it("fails when a literal title appears only in another file of the report", () => {
    const { dir, base } = repoAC5();
    const red = FULL.filter(([, t]) => t !== "scarlet");
    const r = judge(
      dir,
      base,
      reportOf(dir, red, [
        ["", "azure"],
        ["outer", "scarlet"],
      ]),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('"scarlet"');
  });

  it("fails when a title written twice passed only once", () => {
    const { dir, base } = repoAC5();
    const once = FULL.filter(([a, t]) => !(a === "again" && t === "crimson"));
    // Padded to the same number of passed tests by a title the file does not have.
    const r = judge(dir, base, reportOf(dir, [...once, ["again", "invented"]]));
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('"crimson"');
  });

  it("does not require titles that sit in comments, strings or templates", () => {
    const { dir, base } = repoAC5();
    const r = judge(dir, base, reportOf(dir, FULL));
    expect(r.code, r.out).toBe(0);
    for (const t of ["commented out", "block comment", "inside a template", "inside a string"]) {
      expect(r.out).not.toContain(t);
    }
  });

  it("fails a forged report with one passed test per locked file", () => {
    const { dir, base } = repoAC5();
    const r = judge(dir, base, reportOf(dir, [["", "forged"]]));
    expect(r.code).toBe(1);
    for (const t of LITERALS) expect(r.out).toContain(JSON.stringify(t));
  });
});
