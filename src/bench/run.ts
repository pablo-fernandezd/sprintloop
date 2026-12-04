// `spl bench run` (S-028): runs a prepared replica's writer story after story. Before each story
// the runner restores the files it owns and records any difference, makes the story's start
// commit in harness.git (its parent is the previous start commit, never a boundary) and rebuilds
// the workspace's `.git` from it. After the run it commits what the run left as the boundary.
// Host git runs only in harness.git, with the workspace as its work tree.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { locateFrontMatter } from "../model/frontmatter.js";
import type { Benchmark, BenchStory } from "./benchmark.js";
import { sprintHashes } from "./expect.js";
import { launch, prompt, regressionCommand, testCommand } from "./launch.js";
import { hashTree, IDENTITY, sha256, walk } from "./prepare.js";
import { manifestSchema, prepareSchema } from "./records.js";
import { git } from "./tree.js";
import { validateBenchmark } from "./validate.js";

export interface RunOptions {
  benchmark: string;
  repo?: string;
  claude: string;
  timeout: string;
}

class Refused extends Error {}

/** The empty tree: attributes are read from it, never from the work tree. */
const NO_ATTRIBUTES = "--attr-source=4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function run(gitDir: string, args: string[], env: Record<string, string> = {}): string {
  const c = ["core.logAllRefUpdates=false", "commit.gpgSign=false", "core.fsmonitor=false"];
  const r = git([NO_ATTRIBUTES, ...c.flatMap((x) => ["-c", x]), "--git-dir", gitDir, ...args], env);
  if (r.status !== 0) throw new Refused(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** Removes a path without following a link. */
const remove = (path: string) => rmSync(path, { recursive: true, force: true });

/** Writes `bytes` at `rel` under `root`, replacing any link or folder on the way. */
function place(root: string, rel: string, bytes: Buffer): void {
  let dir = root;
  for (const part of dirname(rel)
    .split("/")
    .filter((p) => p !== ".")) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) remove(dir);
    if (!stat?.isDirectory()) mkdirSync(dir);
  }
  const file = join(root, rel);
  if (lstatSync(file, { throwIfNoEntry: false })) remove(file);
  writeFileSync(file, bytes, { flag: "wx" });
}

/** The story file's bytes with its front matter's `status` set; the rest is kept. */
export function withStatus(text: string, status: string): string {
  const range = locateFrontMatter(text);
  if (!range) throw new Refused("a story file has no front matter");
  const yaml = text
    .slice(range.start, range.end)
    .replace(/^status:[ \t]*[^\s#]+/m, `status: ${status}`);
  return text.slice(0, range.start) + yaml + text.slice(range.end);
}

/** Every path under `dir` that is not a folder (a FIFO too), never following a link. */
function entries(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name;
    return lstatSync(join(dir, path)).isDirectory() ? entries(dir, path) : [path];
  });
}

/** The stat of `rel` under `root` when no folder on its way is a link, else undefined. */
function statNoLinks(root: string, rel: string) {
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const stat = lstatSync(join(root, ...parts.slice(0, i)), { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return undefined;
  }
  return lstatSync(join(root, rel), { throwIfNoEntry: false });
}

type Difference = { path: string; change: "added" | "changed" | "deleted" };

/** The files the runner owns, by workspace path, and the folders where it owns every file. */
interface Owned {
  files: Map<string, Buffer>;
  folders: string[];
}

/** Restores the owned files; returns the differences and the agent's ledger lines. */
function restore(ws: string, owned: Owned, before: Map<string, Buffer>) {
  const differences: Difference[] = [];
  const present = new Set<string>();
  for (const folder of owned.folders) {
    if (!lstatSync(join(ws, folder), { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const p of entries(join(ws, folder))) present.add(`${folder}/${p}`);
  }
  let ledger = "";
  const ledgerPath = ".sprint/ledger.jsonl";
  if (present.delete(ledgerPath) && lstatSync(join(ws, ledgerPath)).isFile()) {
    ledger = readFileSync(join(ws, ledgerPath), "utf8");
  }
  for (const [path, bytes] of before) {
    const stat = statNoLinks(ws, path);
    present.delete(path);
    if (!stat) differences.push({ path, change: "deleted" });
    else if (!stat.isFile() || !readFileSync(join(ws, path)).equals(bytes)) {
      differences.push({ path, change: "changed" });
    }
  }
  for (const path of present) differences.push({ path, change: "added" });
  for (const folder of owned.folders) remove(join(ws, folder));
  for (const [path, bytes] of owned.files) place(ws, path, bytes);
  const lines = ledger.split("\n").filter((l) => l.trim() !== "");
  differences.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { differences, ledger: lines };
}

interface Outcome {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
}

/** Runs `claude` in its own process group; a timeout kills the whole group. */
function runClaude(
  claude: string,
  args: string[],
  env: Record<string, string>,
  cwd: string,
  ms: number,
) {
  return new Promise<Outcome>((done) => {
    const child = spawn(claude, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    let timedOut = false;
    const killGroup = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {} // the group is gone already
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, ms);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    const finish = (exitCode: number | null) => {
      clearTimeout(timer);
      killGroup(); // nothing the run started outlives it
      done({ exitCode: timedOut ? null : exitCode, timedOut, stdout });
    };
    child.on("error", () => finish(127));
    child.on("close", (code) => finish(code));
  });
}

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

/** Reads the workspace's HEAD as text, never through git: a branch's loose ref or a SHA. */
function workspaceHead(ws: string): string | undefined {
  const read = (rel: string) => {
    const file = join(ws, ".git", rel);
    return lstatSync(file, { throwIfNoEntry: false })?.isFile()
      ? readFileSync(file, "utf8").trim()
      : undefined;
  };
  const head = read("HEAD");
  const ref = /^ref: (refs\/heads\/[\w./-]+)$/.exec(head ?? "")?.[1];
  return ref ? read(ref) : head;
}

/** Checks the replica and runs every story. */
async function runReplica(dir: string, o: RunOptions): Promise<void> {
  const model = process.env.SPL_BENCH_MODEL;
  if (!model)
    throw new Refused("SPL_BENCH_MODEL is not set: the model is never taken from settings");
  const timeoutMs = Number(o.timeout) * 1000;
  if (!(timeoutMs > 0))
    throw new Refused(`--timeout must be a number of seconds, not ${o.timeout}`);
  const prepFile = join(dir, "prepare.json");
  if (!lstatSync(prepFile, { throwIfNoEntry: false })?.isFile())
    throw new Refused(`${prepFile} is missing`);
  const prep = prepareSchema.safeParse(JSON.parse(readFileSync(prepFile, "utf8")));
  if (!prep.success) throw new Refused(`prepare.json does not validate: ${prep.error.message}`);
  const p = prep.data;
  if (lstatSync(join(dir, "runs"), { throwIfNoEntry: false }))
    throw new Refused("the replica has a run already");
  const report = validateBenchmark(o.benchmark, o.repo);
  const b = report.benchmark;
  if (!b || report.problems.length > 0) throw new Refused("the benchmark does not validate");
  if (b.id !== p.benchmark.id || b.repository.commit !== p.benchmark.commit) {
    throw new Refused(`the replica was prepared from ${p.benchmark.id} at ${p.benchmark.commit}`);
  }
  const ws = join(dir, "workspace");
  const harness = join(dir, "harness.git");
  if (
    workspaceHead(ws) !== p.start_commit ||
    run(harness, ["rev-parse", "HEAD"]) !== p.start_commit
  ) {
    throw new Refused("the workspace's HEAD is not the prepared start commit");
  }
  const governance = join(dir, "governance");
  const sprint = p.condition !== "baseline";
  const owned: Owned = {
    files: new Map(),
    folders: [b.visible_folder, ...(sprint ? [".sprint"] : [])],
  };
  if (sprint) {
    for (const rel of walk(join(governance, "sprint"))) {
      owned.files.set(`.sprint/${rel}`, readFileSync(join(governance, "sprint", rel)));
    }
  }
  const epicPath = [...owned.files.keys()].find((k) => k.startsWith(".sprint/epics/"));
  const texts = new Map<string, string>(); // story id -> its text as placed
  let start = p.start_commit;
  let restored = { differences: [] as Difference[], ledger: [] as string[] };
  const checkGovernance = () => {
    if (JSON.stringify(hashTree(governance)) !== JSON.stringify(p.hashes.governance)) {
      throw new Refused("the governance does not match prepare.json");
    }
  };
  checkGovernance();
  mkdirSync(join(dir, "runs"));
  for (const s of b.stories) {
    checkGovernance();
    const runDir = join(dir, "runs", s.id);
    mkdirSync(join(runDir, "home", ".claude"), { recursive: true });
    mkdirSync(join(runDir, "home", "tmp"));
    // Place the story: its text (status in_progress), its visible tests, the DoD commands.
    const text = withStatus(readFileSync(join(o.benchmark, s.file), "utf8"), "in_progress");
    texts.set(s.id, text);
    for (const v of s.visible) owned.files.set(v, readFileSync(join(o.benchmark, v)));
    if (sprint) {
      owned.files.set(`.sprint/stories/${s.id}.md`, Buffer.from(text));
      owned.files.set(".sprint/workflow.yaml", workflow(governance, b, s));
      if (epicPath)
        owned.files.set(epicPath, epic(owned.files.get(epicPath) as Buffer, [...texts.keys()]));
    } else {
      owned.files.set("TASKS.md", Buffer.from([...texts.values()].join("\n")));
    }
    for (const [path, bytes] of owned.files) place(ws, path, bytes);
    start = startCommit(ws, harness, start, s.id);
    const expect = join(runDir, "expect.json");
    writeFileSync(expect, JSON.stringify(sprint ? sprintHashes(ws) : {}));

    const { args, env } = launch(
      dir,
      model,
      prompt(p.condition, b, s, text),
      join(runDir, "home"),
      expect,
    );
    const startedAt = now();
    const t0 = Date.now();
    const out = await runClaude(o.claude, args, env, ws, timeoutMs);
    const wall = Date.now() - t0;
    writeFileSync(join(runDir, "result.json"), out.stdout);
    let invalid = false;
    try {
      JSON.parse(out.stdout);
    } catch {
      invalid = true;
    }
    let boundary: string | null = null;
    try {
      const sha = commit(harness, start, `Boundary of ${s.id}`);
      run(harness, ["update-ref", `refs/bench/boundary/${s.id}`, sha]);
      boundary = sha;
    } catch {} // recorded as null: S-029 scores the story as an error
    const before = new Map(owned.files);
    // Done: the next restore writes the story as done.
    const done = withStatus(text, "done");
    texts.set(s.id, done);
    if (sprint) owned.files.set(`.sprint/stories/${s.id}.md`, Buffer.from(done));
    else owned.files.set("TASKS.md", Buffer.from([...texts.values()].join("\n")));
    const manifest = {
      schema_version: 1,
      story: s.id,
      start_commit: start,
      boundary_commit: boundary,
      started_at: startedAt,
      wall_time_ms: wall,
      exit_code: out.exitCode,
      timed_out: out.timedOut,
      invalid_json: invalid,
      restored: { differences: restored.differences, agent_ledger_lines: restored.ledger.length },
      files: [{ kind: "result", path: "result.json", sha256: sha256(out.stdout) }],
      models: {},
      tokens: null,
      cost_usd: null,
      ledger_run: false,
      review: null,
    };
    manifestSchema.parse(manifest);
    writeFileSync(join(runDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    // Restore before the next story (and after the last one, so the workspace ends restored).
    remove(join(ws, ".git"));
    restored = restore(ws, owned, before);
    if (restored.ledger.length > 0) {
      appendFileSync(join(runDir, "agent-ledger.jsonl"), `${restored.ledger.join("\n")}\n`);
    }
    console.log(`${s.id}: exit ${out.exitCode ?? "killed"}, boundary ${boundary ?? "none"}`);
  }
}

/** The workspace's workflow.yaml with the story's Definition of Done commands. */
function workflow(governance: string, b: Benchmark, s: BenchStory): Buffer {
  const w = parse(readFileSync(join(governance, "sprint", "workflow.yaml"), "utf8"));
  w.gates.dod_local.commands = [testCommand(b, s), regressionCommand(b)];
  return Buffer.from(stringify(w));
}

/** The epic with the stories placed so far. */
function epic(bytes: Buffer, stories: string[]): Buffer {
  const text = bytes.toString("utf8");
  const range = locateFrontMatter(text);
  if (!range) throw new Refused("the epic has no front matter");
  const data = parse(text.slice(range.start, range.end));
  data.stories = stories;
  return Buffer.from(
    `---\n${stringify(data)}---\n${text.slice(range.end).replace(/^\r?\n---[ \t]*\r?\n?/, "")}`,
  );
}

/** Commits the work tree in harness.git with `parent`, attributes and filters off. */
function commit(harness: string, parent: string, message: string): string {
  run(harness, ["add", "--all"]);
  const tree = run(harness, ["write-tree"]);
  return run(harness, ["commit-tree", tree, "-p", parent, "-m", message], IDENTITY);
}

/** The story's start commit, and a fresh workspace `.git` on it. */
function startCommit(ws: string, harness: string, parent: string, id: string): string {
  const sha = commit(harness, parent, `test(${id}): the story and its visible tests`);
  run(harness, ["update-ref", "refs/heads/main", sha]);
  run(harness, ["update-ref", `refs/bench/start/${id}`, sha]);
  const dotGit = join(ws, ".git");
  remove(dotGit);
  run(dotGit, ["init", "--quiet", "--template=", "--initial-branch=main", "--bare"]);
  run(dotGit, ["config", "core.bare", "false"]);
  run(dotGit, ["config", "core.logAllRefUpdates", "false"]);
  run(dotGit, [
    "fetch",
    "--quiet",
    "--no-tags",
    "--update-head-ok",
    harness,
    `refs/bench/start/${id}:refs/heads/main`,
  ]);
  remove(join(dotGit, "FETCH_HEAD"));
  run(dotGit, ["--work-tree", ws, "read-tree", "HEAD"]);
  if (run(dotGit, ["rev-parse", "HEAD"]) !== sha)
    throw new Refused("the workspace's HEAD is not the start commit");
  return sha;
}

/** Runs a replica; returns 1 when it refuses to start or cannot go on. */
export async function benchRunCommand(dir: string, o: RunOptions): Promise<number> {
  try {
    await runReplica(resolve(dir), { ...o, benchmark: resolve(o.benchmark) });
    return 0;
  } catch (err) {
    console.error(`✗ spl bench run: ${(err as Error).message}`);
    return 1;
  }
}
