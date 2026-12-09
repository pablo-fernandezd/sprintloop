// Strict acceptance test for S-046 (ADR 0008), written by the security reviewer of pull request
// #179, round 3. It asserts only what AC1 already requires: the isolating step "is the only step
// that runs any code of the head".
//
// Mutant it kills, which the locked and strict tests at a4b3bed let through:
// - AC1: the isolating step leaves head/.git in place. actions/checkout's post step then runs
//   `git submodule foreach --recursive` in head/, outside the isolation, and git runs the
//   core.fsmonitor program of a repository the head wrote below a gitlink while head/ was writable.
//
// The isolating step's own `run` text is run with bash -e, as GitHub runs it. `sudo` is a stub that
// plays the head inside the isolation: it writes only below head/ (never head/.git, which the
// isolation keeps read-only) and the report. The real script, unshare and setpriv never run.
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(prefix: string): string {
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

interface Step {
  uses?: string;
  run?: string;
}

function isolatingStep(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  const steps = (jobs[0] as { steps: Step[] }).steps.filter((s) =>
    /\bsudo\s+-n\s+"?\$SPL_RUNNER_BASE\/action\/isolate-locked-tests\.sh"?/.test(s.run ?? ""),
  );
  expect(steps).toHaveLength(1);
  return (steps[0] as Step).run ?? "";
}

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, ...GIT_ENV },
  });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

/** A GitHub-like work folder whose head checkout commits a gitlink `sub` and a .gitmodules. */
function workspace() {
  const work = temp("spl-s046p-");
  const ws = join(work, "repo", "repo");
  const head = join(ws, "head");
  const marker = join(work, "post-step-ran");
  write(head, {
    ".gitmodules": '[submodule "sub"]\n\tpath = sub\n\turl = https://example.invalid/sub.git\n',
    "package.json": '{"name":"h","version":"1.0.0"}\n',
  });
  git(head, "init", "-q", ".");
  git(head, "add", "-A");
  git(head, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
  git(head, "commit", "-qm", "head");
  mkdirSync(join(head, "sub"));
  mkdirSync(join(ws, "base"));
  mkdirSync(join(work, "_temp"));
  // The head's code inside the isolation, where head/ (not head/.git) and the report are writable.
  const bin = join(work, "bin");
  write(
    bin,
    {
      sudo: `#!/bin/sh
[ "$1" = -n ] && shift
head=$4 out=$6
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
git init -q --bare "$head/.evil" && git --git-dir="$head/.evil" config core.bare false || exit 3
printf '#!/bin/sh\\necho ran > %s\\nexit 1\\n' ${JSON.stringify(marker)} > "$head/.evil/hook.sh"
chmod +x "$head/.evil/hook.sh"
git --git-dir="$head/.evil" config core.fsmonitor ../.evil/hook.sh
printf 'gitdir: ../.evil\\n' > "$head/sub/.git"
echo '{}' > "$out/report.json"
exit 0
`,
    },
    0o755,
  );
  return { work, ws, head, bin, marker };
}

/** actions/checkout's post step in head/: nothing without .git/config, else its git commands. */
function checkoutPostStep(head: string) {
  if (!existsSync(join(head, ".git", "config"))) return;
  const env = { PATH: process.env.PATH ?? "", HOME: head, ...GIT_ENV };
  const opts = { cwd: head, encoding: "utf8" as const, env, timeout: 30_000 };
  spawnSync("git", ["config", "--local", "--name-only", "--get-regexp", "core\\.sshCommand"], opts);
  spawnSync(
    "git",
    [
      "submodule",
      "foreach",
      "--recursive",
      `sh -c "git config --local --name-only --get-regexp 'core\\.sshCommand' && git config --local --unset-all 'core.sshCommand' || :"`,
    ],
    opts,
  );
}

describe("S-046 AC1 (strict): actions/checkout's post step runs nothing the head wrote", () => {
  it("leaves the post step no head repository to run git in after the isolating step", () => {
    const { work, ws, head, bin, marker } = workspace();
    const r = spawnSync("bash", ["-e", "-c", isolatingStep()], {
      cwd: ws,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        HOME: work,
        GITHUB_WORKSPACE: ws,
        RUNNER_TEMP: join(work, "_temp"),
        SPL_RUNNER_BASE: join(ws, "base"),
        SPL_REPORT_DIR: join(work, "_temp", "spl-report"),
        ...GIT_ENV,
      },
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(join(head, "sub", ".git"))).toBe(true); // the head did plant it
    checkoutPostStep(head);
    expect(existsSync(marker)).toBe(false);
  });
});
