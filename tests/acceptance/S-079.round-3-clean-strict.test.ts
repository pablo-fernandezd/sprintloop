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

/** Makes nested folders up to a path of 4,090 bytes, whose `.gitignore` has a path past PATH_MAX. */
const down = `const fs = require("node:fs");
let left = 4090 - process.cwd().length;
while (left > 0) {
  const n = left > 300 ? 200 : left > 202 ? 100 : left - 1;
  fs.mkdirSync("d".repeat(n), { recursive: true });
  process.chdir("d".repeat(n));
  left -= n + 1;
}
`;
/** A folder listed before the others, 5,000 levels deep, with 1,000 FIFOs named .gitignore. */
const deep = `const fs = require("node:fs");
const first = () => {
  const dir = fs.opendirSync(".");
  for (let e = dir.readSync(); ; e = dir.readSync())
    if (/^(ddd|b\\d)/.test(e.name)) return dir.closeSync(), e.name;
};
for (let i = 0; ; i++) {
  fs.mkdirSync("b" + i);
  if (first() === "b" + i) { process.chdir("b" + i); break; }
  fs.rmdirSync("b" + i);
}
const name = "x".repeat(250);
for (let i = 0; i < 5000; i++) { fs.mkdirSync(name); process.chdir(name); }
const fifos = Array.from({ length: 1000 }, (_, i) => "k" + i + "/.gitignore");
for (const f of fifos) fs.mkdirSync(f.split("/")[0]);
require("node:child_process").execFileSync("mkfifo", fifos);
`;

describe("S-079 AC1, AC2: a FIFO .gitignore past PATH_MAX, in a folder that an earlier story recorded", () => {
  it("stops no commit, however deep the rest of the tree is", { timeout: 240_000 }, () => {
    const script = (name: string, text: string) => {
      writeFileSync(join(scratch, name), text);
      return `'${process.execPath}' '${join(scratch, name)}'`;
    };
    const { dir, r } = replica({
      "S-001": script("a.cjs", `${down}fs.writeFileSync("a", "1");`),
      "S-002": `${script("b.cjs", `${down}require("node:child_process").execFileSync("mkfifo", [".gitignore"]);`)}
${script("c.cjs", deep)}
echo two > two.txt`,
    });
    expect(r.code, r.all.slice(0, 500)).toBe(0);
    for (const story of ["S-001", "S-002", "S-003"]) {
      const file = join(dir, "runs", story, "manifest.json");
      const { boundary_commit } = JSON.parse(readFileSync(file, "utf8"));
      expect(boundary_commit, story).toMatch(/^[0-9a-f]{40}$/);
      if (story === "S-001") continue;
      const show = ["show", `${boundary_commit}:two.txt`];
      expect(start("git", ["--git-dir", join(dir, "harness.git"), ...show]).stdout).toBe("two\n");
    }
  });
});
