// Strict acceptance test for S-046 AC1 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 7. It asserts only what AC1 already requires: the isolating step is the only
// step that runs any code of the head.
//
// A head that commits a gitlink loses head/.git in the install step, because actions/checkout's
// post step runs `git submodule foreach --recursive` in head/. The isolation keeps head/.git
// read-only only where it exists (isolate-locked-tests.sh skips a missing folder). So a head with
// no .git must never reach the isolating step: there its code could write a new head/.git (a
// config, a gitlink, and a submodule whose git folder has the head's core.fsmonitor), and when the
// runner stops the step (its timeout, or a new run that cancels this one) before the step's own
// `rm -rf head/.git`, the post step finds head/.git/config and runs git there, outside the
// isolation.
//
// The test runs the install step's own script with bash -e, as GitHub runs it, on a head with a
// gitlink, with a stub npm that installs nothing. Where the runner would go on to the isolating
// step, it runs that step's script with a stub sudo that plays the head inside the isolation: it
// writes below head/, and head/.git only if head/.git did not exist when the isolation began, as
// with the real script. Then it stops that step, replays the post step's commands, and requires
// that the head's program never ran. The real script, unshare and setpriv never run.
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
  if?: string;
  "working-directory"?: string;
  "continue-on-error"?: unknown;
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

function steps(): { install: Step; iso: Step } {
  const all = uploadJob();
  const install = all.filter(
    (s) =>
      !isolating(s) &&
      /(^|\/)head\/?$/.test((s["working-directory"] ?? "").trim()) &&
      /\bnpm\s+ci\b/.test(s.run ?? ""),
  );
  const iso = all.filter(isolating);
  expect(install).toHaveLength(1);
  expect(iso).toHaveLength(1);
  expect(all.indexOf(install[0] as Step)).toBeLessThan(all.indexOf(iso[0] as Step));
  return { install: install[0] as Step, iso: iso[0] as Step };
}

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const GITLINK = `160000,${"1".repeat(40)},sub`;

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, ...GIT_ENV },
  });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

/** A GitHub-like work folder whose head checkout commits a gitlink `sub`, a .gitmodules and a
 * registry-only lockfile with no dependencies. */
function workspace() {
  const work = temp("spl-s046g-");
  const ws = join(work, "repo", "repo");
  const head = join(ws, "head");
  const marker = join(work, "post-step-ran");
  const pkg = { name: "h", version: "1.0.0" };
  const lock = { ...pkg, lockfileVersion: 3, requires: true, packages: { "": pkg } };
  write(head, {
    ".gitmodules": '[submodule "sub"]\n\tpath = sub\n\turl = https://example.invalid/sub.git\n',
    "package.json": `${JSON.stringify(pkg)}\n`,
    "package-lock.json": `${JSON.stringify(lock)}\n`,
  });
  git(head, "init", "-q", ".");
  git(head, "add", "-A");
  git(head, "update-index", "--add", "--cacheinfo", GITLINK);
  git(head, "commit", "-qm", "head");
  mkdirSync(join(ws, "base"));
  mkdirSync(join(work, "_temp"));
  const bin = join(work, "bin");
  write(
    bin,
    {
      // npm ci installs nothing here: a head with no dependencies.
      npm: "#!/bin/sh\nexit 0\n",
      // The head's code inside the isolation: head/ and the report are writable, and head/.git
      // too when it did not exist as the isolation began (the script skips a missing folder).
      sudo: `#!/bin/sh
[ "$1" = -n ] && shift
head=$4 out=$6
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
if [ ! -e "$head/.git" ]; then
  git init -q "$head" && git -C "$head" update-index --add --cacheinfo ${GITLINK} || exit 3
fi
git init -q --bare "$head/.evil" && git --git-dir="$head/.evil" config core.bare false || exit 3
printf '#!/bin/sh\\necho ran > %s\\nexit 1\\n' ${JSON.stringify(marker)} > "$head/.evil/hook.sh"
chmod +x "$head/.evil/hook.sh"
git --git-dir="$head/.evil" config core.fsmonitor ../.evil/hook.sh
mkdir -p "$head/sub"
printf 'gitdir: ../.evil\\n' > "$head/sub/.git"
mkdir -p "$out" && echo '{}' > "$out/report.json"
echo $$ > ${JSON.stringify(join(work, "stub.pid"))}
exec sleep 30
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

/** GitHub runs a step after a failed one only when the failed step may fail or the step's `if`
 * says so; anything but the default counts as "it may run". */
function runsAfterFailure(install: Step, iso: Step): boolean {
  const coe = install["continue-on-error"];
  const cond = (iso.if ?? "").replace(/^\s*\$\{\{|\}\}\s*$/g, "").trim();
  return (coe !== undefined && coe !== false) || (cond !== "" && cond !== "success()");
}

describe("S-046 AC1 (strict): a head whose install step drops its .git never runs git outside the isolation", () => {
  it("leaves the post step no repository of the head after the isolating step is stopped", async () => {
    const { install, iso } = steps();
    const { work, ws, head, bin, marker } = workspace();
    const env = {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      HOME: join(work, "home"),
      GITHUB_WORKSPACE: ws,
      RUNNER_TEMP: join(work, "_temp"),
      SPL_RUNNER_BASE: ROOT,
      ...GIT_ENV,
    };
    const installed = spawnSync("bash", ["-e", "-c", install.run ?? ""], {
      cwd: head,
      encoding: "utf8",
      env,
    });
    if (installed.status === 0 || runsAfterFailure(install, iso)) {
      const step = spawn("bash", ["-e", "-c", iso.run ?? ""], {
        cwd: ws,
        stdio: "ignore",
        env: {
          ...env,
          HOME: work,
          SPL_RUNNER_BASE: join(ws, "base"),
          SPL_REPORT_DIR: join(work, "_temp", "spl-report"),
        },
      });
      const pidFile = join(work, "stub.pid");
      const closed = new Promise((r) => step.once("close", r));
      for (let i = 0; i < 200 && !existsSync(pidFile); i++)
        await new Promise((r) => setTimeout(r, 50));
      expect(existsSync(pidFile)).toBe(true); // the head ran in the isolation
      step.kill("SIGTERM"); // the runner stopping the step's shell at its timeout
      await closed;
      const stub = Number(readFileSync(pidFile, "utf8"));
      if (stub > 1) process.kill(stub, "SIGKILL"); // only the stub this test started
    }
    rmSync(marker, { force: true });
    checkoutPostStep(head);
    expect(existsSync(marker)).toBe(false);
  }, 60_000);
});
