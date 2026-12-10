// Strict acceptance test for S-046 AC1 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 3. It asserts only what AC1 already requires: the isolated step is the only
// step that runs any code of the head. GitHub runs actions/checkout's post step even when the
// isolating step is killed: when it reaches its 14-minute timeout (the head's build or tests need
// only wait) or when a new push cancels the run (`cancel-in-progress`). The post step then runs
// `git submodule foreach --recursive` in `head/`, outside the isolation, whenever
// `head/.git/config` exists. The test runs the isolating step's own script with `sudo` replaced by
// a stub that does what the head's code could do in the head folder (put a repository with a
// `core.fsmonitor` program under a gitlink of its commit) and then waits, kills the step as the
// runner would, replays the post step's first command, and requires that the program never ran.
//
// It failed at a4b3bed, where `head/.git` was deleted only after `sudo` returned, and passes from
// a1cde87 on.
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
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=a", ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", ...GIT_ENV },
  });

function isolatingScript(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: { run?: string }[] }>;
  };
  const runs = Object.values(ci.jobs)
    .flatMap((j) => j.steps)
    .map((s) => s.run ?? "")
    .filter((r) => /\bsudo\s+-n\s+"?\$SPL_RUNNER_BASE\/action\/isolate-locked-tests\.sh/.test(r));
  expect(runs).toHaveLength(1);
  return runs[0] ?? "";
}

// The post step's first command over submodules, as the job's log shows it.
const POST =
  "[ -f .git/config ] || exit 0; git submodule foreach --recursive sh -c \"git config --local --name-only --get-regexp 'core\\.sshCommand' && git config --local --unset-all 'core.sshCommand' || :\"";

describe("S-046 AC1 (strict): checkout's post step runs no program the head left", () => {
  it("leaves the post step no repository the head planted when the isolating step is killed", async () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046p-")));
    dirs.push(ws);
    const head = join(ws, "head");
    const bin = join(ws, "bin");
    const marker = join(ws, "marker");
    const hook = join(ws, "hook.sh");
    const planted = join(ws, "planted");
    for (const d of [head, bin, join(ws, "base"), join(ws, "_temp")]) mkdirSync(d);
    git(head, "init", "-q", ".");
    writeFileSync(join(head, ".gitmodules"), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n');
    git(head, "add", ".gitmodules");
    git(head, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
    git(head, "commit", "-qm", "head");
    mkdirSync(join(head, "sub"));
    writeFileSync(hook, `#!/bin/sh\necho ran > ${marker}\n`);
    chmodSync(hook, 0o755);
    // sudo -n <script> <uid> <gid> <head> <base> <report-dir> <path> <home>
    writeFileSync(
      join(bin, "sudo"),
      [
        "#!/bin/sh",
        'h=$5; g() { git -c user.email=a@b.c -c user.name=a -C "$h/sub" "$@"; }',
        `g init -q . && g config core.fsmonitor ${hook} && echo x > "$h/sub/f" && g add f && g commit -qm s`,
        'echo "{}" > "$7/report.json"',
        `touch ${planted}`,
        "sleep 60",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "sudo"), 0o755);
    const env = {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      HOME: ws,
      GITHUB_WORKSPACE: ws,
      RUNNER_TEMP: join(ws, "_temp"),
      SPL_RUNNER_BASE: join(ws, "base"),
      SPL_REPORT_DIR: join(ws, "_temp", "spl-report"),
      ...GIT_ENV,
    };
    // The step in its own process group, killed as a whole once the head's code has run.
    const step = spawn("bash", ["-e", "-c", isolatingScript()], {
      cwd: ws,
      env,
      detached: true,
      stdio: "ignore",
    });
    const ended = new Promise((done) => step.on("exit", done));
    for (let i = 0; i < 300 && !existsSync(planted); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(planted)).toBe(true);
    if (step.pid !== undefined) process.kill(-step.pid, "SIGKILL");
    await ended;
    expect(existsSync(join(head, "sub", ".git"))).toBe(true);
    rmSync(marker, { force: true });
    spawnSync("sh", ["-c", POST], { cwd: head, env, timeout: 30_000 });
    expect(existsSync(marker)).toBe(false);
  });
});
