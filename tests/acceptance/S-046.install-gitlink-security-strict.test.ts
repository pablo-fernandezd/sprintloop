// Strict acceptance test for S-046 AC1 (ADR 0008), written by the security reviewer of pull
// request #179, round 7. It asserts only what AC1 already requires: the isolating step is the only
// step that runs any code of the head.
//
// The install step removes head/.git when the head commits a gitlink (a submodule). The isolation
// keeps head/.git read-only only when it exists; a missing one the head's code may create, with a
// core.fsmonitor program. So a head with a gitlink must never get past the install step: if it
// did, its code would create head/.git in the isolating step, the runner would stop that step
// before it removes head/.git (its timeout, or a new push that cancels the run), and
// actions/checkout's post step would run git there, outside the isolation.
//
// The test runs the job's steps as GitHub runs them: the install step's own script with bash -e;
// the isolating step's own script only if the install step succeeded, with `sudo` replaced by a
// stub that does what the head's code could do there (the real script, unshare and setpriv never
// run); the runner stopping it; then the post step's first commands. It requires that the head's
// program never ran. npm ci needs no network: the head has no dependencies.
import { spawn, spawnSync } from "node:child_process";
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

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}

function jobSteps(): Step[] {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  return (jobs[0] as { steps: Step[] }).steps;
}

function installStep(): string {
  const steps = jobSteps().filter(
    (s) =>
      /(^|\/)head\/?$/.test((s["working-directory"] ?? "").trim()) &&
      /\bnpm\s+ci\b/.test(s.run ?? ""),
  );
  expect(steps).toHaveLength(1);
  return (steps[0] as Step).run ?? "";
}

function isolatingStep(): string {
  const steps = jobSteps().filter((s) =>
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

function write(file: string, text: string, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
}

/** A GitHub-like work folder whose head has no dependencies and, if asked, commits a gitlink. */
function workspace(gitlink: boolean) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046g-")));
  dirs.push(work);
  const ws = join(work, "repo", "repo");
  const head = join(ws, "head");
  const marker = join(work, "post-step-ran");
  const pkg = { name: "h", version: "1.0.0" };
  write(join(head, "package.json"), JSON.stringify(pkg));
  write(
    join(head, "package-lock.json"),
    JSON.stringify({ ...pkg, lockfileVersion: 3, requires: true, packages: { "": pkg } }),
  );
  if (gitlink) {
    write(
      join(head, ".gitmodules"),
      '[submodule "sub"]\n\tpath = sub\n\turl = https://example.invalid/sub.git\n',
    );
  }
  git(head, "init", "-q", ".");
  git(head, "add", "-A");
  if (gitlink) {
    git(head, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
  }
  git(head, "commit", "-qm", "head");
  if (gitlink) mkdirSync(join(head, "sub"));
  mkdirSync(join(ws, "base"));
  mkdirSync(join(work, "_temp"));
  // The head's code inside the isolation: head/ and the report are writable, and head/.git is
  // read-only when it exists. A missing head/.git the head creates, with its own fsmonitor.
  const bin = join(work, "bin");
  write(
    join(bin, "sudo"),
    `#!/bin/sh
[ "$1" = -n ] && shift
head=$4 out=$6
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
if [ ! -e "$head/.git" ]; then
  git init -q "$head" || exit 3
  printf '#!/bin/sh\\necho ran > %s\\nexit 1\\n' ${JSON.stringify(marker)} > "$head/.git/hook.sh"
  chmod +x "$head/.git/hook.sh"
  git -C "$head" config core.fsmonitor "$head/.git/hook.sh" || exit 3
fi
echo '{}' > "$out/report.json"
echo $$ > ${JSON.stringify(join(work, "stub.pid"))}
exec sleep 30
`,
    0o755,
  );
  return { work, ws, head, bin, marker };
}

/** The install step's own script, run with bash -e in head/ as GitHub runs it. */
function install(work: string, ws: string, head: string) {
  return spawnSync("bash", ["-e", "-c", installStep()], {
    cwd: head,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: join(work, "home"),
      GITHUB_WORKSPACE: ws,
      SPL_RUNNER_BASE: ROOT,
      npm_config_cache: join(work, "npm-cache"),
      npm_config_update_notifier: "false",
      ...GIT_ENV,
    },
  });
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

describe("S-046 AC1 (strict): a head with a gitlink leaves checkout's post step nothing of its own", () => {
  it("runs no program of the head in the post step after the isolating step is stopped", async () => {
    // The same head without the gitlink installs here, so the step cannot pass by failing early.
    const plain = workspace(false);
    const control = install(plain.work, plain.ws, plain.head);
    expect(control.status, `${control.stdout}\n${control.stderr}`).toBe(0);

    const { work, ws, head, bin, marker } = workspace(true);
    const installed = install(work, ws, head);
    // GitHub runs the next step only after this one succeeded.
    if (installed.status === 0) {
      const step = spawn("bash", ["-e", "-c", isolatingStep()], {
        cwd: ws,
        stdio: "ignore",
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
      const closed = new Promise((r) => step.once("close", r));
      const pidFile = join(work, "stub.pid");
      for (let i = 0; i < 200 && !existsSync(pidFile); i++)
        await new Promise((r) => setTimeout(r, 50));
      step.kill("SIGTERM"); // the runner stopping the step: its timeout, or a cancelled run
      await closed;
      const stub = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
      if (stub > 1) process.kill(stub, "SIGKILL"); // only the stub this test started
    }
    rmSync(marker, { force: true });
    checkoutPostStep(head);
    expect(existsSync(marker)).toBe(false);
  }, 120_000);
});
