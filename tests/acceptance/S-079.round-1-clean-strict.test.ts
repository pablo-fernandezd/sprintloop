// Stricter acceptance tests for S-079, written by the clean-context reviewer (ADR 0008). Locked
// oracle: do not edit. A stub `claude` runs a shell script; no test calls a model or needs Docker.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const COMMIT = /^[0-9a-f]{40}$/;
/** Far below git's 10-minute limit: a run that waits on a FIFO is killed here and fails. */
const RUN_LIMIT = 90_000;
const LONG = 240_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s079-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
});
const [TMP, HOME] = [join(scratch, "tmp"), join(scratch, "home")];
for (const d of [TMP, HOME]) mkdirSync(d);

const env = (): NodeJS.ProcessEnv => {
  const keep = Object.entries(process.env).filter(([k]) => !/^(GIT_|ANTHROPIC_)/.test(k));
  return { ...Object.fromEntries(keep), ...GIT_ENV, HOME, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" };
};
function spl(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(),
    timeout: RUN_LIMIT,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}${r.stderr}` };
}

let made = 0;
interface Options {
  condition?: string;
  rounds?: number;
  prepared?: (dir: string) => void;
}
/** Prepares a replica and runs it; the writer of each story runs its script in the workspace. */
function replica(scripts: Record<string, string>, o: Options = {}) {
  const base = join(scratch, `r${made++}`);
  mkdirSync(base);
  const dir = join(base, "replica");
  const failed = join(base, "failed");
  const cases = Object.entries(scripts).map(([story, script]) => {
    writeFileSync(join(base, `${story}.sh`), script);
    return `*"id: ${story}"*) /bin/sh -e '${base}/${story}.sh' >/dev/null 2>'${failed}-${story}' || touch '${failed}' ;;`;
  });
  const claude = join(base, "claude");
  writeFileSync(
    claude,
    `#!/bin/sh
[ "$1" = --version ] && { echo "9.9.9 (Claude Code)"; exit 0; }
case "$*" in *"--agent reviewer"*) echo '{"type":"result","result":"Verdict: no blockers"}'; exit 0 ;; esac
for last; do :; done
case "$last" in
${cases.join("\n")}
esac
echo '{"type":"result","result":"done"}'
`,
  );
  chmodSync(claude, 0o755);
  const rounds = o.rounds === undefined ? [] : ["--review-rounds", String(o.rounds)];
  const p = spl(
    ...["bench", "prepare", BENCH, "--condition", o.condition ?? "baseline", "--replica", "1"],
    ...["--out", dir, "--claude", claude, ...rounds],
  );
  expect(p.code, p.all).toBe(0);
  o.prepared?.(dir);
  const r = spl("bench", "run", dir, "--benchmark", BENCH, "--claude", claude);
  expect(existsSync(failed), "a writer's script failed").toBe(false);
  return { dir, r };
}

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));
const hgit = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", ["--git-dir", join(dir, "harness.git"), ...args], {
    encoding: "utf8",
    env: env(),
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
};
/** The run ended well: every story has a valid manifest with a boundary, the replica validates. */
function wentOn({ dir, r }: ReturnType<typeof replica>) {
  expect(r.code, r.all).toBe(0);
  for (const id of STORIES) {
    const m = manifest(dir, id);
    expect(m.boundary_commit, id).toMatch(COMMIT);
    expect(hgit(dir, "rev-parse", `refs/bench/boundary/${id}`).trim()).toBe(m.boundary_commit);
    expect(hgit(dir, "rev-parse", `refs/bench/start/${id}`).trim()).toBe(m.start_commit);
    expect(hgit(dir, "rev-parse", `${m.boundary_commit}^`).trim()).toBe(m.start_commit);
  }
  const v = spl("bench", "validate", BENCH, "--replica", dir);
  expect(v.code, v.all).toBe(0);
}

describe("S-079 AC5: left_out holds what the runner removed", () => {
  it("lists a `.gitignore` that is a FIFO, for the story that left it", { timeout: LONG }, () => {
    const run = replica({ "S-001": "rm -f .gitignore; mkdir d; mkfifo .gitignore d/.gitignore" });
    wentOn(run);
    expect(manifest(run.dir, "S-001").left_out).toEqual([".gitignore", "d/.gitignore"]);
    expect(manifest(run.dir, "S-002").left_out).toEqual([]);
  });
});
