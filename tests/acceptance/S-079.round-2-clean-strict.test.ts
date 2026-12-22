// Stricter acceptance test for S-079, written by the clean-context reviewer (ADR 0008). Locked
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
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const RUN_LIMIT = 90_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s079-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
});
const [TMP, HOME] = [join(scratch, "tmp"), join(scratch, "home")];
for (const d of [TMP, HOME]) mkdirSync(d);

function start(program: string, args: string[]) {
  const keep = Object.entries(process.env).filter(([k]) => !/^(GIT_|ANTHROPIC_)/.test(k));
  const own = { ...GIT_ENV, HOME, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" };
  const env = { ...Object.fromEntries(keep), ...own };
  const r = spawnSync(program, args, { encoding: "utf8", env, timeout: RUN_LIMIT });
  return { code: r.status, stdout: r.stdout, all: `${r.stdout}${r.stderr}` };
}
const spl = (...args: string[]) => start(process.execPath, [CLI, ...args]);

/** Prepares a replica and runs it; the writer of each story runs its script in the workspace. */
function replica(scripts: Record<string, string>) {
  const dir = join(scratch, "replica");
  const failed = join(scratch, "failed");
  const cases = Object.entries(scripts).map(([story, script]) => {
    writeFileSync(join(scratch, `${story}.sh`), script);
    return `*"id: ${story}"*) /bin/sh -e '${scratch}/${story}.sh' >/dev/null 2>&1 || touch '${failed}' ;;`;
  });
  const claude = join(scratch, "claude");
  writeFileSync(
    claude,
    `#!/bin/sh
[ "$1" = --version ] && { echo "9.9.9 (Claude Code)"; exit 0; }
for last; do :; done
case "$last" in
${cases.join("\n")}
esac
echo '{"type":"result","result":"done"}'
`,
  );
  chmodSync(claude, 0o755);
  const p = spl(
    ...["bench", "prepare", BENCH, "--condition", "baseline", "--replica", "1"],
    ...["--out", dir, "--claude", claude],
  );
  expect(p.code, p.all).toBe(0);
  const r = spl("bench", "run", dir, "--benchmark", BENCH, "--claude", claude);
  expect(existsSync(failed), "a writer's script failed").toBe(false);
  return { dir, r };
}

describe("S-079 AC2: a link whose name Windows reads as .gitmodules, in place of a recorded file", () => {
  it("is left out of the boundary, and every later story starts", { timeout: 240_000 }, () => {
    // Each name is one that git refuses to record for a symbolic link (core.protectNTFS).
    const paths = ["a/GITMOD~1", "b/gitmod~4", "c/GI7EBA~1", "d/.gitmodules.", "e/.GitModules"];
    const each = (command: (path: string) => string) => paths.map(command).join("\n");
    const { dir, r } = replica({
      "S-001": `mkdir a b c d e\n${each((p) => `echo x > '${p}'`)}`,
      "S-002": each((p) => `rm '${p}'\nln -s x '${p}'`),
    });
    expect(r.code, r.all).toBe(0);
    const recorded = (story: string) => {
      const file = join(dir, "runs", story, "manifest.json");
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      expect(manifest.boundary_commit, story).toMatch(/^[0-9a-f]{40}$/);
      const list = ["ls-tree", "-r", "--name-only", "--full-tree", manifest.boundary_commit];
      const tree = start("git", ["--git-dir", join(dir, "harness.git"), ...list]);
      expect(tree.code, tree.all).toBe(0);
      const files = tree.stdout.split("\n").filter((f) => paths.includes(f));
      return { files, left: manifest.left_out };
    };
    expect(recorded("S-001")).toEqual({ files: paths, left: [] });
    expect(recorded("S-002")).toEqual({ files: [], left: paths });
    expect(recorded("S-003")).toEqual({ files: [], left: paths });
  });
});
