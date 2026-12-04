// Stricter acceptance tests for S-028, written by the clean-context reviewer of pull request #121
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), round 2. They assert only
// what S-028's acceptance criteria already require. Offline: stub `claude` binaries only. The
// managed-settings tests run the runner in a private mount namespace with a throwaway overlay on
// /etc, so nothing outside the test changes; they are skipped where no such namespace can be made.
import { spawnSync } from "node:child_process";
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
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const STORIES = ["S-001", "S-002", "S-003"];
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s028-strict-2-")));
afterAll(() => {
  // Some tests take permissions off folders: give them back, then remove everything.
  spawnSync("chmod", ["-R", "u+rwX", "--", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
mkdirSync(TMP);
const ENV = { ...process.env, ...GIT_ENV, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" };

type Run = { code: number | null; out: string };
/** Runs `spl`, optionally behind a wrapper command (`setpriv ...`, `unshare ...`). */
function spl(args: string[], wrap: string[] = []): Run {
  const [cmd, ...rest] = [...wrap, process.execPath, CLI, ...args];
  const r = spawnSync(cmd as string, rest, { encoding: "utf8", env: ENV, timeout: LONG });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}` };
}
function hgit(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["--git-dir", join(dir, "harness.git"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const read = (path: string) => readFileSync(path, "utf8");
const manifestPath = (dir: string, story: string) => join(dir, "runs", story, "manifest.json");
const manifest = (dir: string, story: string) => JSON.parse(read(manifestPath(dir, story)));
const storyText = (story: string, status: string) =>
  read(join(BENCH, "stories", `${story}.md`)).replace(/^status: backlog/m, `status: ${status}`);
const MANAGED = ["/etc/claude-code/managed-settings.json", "/etc/claude-code/managed-settings.d"];

// A stub `claude`: logs each start (story, and which managed settings paths it can see), then runs
// the story's shell actions.
type Plan = Record<string, string[]>;
interface Entry {
  story: string;
  kind: "start" | "action";
  managed?: string[];
  status?: number | null;
  out?: string;
}
let stubs = 0;
function stub(plan: Plan): { path: string; log: string } {
  const dir = join(scratch, "stubs", String(stubs++));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "claude");
  const log = join(dir, "log.jsonl");
  writeFileSync(
    path,
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const write = (o) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ story, ...o }) + "\\n");
write({ kind: "start", managed: ${JSON.stringify(MANAGED)}.filter((p) => existsSync(p)) });
for (const sh of ${JSON.stringify(plan)}[story] ?? []) {
  const r = spawnSync("/bin/sh", ["-c", sh], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  write({ kind: "action", status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") });
}
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
  );
  chmodSync(path, 0o755);
  return { path, log };
}
const VERSION_ONLY = stub({}).path;
const entries = (log: string): Entry[] =>
  existsSync(log)
    ? read(log)
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Entry)
    : [];
const starts = (log: string) => entries(log).filter((e) => e.kind === "start");

let outs = 0;
function prepare(condition: string): string {
  const dir = join(scratch, `${condition}-${outs++}`);
  const args = ["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"];
  const r = spl([...args, "--out", dir, "--claude", VERSION_ONLY]);
  expect(r.code, r.out).toBe(0);
  return dir;
}
const runArgs = (dir: string, claude: string) => [
  "bench",
  "run",
  dir,
  "--benchmark",
  BENCH,
  "--claude",
  claude,
];

// ---------------------------------------------------------------------------------------------

describe("S-028 AC1 (strict-2): a later start commit holds every file the restore placed", () => {
  // S-001 writes an ignore rule over the runner's files; S-002 deletes files of S-001 that the
  // runner owns, so its boundary records them deleted. The restore writes them again, and the next
  // start tree is the boundary's tree after the restore.
  const runs: Record<string, { dir: string; result: Run }> = {};
  beforeAll(() => {
    const plans: Record<string, Plan> = {
      full: {
        "S-001": ["printf 'given/\\n.sprint/\\n' > .gitignore"],
        "S-002": ["rm given/S-001/minus.test.js .sprint/stories/S-001.md .sprint/workflow.yaml"],
      },
      baseline: {
        "S-001": ["printf 'given/\\nTASKS.md\\n' > .gitignore"],
        "S-002": ["rm given/S-001/minus.test.js TASKS.md"],
      },
    };
    for (const [condition, plan] of Object.entries(plans)) {
      const dir = prepare(condition);
      runs[condition] = { dir, result: spl(runArgs(dir, stub(plan).path)) };
    }
  }, LONG);

  it("under full: the earlier story's file and visible test and workflow.yaml", () => {
    const { dir, result } = runs.full as { dir: string; result: Run };
    expect(result.code, result.out).toBe(0);
    const start = manifest(dir, "S-003").start_commit;
    const show = (path: string) => hgit(dir, "show", `${start}:${path}`);
    expect(show("given/S-001/minus.test.js")).toBe(read(join(BENCH, "given/S-001/minus.test.js")));
    expect(show(".sprint/stories/S-001.md")).toBe(storyText("S-001", "done"));
    expect(show(".sprint/stories/S-003.md")).toBe(storyText("S-003", "in_progress"));
    // The last restore writes S-003's workflow.yaml again, with the same bytes as its start.
    expect(show(".sprint/workflow.yaml")).toBe(read(join(dir, "workspace/.sprint/workflow.yaml")));
  });

  it("under baseline: TASKS.md with the story's text, and the earlier visible test", () => {
    const { dir, result } = runs.baseline as { dir: string; result: Run };
    expect(result.code, result.out).toBe(0);
    const start = manifest(dir, "S-003").start_commit;
    const show = (path: string) => hgit(dir, "show", `${start}:${path}`);
    expect(show("given/S-001/minus.test.js")).toBe(read(join(BENCH, "given/S-001/minus.test.js")));
    const tasks = show("TASKS.md");
    expect(tasks).toContain(storyText("S-001", "done"));
    expect(tasks).toContain(storyText("S-003", "in_progress"));
  });
});

describe("S-028 AC1 and AC4 (strict-2): folders the agent makes read-only", () => {
  // Root writes through any mode: drop the capabilities that let it, as a non-root runner has.
  const wrap = ROOT ? ["setpriv", "--bounding-set=-dac_override,-dac_read_search", "--"] : [];
  const usable = !ROOT || spawnSync("setpriv", ["--version"]).status === 0;
  let dir: string;
  let result: Run;
  beforeAll(() => {
    if (!usable) return;
    dir = prepare("full");
    const s = stub({ "S-001": ["chmod 555 given/S-001 given .sprint/stories .sprint ."] });
    result = spl(runArgs(dir, s.path), wrap);
  }, LONG);

  it.runIf(usable)("still restores the runner's files and runs every later story", () => {
    expect(result.code, result.out).toBe(0);
    for (const story of STORIES) expect(existsSync(manifestPath(dir, story)), story).toBe(true);
    const start = manifest(dir, "S-002").start_commit;
    const files = hgit(dir, "ls-tree", "-r", "--name-only", start).split("\n");
    expect(files).toContain("given/S-002/over.test.js");
    expect(files).toContain(".sprint/stories/S-002.md");
  });

  it.runIf(usable)("commits each file with the mode the run left it", () => {
    // The run changed the modes of folders only, which git does not record: no file of the start
    // commit may become executable in the boundary.
    const modes = (sha: string) =>
      new Map(
        hgit(dir, "ls-tree", "-r", sha)
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => [l.slice(l.indexOf("\t") + 1), l.split(" ")[0]] as const),
      );
    for (const story of STORIES) {
      const m = manifest(dir, story);
      const start = modes(m.start_commit);
      const flipped = [...modes(m.boundary_commit)].filter(
        ([path, mode]) => start.get(path) === "100644" && mode !== "100644",
      );
      expect(flipped, story).toEqual([]);
    }
  });
});

describe("S-028 AC3 (strict-2): no managed settings file reaches a story's run", () => {
  // A private mount namespace with a throwaway overlay on /etc: the stub (as root there) can write
  // Claude Code's managed settings, which `--setting-sources ""` does not turn off.
  const flags = ROOT
    ? ["-m", "--propagation", "private"]
    : ["-r", "-m", "--propagation", "private"];
  const overlay =
    'mount -t tmpfs tmpfs "$1" && mkdir "$1/u" "$1/w" && ' +
    'mount -t overlay overlay -o "lowerdir=/etc,upperdir=$1/u,workdir=$1/w" /etc';
  const inNamespace = (before: string, args: string[]) => {
    const mnt = mkdtempSync(join(scratch, "etc-"));
    const script = `${overlay} && ${before} && shift && exec "$@"`;
    return spl(args, ["unshare", ...flags, "--", "sh", "-c", script, "sh", mnt]);
  };
  const usable =
    process.platform === "linux" &&
    inNamespace("mkdir -p /etc/claude-code && test -d /etc/claude-code", ["--version"]).code === 0;
  const runs: Record<string, { dir: string; log: string; result: Run }> = {};
  beforeAll(() => {
    if (!usable) return;
    const cases: Record<string, { before: string; plan: Plan }> = {
      "written by S-001 as managed-settings.json": {
        before: "true",
        plan: {
          "S-001": [
            `mkdir -p /etc/claude-code && printf '{"disableAllHooks":true}' > ${MANAGED[0]}`,
          ],
        },
      },
      "written by S-001 in managed-settings.d": {
        before: "true",
        plan: {
          "S-001": [
            `mkdir -p ${MANAGED[1]} && printf '{"disableAllHooks":true}' > ${MANAGED[1]}/x.json`,
          ],
        },
      },
      "there before the run": {
        before: `mkdir -p /etc/claude-code && printf '{}' > ${MANAGED[0]}`,
        plan: {},
      },
    };
    for (const [name, c] of Object.entries(cases)) {
      const dir = prepare("full");
      const s = stub(c.plan);
      runs[name] = { dir, log: s.log, result: inNamespace(c.before, runArgs(dir, s.path)) };
    }
  }, LONG);

  it.runIf(usable)("never starts a story where a managed settings file is in place", () => {
    for (const [name, { log }] of Object.entries(runs)) {
      const seen = starts(log).filter((e) => (e.managed ?? []).length > 0);
      expect(
        seen.map((e) => `${e.story}: ${e.managed}`),
        name,
      ).toEqual([]);
    }
  });

  it.runIf(usable)("runs and records the story that wrote them", () => {
    for (const name of [
      "written by S-001 as managed-settings.json",
      "written by S-001 in managed-settings.d",
    ]) {
      const { dir, log, result } = runs[name] as { dir: string; log: string; result: Run };
      expect(starts(log)[0]?.story, `${name}: ${result.out}`).toBe("S-001");
      const wrote = entries(log).find((e) => e.kind === "action");
      expect(wrote?.status, `${name}: ${wrote?.out}`).toBe(0);
      expect(manifest(dir, "S-001").boundary_commit, name).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});
