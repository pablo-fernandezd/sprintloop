// Host-side hardening of `spl bench run` (S-028, round 1 of #121): a repository the agent nests
// in the workspace, folders it makes unreadable, and managed settings.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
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
  spawnSync("rm", ["-rf", "--", scratch]); // reaches paths too long for Node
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

/** A command that makes a folder whose path has `at` bytes and runs its argument in it with sh. */
const down = (at: number) => `'${process.execPath}' -e '
const fs = require("fs"); let left = ${at} - process.cwd().length;
while (left > 0) { const n = left > 300 ? 200 : left > 202 ? 100 : left - 1;
  fs.mkdirSync("d".repeat(n), { recursive: true }); process.chdir("d".repeat(n)); left -= n + 1; }
require("child_process").execFileSync("/bin/sh", ["-c", process.argv[1]]);'`;

/** What a story's manifest says was left out. */
const leftOut = (dir: string, story: string): string[] =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8")).left_out;

describe("a folder whose path is close to PATH_MAX (4096 bytes)", () => {
  // At 4090 only the path of the `.gitignore` is too long; at 4110 the folder's own is.
  it.each([4090, 4110])(
    "goes on past a FIFO `.gitignore` in it, at %i",
    { timeout: 120_000 },
    (at) => {
      const { dir, r, hgit } = runReplica("baseline", {
        "S-001": `${down(at)} 'echo 1 > a'`,
        "S-002": `${down(at)} 'mkfifo .gitignore'; echo two > two.txt`,
      });
      expect(r.status, r.stderr).toBe(0);
      const files = (story: string) =>
        hgit("ls-tree", "-r", "--name-only", `refs/bench/boundary/${story}`).stdout.split("\n");
      const listed = at < 4096;
      for (const story of ["S-001", "S-002"])
        expect(files(story).filter((f) => /^d+\/.*\/a$/.test(f))).toHaveLength(listed ? 1 : 0);
      expect(files("S-002")).toContain("two.txt");
      const left_out = leftOut(dir, "S-002");
      expect(left_out).toHaveLength(1);
      const length = join(dir, "workspace", left_out[0] as string).length;
      expect(length).toBe(listed ? at + "/.gitignore".length : at);
      expect(left_out[0]?.endsWith("/.gitignore")).toBe(listed);
    },
  );
});

describe("a FIFO `.gitignore` whose path is past PATH_MAX, in a folder below it", () => {
  it.each([
    ["without a recorded file", "true"],
    ["with a recorded file", "echo 1 > a"],
  ])(
    "is removed and listed, and the other files are committed, %s",
    { timeout: 60_000 },
    (_, first) => {
      const { dir, r, hgit } = runReplica("baseline", {
        "S-001": `${down(4090)} '${first}'`,
        "S-002": `${down(4090)} 'echo 2 > b; mkfifo .gitignore'`,
      });
      expect(r.status, r.stderr).toBe(0);
      const files = hgit("ls-tree", "-r", "--name-only", "refs/bench/boundary/S-002").stdout;
      const names = files.split("\n").filter((f) => f.startsWith("d"));
      expect(names.map((f) => f.slice(-2))).toEqual(first === "true" ? ["/b"] : ["/a", "/b"]);
      const left = leftOut(dir, "S-002");
      expect(left).toEqual([(names[0] as string).replace(/[ab]$/, ".gitignore")]);
      const find = spawnSync("find", [join(dir, "workspace"), "-type", "p"], { encoding: "utf8" });
      expect(find.stdout).toBe("");
    },
  );
});

describe("a FIFO `.gitignore` on a system without /proc", () => {
  const preload = join(scratch, "no-proc.cjs");
  writeFileSync(
    preload,
    `const fs = require("node:fs"); const { unlinkSync } = fs;
fs.unlinkSync = (path) => unlinkSync(String(path).replace(/^.proc.self.fd/, "/no-proc"));
require("node:module").syncBuiltinESMExports();
`,
  );
  const wrap = ["env", `NODE_OPTIONS=--require=${preload}`];

  it("leaves its folder out", { timeout: 60_000 }, () => {
    const { dir, r, hgit } = runReplica(
      "baseline",
      { "S-001": `${down(4090)} 'echo 1 > a; mkfifo .gitignore'; echo one > one.txt` },
      wrap,
    );
    expect(r.status, r.stderr).toBe(0);
    const files = hgit("ls-tree", "-r", "--name-only", "refs/bench/boundary/S-001").stdout;
    expect(files.split("\n")).toContain("one.txt");
    expect(files).not.toMatch(/^d/m);
    const left = leftOut(dir, "S-001").map((path) => join(dir, "workspace", path).length);
    expect(left).toEqual([4090]);
  });

  it("stops the run when the index holds a file of the folder", { timeout: 60_000 }, () => {
    const { r } = runReplica(
      "baseline",
      { "S-001": `${down(4090)} 'echo 1 > a'`, "S-002": `${down(4090)} 'mkfifo .gitignore'` },
      wrap,
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("on which git would wait");
  });
});

describe("a new FIFO", () => {
  it("is not committed and not listed", () => {
    const { dir, r, hgit } = runReplica("baseline", {
      "S-001": "mkdir -p made && mkfifo made/pipe pipe && echo one > made/one.txt",
    });
    expect(r.status, r.stderr).toBe(0);
    const files = hgit("ls-tree", "-r", "--name-only", "refs/bench/boundary/S-001").stdout;
    expect(files).toContain("made/one.txt");
    expect(files).not.toContain("pipe");
    expect(leftOut(dir, "S-001") ?? []).toEqual([]);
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
