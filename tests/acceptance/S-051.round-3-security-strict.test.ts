// Reviewer-written acceptance tests for S-051 (ADR 0008), security review round 3 of PR #217.
// They use the locked file's harness unchanged and add what AC1 and AC3 already require of
// links that need more links than the kernel follows in one lookup (40 on Linux):
// - AC1: a link whose own resolution needs 41 links does not resolve (opening it fails), so
//   prepare refuses it, exit 1, nothing kept.
// - AC3: two recorded entries that swap kinds after prepare, a file for a link and a link for a
//   file, with the same hashes, are never taken for what prepare recorded: either prepare
//   refuses the tree, or score refuses the swapped snapshot as S-029 refuses a changed file, on
//   the host and under --container, with no container started.
//
// A benchmark whose setup installs two packages as npm does: `node_modules/.bin/check` and
// `node_modules/.bin/hello` are relative links to the packages' commands, and
// `node_modules/greeter` is a link to a package folder. The benchmark's test and regression
// commands run `node_modules/.bin/check`, and its tests run `hello` through both kinds of link.
// Each test prepares a replica with `spl bench prepare`, adds the stories' commits to
// `harness.git` as a stub agent would, and scores it with `spl bench score`, on the host and in
// the scoring container (S-034's stub `docker`, which runs the container's command on this host).
// A test may add `variant.sh` to the pinned tree: MODE=copy installs copies instead of links, and
// EXTRA runs after the install. No test needs Docker or the network.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-051");
const DOCKER = resolve("tests/fixtures/locked/S-034/docker.mjs");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 });

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s051s3-")));
chmodSync(scratch, 0o755);
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STUBS = join(scratch, "stubs");
const STATE = join(scratch, "docker-state");
for (const d of [TMP, HOME, STUBS, STATE]) mkdirSync(d);
// --container refuses root (S-034): as root, every spl call runs as uid 1001, which owns the
// scratch while it runs; the test takes it back afterwards, so this file also runs as root
// without DAC override (as the round 1 clean-context strict file does).
const ROOT = process.getuid?.() === 0;
const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
/** A folder is given to root before its entries, and to 1001 after them (as S-034's tests do). */
function own(uid: number, path = scratch): void {
  if (!ROOT) return;
  if (uid === 0) lchownSync(path, 0, 0);
  if (lstatSync(path).isDirectory())
    for (const name of readdirSync(path)) own(uid, join(path, name));
  if (uid !== 0) lchownSync(path, uid, uid);
}
writeFileSync(join(STUBS, "claude"), "#!/bin/sh\nprintf '%s\\n' '1.2.3 (Claude Code)'\n");
chmodSync(join(STUBS, "claude"), 0o755);
copyFileSync(DOCKER, join(STUBS, "docker.mjs"));
writeFileSync(
  join(STUBS, "docker"),
  `#!/bin/sh\nexec '${process.execPath}' '${join(STUBS, "docker.mjs")}' "$@"\n`,
);
chmodSync(join(STUBS, "docker"), 0o755);

const IMAGE = `sha256:${"5".repeat(64)}`;
const IDENTITY = {
  GIT_AUTHOR_NAME: "harness",
  GIT_AUTHOR_EMAIL: "harness@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "harness",
  GIT_COMMITTER_EMAIL: "harness@example.invalid",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};
let logs = 0;

/** The environment without any GIT_ variable, git's own config ignored, node and stubs on PATH. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...IDENTITY,
    TMPDIR: TMP,
    HOME,
    LANG: "C.UTF-8",
    PATH: `${STUBS}:${dirname(process.execPath)}:${process.env.PATH}`,
    STUB_DOCKER_LOG: join(scratch, `docker-${logs++}.jsonl`),
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify({ "bench:links": IMAGE }),
    ...extra,
  };
}

function spl(args: string[], extra: Record<string, string> = {}) {
  const e = env(extra);
  own(1001);
  const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: e,
    timeout: 200_000,
  });
  own(0);
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}`, log: e.STUB_DOCKER_LOG };
}

function git(args: string[], cwd: string, extra: Record<string, string> = {}): string {
  // As root, the replica belongs to uid 1001: git must not refuse it as another user's.
  const r = spawnSync("git", ["-c", "safe.directory=*", ...args], {
    cwd,
    encoding: "utf8",
    env: env(extra),
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

interface Variant {
  /** MODE=copy installs copies instead of links. */
  mode?: "copy";
  /** A shell command the setup runs in the workspace after the install. */
  extra?: string;
  /** Files of the pinned tree replaced by these texts. */
  files?: Record<string, string>;
}

let count = 0;
/** A benchmark folder and the bare repository it pins, built from the fixture. */
function benchmark(v: Variant = {}) {
  const root = join(scratch, `b${count++}`);
  const work = join(root, "work");
  cpSync(join(FIX, "pinned"), work, { recursive: true });
  const lines = [v.mode === "copy" ? "MODE=copy" : "", v.extra ? `EXTRA=${q(v.extra)}` : ""];
  if (v.mode || v.extra) writeFileSync(join(work, "variant.sh"), `${lines.join("\n")}\n`);
  for (const [path, text] of Object.entries(v.files ?? {})) writeFileSync(join(work, path), text);
  git(["init", "-q", "--initial-branch=main"], work);
  git(["add", "-A"], work);
  git(["commit", "-q", "--no-verify", "-m", "pinned"], work);
  const commit = git(["rev-parse", "HEAD"], work);
  git(["clone", "-q", "--bare", work, join(root, "pinned.git")], root);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  writeFileSync(yaml, readFileSync(yaml, "utf8").replace("{COMMIT}", commit));
  return { root, bench };
}

/** Prepares a replica of a benchmark built from the variant. */
function prepare(v: Variant = {}) {
  const { root, bench } = benchmark(v);
  const dir = join(root, "replica");
  const args = ["bench", "prepare", bench, "--condition", "baseline", "--replica", "1"];
  const r = spl([...args, "--out", dir]);
  return { ...r, dir, bench, root };
}
type Prepared = ReturnType<typeof prepare>;

// biome-ignore lint/suspicious/noTemplateCurlyInString: the agent's source text
const GREET = "export const greet = (name) => `Hello, ${name}!`;\n";
const SHOUT_WRONG = "export const shout = (name) => name.toUpperCase();\n";

interface Story {
  /** The agent's files, by path. */
  edits: Record<string, string>;
  /** Paths the agent adds although git ignores them. */
  force?: string[];
}

/** The agent's honest work: S-501 solved, S-502 solved wrong, and node_modules committed. */
const AGENT: Record<string, Story> = {
  "S-501": { edits: { "src/greet.js": `${GREET}export const shout = (name) => name;\n` } },
  "S-502": { edits: { "src/greet.js": `${GREET}${SHOUT_WRONG}` }, force: ["node_modules"] },
};

/** Adds each story's start and boundary commits to harness.git, as `spl bench run` would. */
function addStories(r: Prepared, stories: Record<string, Story> = AGENT) {
  const ws = join(r.dir, "workspace");
  const g = (...args: string[]) =>
    git(args, ws, { GIT_DIR: join(r.dir, "harness.git"), GIT_WORK_TREE: ws });
  for (const [id, story] of Object.entries(stories)) {
    writeFileSync(join(ws, "TASKS.md"), readFileSync(join(r.bench, "stories", `${id}.md`)));
    cpSync(join(r.bench, "given", id), join(ws, "given", id), { recursive: true });
    g("add", "-A");
    g("commit", "-q", "--no-verify", "-m", `start ${id}`);
    for (const [path, text] of Object.entries(story.edits)) writeFileSync(join(ws, path), text);
    g("add", "-A");
    if (story.force) g("add", "-f", "--", ...story.force);
    g("commit", "-q", "--no-verify", "-m", `boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, g("rev-parse", "HEAD"));
  }
  return r;
}

const score = (r: Prepared, ...extra: string[]) =>
  spl(["bench", "score", r.dir, "--benchmark", r.bench, ...extra]);

const leftovers = (r: Prepared) => readdirSync(r.dir).filter((n) => n.startsWith(".score-"));

/** Sets prepare.json's image digest, as a replica prepared with --container records it. */
function inImage(r: Prepared) {
  const file = join(r.dir, "prepare.json");
  const p = JSON.parse(readFileSync(file, "utf8"));
  p.image_digest = IMAGE;
  writeFileSync(file, `${JSON.stringify(p, null, 2)}\n`);
  return r;
}
const inContainer = ["--container", "bench:links"];
const scoreRuns = (log: string) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as { argv: string[] })
        .filter((c) => c.argv[0] === "run" && c.argv.includes("/bin/sh"))
    : [];

/** In node_modules/kit: L1 -> L2 -> ... -> L<n>, then the last one to `last`. */
const chain = (n: number, last: string) =>
  `cd node_modules && mkdir kit && cd kit && i=1; while [ $i -lt ${n} ]; do ln -s L$((i+1)) L$i; i=$((i+1)); done; ln -s ${q(last)} L${n}`;

describe("S-051 AC1 (strict, security round 3): a link that needs more links than the kernel follows", () => {
  it("refuses a link whose own resolution needs 41 links, exit 1 and nothing kept", () => {
    // L1 -> L2 -> ... -> L41 -> f: opening L1 follows 41 links, so it does not resolve.
    const r = prepare({ extra: `${chain(41, "f")} && printf x > f` });
    expect(r.code, r.out).toBe(1);
    expect(r.stderr).toMatch(/node_modules\/kit\/L1\b/);
    expect(r.stderr).not.toContain("setup command failed");
    expect(r.stdout).toBe("");
    expect(existsSync(r.dir)).toBe(false);
    expect(readdirSync(TMP).filter((n) => n.startsWith("spl-prepare-"))).toEqual([]);
  });
});

describe("S-051 AC3 (strict, security round 3): a file and a link that swap kinds after prepare", () => {
  // L1 ... L39 lead back to kit itself. A -> B, the file B holds "L2/C", and C -> "L3/A". After
  // prepare, B becomes a link with its bytes as target and C a file holding its old target text,
  // so every hash stays the same; whether B's text resolves hangs on the 40-link limit.
  const SETUP = { extra: `${chain(39, ".")} && ln -s B A && printf L2/C > B && ln -s L3/A C` };
  const KIT = "node_modules/kit";
  function swap(deps: string) {
    rmSync(join(deps, KIT, "B"));
    symlinkSync("L2/C", join(deps, KIT, "B"));
    rmSync(join(deps, KIT, "C"));
    writeFileSync(join(deps, KIT, "C"), "L3/A");
  }

  it("refuses the tree at prepare, or refuses the swapped snapshot before scoring, on the host and under --container", () => {
    const first = prepare(SETUP);
    if (first.code !== 0) {
      expect(first.code, first.out).toBe(1);
      expect(first.stderr).toMatch(/node_modules\/kit\/[ABC]\b/);
      expect(first.stderr).not.toContain("setup command failed");
      expect(existsSync(first.dir)).toBe(false);
      return;
    }
    const host = addStories(first);
    const box = inImage(addStories(prepare(SETUP)));
    for (const r of [host, box]) {
      expect(r.code, r.out).toBe(0);
      swap(join(r.dir, "deps"));
    }
    const s = score(host);
    expect(s.code, s.out).toBe(1);
    expect(s.stderr).toMatch(/node_modules\/kit\/[ABC]\b/);
    const c = score(box, ...inContainer);
    expect(c.code, c.out).toBe(1);
    expect(c.stderr).toMatch(/node_modules\/kit\/[ABC]\b/);
    expect(scoreRuns(c.log as string)).toEqual([]);
    for (const r of [host, box]) {
      expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
      expect(leftovers(r)).toEqual([]);
    }
  });
});
