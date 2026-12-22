// Stricter tests for S-079 (ADR 0008): what a story leaves in the place of paths recorded before.
// A stub `claude` runs a shell script for each story; no test calls a model or needs Docker.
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
const LONG = 200_000;
const G = "git -c user.name=a -c user.email=a@b.invalid";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s079s-")));
afterAll(() => {
  spawnSync("rm", ["-rf", "--", scratch]);
});
const [TMP, HOME, HOST] = ["tmp", "home", "host"].map((d) => join(scratch, d)) as [
  string,
  string,
  string,
];
for (const d of [TMP, HOME]) mkdirSync(d);

const kept = Object.entries(process.env).filter(([k]) => !/^(GIT_|ANTHROPIC_)/.test(k));
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(kept),
  ...{ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", HOME, TMPDIR: TMP },
  SPL_BENCH_MODEL: "model-a",
};
const call = (program: string, args: string[]) =>
  spawnSync(program, args, { encoding: "utf8", env, timeout: 60_000 });
const sh = (script: string) => {
  const r = call("/bin/sh", ["-ec", script]);
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
};
const HOST_COMMIT = sh(
  `git init -q '${HOST}'; ${G} -C '${HOST}' commit -q --allow-empty -m host; git -C '${HOST}' rev-parse HEAD`,
);

let made = 0;
/** Runs a replica whose writers run `scripts`; every story must have a boundary commit. */
function ran(scripts: Record<string, string>) {
  const base = join(scratch, `r${made++}`);
  mkdirSync(base);
  const [dir, claude, failed] = ["replica", "claude", "failed"].map((f) => join(base, f)) as [
    string,
    string,
    string,
  ];
  const cases = Object.entries(scripts).map(([story, script]) => {
    writeFileSync(join(base, `${story}.sh`), script);
    return `*"id: ${story}"*) /bin/sh -e '${base}/${story}.sh' >/dev/null 2>&1 || touch '${failed}' ;;`;
  });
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
  const bench = (...args: string[]) => call(process.execPath, [CLI, "bench", ...args]);
  const to = ["--condition", "baseline", "--replica", "1", "--out", dir, "--claude", claude];
  const p = bench("prepare", BENCH, ...to);
  expect(p.status, p.stderr).toBe(0);
  const r = bench("run", dir, "--benchmark", BENCH, "--claude", claude);
  expect(existsSync(failed), "a writer's script failed").toBe(false);
  expect(r.status, r.stderr).toBe(0);
  const story = (id: string) => {
    const m = JSON.parse(readFileSync(join(dir, "runs", id, "manifest.json"), "utf8"));
    expect(m.boundary_commit, id).toMatch(/^[0-9a-f]{40}$/);
    const args = ["ls-tree", "-r", "--full-tree", m.boundary_commit];
    const t = call("git", ["--git-dir", join(dir, "harness.git"), ...args]);
    expect(t.status, t.stderr).toBe(0);
    expect(t.stdout, id).not.toContain(HOST_COMMIT);
    const files = t.stdout.split("\n").map((l) => l.slice(l.indexOf("\t") + 1));
    return { left: m.left_out as string[], files };
  };
  return Object.fromEntries(STORIES.map((id) => [id, story(id)])) as Record<
    string,
    ReturnType<typeof story>
  >;
}

describe("S-079 AC3: a folder in the place of the only file recorded in its parent", () => {
  it("does not make the parent's .git file count", { timeout: LONG }, () => {
    const s = ran({
      "S-001": `rm given/S-001/minus.test.js; mkdir given/S-001/minus.test.js
echo 'gitdir: ${HOST}/.git' | tee given/.git > given/S-001/minus.test.js/.git
echo n > given/new.js`,
    });
    expect(s["S-001"]?.left).toEqual(["given/S-001/minus.test.js"]);
    expect(s["S-001"]?.files).toContain("given/new.js");
    expect(s["S-001"]?.files).not.toContain("given");
  });

  it("does not make git open the parent's HEAD", { timeout: LONG }, () => {
    const s = ran({
      "S-001": "mkdir lib; echo a > lib/a",
      "S-002": `rm lib/a; git init -q lib/a; git init -q lib; rm lib/.git/HEAD
mkfifo lib/.git/HEAD; echo n > lib/new.js`,
    });
    expect(s["S-002"]?.left).toEqual(["lib/a"]);
    expect(s["S-002"]?.files).toContain("lib/new.js");
  });
});

describe("S-079 AC1, AC2: a folder that was a gitlink and is an ordinary one now", () => {
  it.each([
    ["a nested repository with no commit", "git init -q sub/in", "sub/in"],
    ["a path that git refuses to record", "mkdir sub/.GIT; echo x > sub/.GIT/x", "sub/.GIT"],
  ])("can hold %s", { timeout: LONG }, (_, script, out) => {
    const s = ran({
      "S-001": `git init -q sub; ${G} -C sub commit -q --allow-empty -m x`,
      "S-002": `rm -rf sub/.git; echo k > sub/k.txt; ${script}`,
    });
    expect(s["S-001"]?.files).toContain("sub");
    expect(s["S-002"]?.left).toEqual([out]);
    expect(s["S-002"]?.files).toContain("sub/k.txt");
    expect(s["S-003"]?.files).toContain("sub/k.txt");
  });
});
