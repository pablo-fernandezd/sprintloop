// Strict acceptance tests for S-046 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 2. They assert only what S-046's AC1 already requires: the install step
// outside the isolation runs no npm but `npm ci --ignore-scripts`, and no program or npm setting
// of the head. Locked oracle: do not edit after the commit that adds them.
//
// Mutants they kill, which the locked and committed strict tests let through:
// - the install step also runs `npm run build`, `npm rebuild`, `npx`, `node` or a file of the head
//   (also through a wrapper such as `env` or a command substitution), or passes
//   `--ignore-scripts=false`;
// - the head's `.npmrc` (whose `git=` names a program) is left for npm to read;
// - a committed `node_modules` link is followed (`rm -rf node_modules/`) or left for npm;
// - the lockfile filter is dropped, or lets a git entry, a version 1 lockfile or a shrinkwrap
//   file through.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
const inHead = (s: Step) =>
  /^(\.\/)?head(\/.*)?$|\/head(\/.*)?$/.test((s["working-directory"] ?? "").trim());

function installStep(): Step {
  const steps = uploadJob().filter(
    (s) =>
      typeof s.run === "string" && !isolating(s) && /\bnpm\s+ci\b/.test(s.run ?? "") && inHead(s),
  );
  expect(steps).toHaveLength(1);
  return steps[0] as Step;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046i-")));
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

const SHA = `sha512-${"A".repeat(86)}==`;
const PKG = JSON.stringify({ name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } });
function lock(packages: Record<string, unknown>, version = 3): string {
  return JSON.stringify({
    name: "h",
    version: "1.0.0",
    lockfileVersion: version,
    requires: true,
    packages: { "": { name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } }, ...packages },
  });
}
const REGISTRY_A = {
  "node_modules/a": {
    version: "1.0.0",
    resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz",
    integrity: SHA,
  },
};

// Runs the install step's own script the way GitHub's runner does, in a scratch head, with a
// stub npm that records what it was called with and what the head held at that moment.
function runInstall(files: Record<string, string>, prepare?: (head: string, dir: string) => void) {
  const dir = temp();
  const head = join(dir, "head");
  const bin = join(dir, "bin");
  const log = join(dir, "npm.log");
  mkdirSync(head);
  write(head, files);
  prepare?.(head, dir);
  write(
    bin,
    {
      npm: `#!/bin/sh\nnpmrc=no; nm=no\n{ [ -e .npmrc ] || [ -L .npmrc ]; } && npmrc=yes\n{ [ -e node_modules ] || [ -L node_modules ]; } && nm=yes\nprintf '%s\\n' "npmrc=$npmrc node_modules=$nm npm $*" >> ${JSON.stringify(log)}\n`,
    },
    0o755,
  );
  const r = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", installStep().run ?? ""],
    {
      cwd: head,
      encoding: "utf8",
      env: {
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        HOME: dir,
        SPL_RUNNER_BASE: ROOT,
      },
    },
  );
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status: r.status, calls, dir, head, out: `${r.stdout}${r.stderr}` };
}

describe("S-046 AC1 (strict): the install step runs nothing of the head", () => {
  it("runs no npm but npm ci --ignore-scripts, and no program of the head, in the head checkout", () => {
    const steps = uploadJob().filter((s) => typeof s.run === "string" && !isolating(s));
    const head = steps.filter(inHead);
    expect(head.length).toBeGreaterThan(0);
    for (const s of head) {
      // A command substitution would run a program inside another command's words.
      expect(s.run, s.run).not.toMatch(/\$\(|`|<\(|>\(/);
      const commands = (s.run ?? "")
        .split(/\n|&&|\|\||;|\|/)
        .map((c) => c.trim())
        .filter((c) => c !== "" && !c.startsWith("#"));
      expect(
        commands.filter((c) => /^npm\s+ci\b/.test(c)),
        s.run,
      ).toHaveLength(1);
      for (const c of commands) {
        const argv = c.split(/\s+/);
        const program = argv[0] ?? "";
        if (program === "npm") {
          expect(argv[1], c).toBe("ci");
          expect(argv, c).toContain("--ignore-scripts");
          expect(
            argv.filter((a) => a.startsWith("--ignore-scripts=")),
            c,
          ).toEqual([]);
        }
        // A relative path, an interpreter or npx would run a file of the head checkout.
        expect(program, c).not.toMatch(/\//);
        expect(program, c).not.toMatch(
          /^(\.|source|sh|bash|dash|zsh|node|npx|python3?|perl|ruby|env|eval|exec|xargs|command|nohup|timeout|nice|sudo)$/,
        );
      }
    }
  });

  it("installs a registry-only lockfile with npm ci --ignore-scripts, after the head's .npmrc and node_modules are gone", () => {
    const outside = temp();
    write(outside, { "keep.txt": "keep" });
    const r = runInstall(
      {
        "package.json": PKG,
        "package-lock.json": lock(REGISTRY_A),
        ".npmrc": "git=./evil.sh\n",
        "evil.sh": "#!/bin/sh\nexit 0\n",
      },
      (head) => symlinkSync(outside, join(head, "node_modules")),
    );
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatch(/^npmrc=no node_modules=no npm ci\b/);
    expect(r.calls[0]?.split(" ")).toContain("--ignore-scripts");
    // The link went, not what it pointed to.
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  const GIT = "git+ssh://git@github.com/x/a.git#0123456789abcdef0123456789abcdef01234567";
  // npm fetches a git dependency with git and runs its prepare script, even with --ignore-scripts.
  const refused: Record<string, () => Record<string, string>> = {
    "a git entry in its lockfile": () => ({
      "package-lock.json": lock({
        "node_modules/a": { version: "1.0.0", resolved: GIT, integrity: SHA },
      }),
    }),
    "a version 1 lockfile with a git dependency": () => ({
      "package-lock.json": JSON.stringify({
        name: "h",
        version: "1.0.0",
        lockfileVersion: 1,
        requires: true,
        dependencies: { a: { version: GIT } },
      }),
    }),
    "a shrinkwrap file with a git entry": () => ({
      "package-lock.json": lock(REGISTRY_A),
      "npm-shrinkwrap.json": lock({ "node_modules/a": { version: "1.0.0", resolved: GIT } }),
    }),
  };
  for (const [name, files] of Object.entries(refused)) {
    it(`fails before npm when the head has ${name}`, () => {
      const r = runInstall({ "package.json": PKG, ...files() });
      expect(r.status, r.out).not.toBe(0);
      expect(r.calls).toEqual([]);
    });
  }
});
