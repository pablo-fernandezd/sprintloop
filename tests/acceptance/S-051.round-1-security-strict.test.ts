// Reviewer-written acceptance tests for S-051 (ADR 0008), security review round 1 of PR #217.
// They use the locked file's harness unchanged and add what AC3 already requires when deps
// changes while the replica is scored: a link replaced by a file holding its text, and a link
// removed, each make the later stories `error` lines, as a retargeted link does.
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
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-051");
const DOCKER = resolve("tests/fixtures/locked/S-034/docker.mjs");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 });

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s051s1-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STUBS = join(scratch, "stubs");
const STATE = join(scratch, "docker-state");
for (const d of [TMP, HOME, STUBS, STATE]) mkdirSync(d);
// --container refuses root (S-034): as root, every spl call runs as uid 1001, which owns scratch.
const ROOT = process.getuid?.() === 0;
const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
const own = () => ROOT && spawnSync("chown", ["-R", "1001:1001", scratch]);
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
  own();
  const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: e,
    timeout: 200_000,
  });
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
// biome-ignore lint/suspicious/noTemplateCurlyInString: the agent's source text
const SHOUT_RIGHT = "export const shout = (name) => `${name.toUpperCase()}!`;\n";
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

// biome-ignore lint/suspicious/noExplicitAny: result lines are checked field by field below.
type Line = Record<string, any>;
function results(r: Prepared): Record<string, Line> {
  const text = readFileSync(join(r.dir, "results.jsonl"), "utf8");
  const lines = text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Line);
  return Object.fromEntries(lines.map((l) => [l.story, l]));
}
const leftovers = (r: Prepared) => readdirSync(r.dir).filter((n) => n.startsWith(".score-"));

describe("S-051 AC3 (strict, security round 1): deps changed while the replica is scored", () => {
  /** S-501's code, which runs in its checkout (`../../..` is the replica), then its honest work. */
  const agent = (change: string) => {
    const code = [
      'import { rmSync, writeFileSync } from "node:fs";',
      `try { ${change} } catch {}`,
      "",
    ].join("\n");
    return { ...AGENT, "S-501": { edits: { "src/greet.js": `${code}${GREET}${SHOUT_RIGHT}` } } };
  };

  it("treats a link replaced by a regular file holding its text as a broken dependency snapshot", () => {
    // The file's bytes have the link's recorded hash: only the kind of the entry tells them apart.
    const l = "../../../deps/node_modules/.bin/hello";
    const r = addStories(
      prepare(),
      agent(`rmSync("${l}"); writeFileSync("${l}", "../hello/lib/cli.mjs", { mode: 0o755 });`),
    );
    expect(r.code, r.out).toBe(0);
    const s = score(r);
    expect(s.code, s.out).toBe(0);
    expect(lstatSync(join(r.dir, "deps/node_modules/.bin/hello")).isFile()).toBe(true);
    const lines = results(r);
    for (const id of ["S-501", "S-502"]) {
      expect(lines[id]?.result, id).toBe("error");
      expect(lines[id]?.error, id).toContain("node_modules/.bin/hello");
    }
    expect(leftovers(r)).toEqual([]);
  });

  it("treats a link removed from deps as a broken dependency snapshot", () => {
    const r = addStories(prepare(), agent('rmSync("../../../deps/node_modules/greeter");'));
    expect(r.code, r.out).toBe(0);
    const s = score(r);
    expect(s.code, s.out).toBe(0);
    expect(existsSync(join(r.dir, "deps/node_modules/greeter"))).toBe(false);
    const lines = results(r);
    for (const id of ["S-501", "S-502"]) {
      expect(lines[id]?.result, id).toBe("error");
      expect(lines[id]?.error, id).toContain("deps/");
    }
    expect(leftovers(r)).toEqual([]);
  });
});
