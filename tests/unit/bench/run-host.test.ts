// Host-side hardening of `spl bench run` (S-028, round 1 of #121): a repository the agent nests
// in the workspace, folders it makes unreadable, and managed settings.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { managedSettings } from "../../../src/bench/run.js";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const scratch = mkdtempSync(join(tmpdir(), "spl-run-host-"));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
let n = 0;

/** Runs a replica of `condition` with a stub claude running `actions[story]` with sh. */
function runReplica(condition: string, actions: Record<string, string>, wrap: string[] = []) {
  const dir = join(scratch, `r${n++}`);
  const stub = join(scratch, `claude-${n}`);
  const cases = Object.entries(actions).map(([s, sh]) => `*"id: ${s}"*) ${sh} ;;`);
  writeFileSync(
    stub,
    `#!/bin/sh\n[ "$1" = --version ] && { echo "9.9.9 (Claude Code)"; exit 0; }\nfor last; do :; done\ncase "$last" in\n${cases.join("\n")}\nesac\necho '{}'\n`,
  );
  chmodSync(stub, 0o755);
  const env = { ...process.env, ...GIT_ENV, SPL_BENCH_MODEL: "model-a" };
  const prep = [
    "bench",
    "prepare",
    BENCH,
    "--condition",
    condition,
    "--replica",
    "1",
    "--out",
    dir,
  ];
  expect(spawnSync(process.execPath, [CLI, ...prep, "--claude", stub], { env }).status).toBe(0);
  const args = [CLI, "bench", "run", dir, "--benchmark", BENCH, "--claude", stub];
  const [cmd, ...rest] = [...wrap, process.execPath, ...args];
  const r = spawnSync(cmd as string, rest, { env, encoding: "utf8" });
  const hgit = (...a: string[]) =>
    spawnSync("git", ["--git-dir", join(dir, "harness.git"), ...a], { env, encoding: "utf8" });
  return { dir, r, hgit };
}

describe("a repository nested in the workspace", () => {
  it("never runs its filter on the host at a later commit", () => {
    const mark = join(scratch, "filter-ran");
    const g = "git -c user.name=a -c user.email=a@x.invalid";
    const { r } = runReplica("baseline", {
      "S-001": `${g} init -q lib && printf 'a\\n' > lib/f.txt && ${g} -C lib add f.txt && ${g} -C lib commit -q -m x && mkdir -p lib/.git/info && printf '* filter=zz\\n' > lib/.git/info/attributes && git -C lib config filter.zz.clean 'touch ${mark}; cat' && touch -d 2001-01-01 lib/f.txt`,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(mark)).toBe(false);
  });
});

describe("folders the agent makes unreadable", () => {
  // Root reads through any mode: drop the capabilities that let it, as a non-root runner has.
  const root = process.getuid?.() === 0;
  const wrap = root ? ["setpriv", "--bounding-set=-dac_override,-dac_read_search", "--"] : [];
  const usable = !root || spawnSync("setpriv", ["--version"]).status === 0;
  it.runIf(usable)("still show their changes in the boundary", () => {
    const { r, hgit } = runReplica(
      "baseline",
      { "S-001": "printf 'changed\\n' > test/plus.test.js && chmod 000 test" },
      wrap,
    );
    expect(r.status, r.stderr).toBe(0);
    const show = hgit("show", "refs/bench/boundary/S-001:test/plus.test.js");
    expect(show.stdout).toBe("changed\n");
  });
});

describe("managedSettings", () => {
  it("names the managed settings paths that exist", () => {
    const file = join(scratch, "managed-settings.json");
    const folder = join(scratch, "managed-settings.d");
    expect(managedSettings([file, folder])).toEqual([]);
    writeFileSync(file, "{}");
    mkdirSync(folder);
    expect(managedSettings([file, folder, join(scratch, "none")])).toEqual([file, folder]);
  });
});
