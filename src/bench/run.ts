// `spl bench run` (S-028): runs a prepared replica's writer story after story (docs/bench/run.md).
// Host git runs only in harness.git, with the workspace as its work tree.
import { spawn, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import type { z } from "zod";
import { locateFrontMatter } from "../model/frontmatter.js";
import type { Benchmark, BenchStory } from "./benchmark.js";
import { live } from "./checkout.js";
import {
  AGENT_DNS,
  type ApiProxy,
  agentApi,
  type Bind,
  containerName,
  containerUser,
  dockerClient,
  guardSignals,
  imageId,
  killContainer,
  mounts,
  removeContainer,
  runArgs,
  settleSignals,
  startProxy,
  track,
} from "./container.js";
import { sprintHashes } from "./expect.js";
import { ROWS } from "./governance.js";
import { launch, PASSED, prompt, regressionCommand, testCommand } from "./launch.js";
import { hashTree, IDENTITY, walk } from "./prepare.js";
import { KEY_SHAPE } from "./proxy.js";
import { makeRecords, recordRun, writeFresh } from "./record.js";
import { manifestSchema, prepareSchema } from "./records.js";
import { stopDeadline } from "./reference.js";
import * as rv from "./review.js";
import { absolutePath, git } from "./tree.js";
import { validateBenchmark } from "./validate.js";

export interface RunOptions {
  benchmark: string;
  repo?: string;
  claude?: string;
  timeout: string;
  /** The agent's image (S-030): each story runs in a container of it. */
  container?: string;
  /** check-reference's stub agent (S-033) names its model here instead of SPL_BENCH_MODEL. */
  model?: string;
}

class Refused extends Error {}
type Env = Record<string, string>;

/** Claude Code's managed folders: `--setting-sources ""` does not turn off what it reads there. */
export const MANAGED = ["/etc/claude-code", "/Library/Application Support/ClaudeCode"];

/** The managed settings paths that exist; a run refuses to start a story while any does. */
export const managedSettings = (paths = MANAGED) =>
  paths.filter((p) => lstatSync(p, { throwIfNoEntry: false }));

/** The empty tree: attributes are read from it, never from the work tree. */
const NO_ATTRIBUTES = "--attr-source=4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function run(gitDir: string, args: string[], env: Env = {}, partial = false): string {
  const c = ["core.logAllRefUpdates=false", "commit.gpgSign=false", "core.fsmonitor=false"];
  const r = git([NO_ATTRIBUTES, ...c.flatMap((x) => ["-c", x]), "--git-dir", gitDir, ...args], env);
  // S-031's review diff: what git wrote before it failed, or ran out of buffer or time.
  const why = (r.error as NodeJS.ErrnoException | undefined)?.code ?? r.status ?? r.signal;
  if (partial && r.status !== 0)
    return `[git stopped (${why}): the diff is cut]\n${r.stdout ?? ""}`;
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

/** The first part of `rel` under `root` that is not a folder, or undefined. */
function firstLink(root: string, rel: string): string | undefined {
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const at = parts.slice(0, i).join("/");
    if (!lstatSync(join(root, at), { throwIfNoEntry: false })?.isDirectory()) return at;
  }
  return undefined;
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
    if (!statNoLinks(ws, folder)?.isDirectory()) continue;
    for (const p of entries(join(ws, folder))) present.add(`${folder}/${p}`);
  }
  let ledger = "";
  const ledgerPath = ".sprint/ledger.jsonl";
  if (present.delete(ledgerPath)) {
    if (lstatSync(join(ws, ledgerPath)).isFile())
      ledger = readFileSync(join(ws, ledgerPath), "utf8");
    else differences.push({ path: ledgerPath, change: "changed" });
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
  // Remove at the first link on the way, never through it; place() makes the folders again.
  for (const folder of owned.folders) remove(join(ws, firstLink(ws, folder) ?? folder));
  for (const [path, bytes] of owned.files) place(ws, path, bytes);
  const lines = ledger.split("\n").filter((l) => l.trim() !== "");
  differences.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { differences, ledger: lines };
}

/** The pids under `root`, read while the tree is whole (a Bash command leads its own session). */
function descendants(root: number): number[] {
  const kids = new Map<number, number[]>();
  const ps = String(spawnSync("ps", ["-A", "-o", "pid=,ppid="]).stdout ?? "");
  for (const line of ps.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && ppid) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const found: number[] = [];
  for (let todo = [root]; todo.length > 0; ) {
    const more = kids.get(todo.pop() as number) ?? [];
    found.push(...more);
    todo.push(...more);
  }
  return found;
}

/**
 * Runs `claude` (or `docker`) in its own process group; a timeout calls `onTimeout` (which kills
 * the container), then kills it, its group and every descendant.
 */
function runClaude(
  claude: string,
  args: string[],
  env: Env,
  cwd: string,
  ms: number,
  { onTimeout = () => {}, onStart = (_pid: number | undefined) => {}, tail = 0 } = {},
) {
  type Outcome = { exitCode: number | null; timedOut: boolean; stdout: string };
  return new Promise<Outcome>((done) => {
    const child = spawn(claude, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    onStart(child.pid);
    if (child.pid !== undefined) live.add(child.pid); // an abort kills it (S-033)
    let stdout = "";
    let timedOut = false;
    let exitCode: number | null = null;
    const killAll = () => {
      const pid = child.pid;
      for (const p of pid === undefined ? [] : [pid, ...descendants(pid)]) {
        for (const target of [-p, p]) {
          try {
            process.kill(target, "SIGKILL");
          } catch {} // gone already, or not a group leader
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      onTimeout();
      killAll();
    }, ms);
    // At most STDOUT_LIMIT characters, or only the last `tail` (a DoD command's output).
    child.stdout.on("data", (chunk: Buffer) => {
      if (tail > 0) stdout = (stdout + chunk.toString("utf8")).slice(-tail);
      else if (stdout.length < STDOUT_LIMIT) stdout += chunk.toString("utf8");
    });
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) live.delete(child.pid);
      clearTimeout(timer);
      const cutOff = stdout.length >= STDOUT_LIMIT; // never a run result, whatever came first
      done({ exitCode: timedOut ? null : exitCode, timedOut, stdout: cutOff ? "" : stdout });
    };
    child.on("error", () => {
      exitCode = 127;
      settle();
    });
    child.on("exit", (code) => {
      exitCode = code;
      if (child.pid !== undefined) live.delete(child.pid); // before its pid can be reused
      killAll(); // its children have a new parent by now: this reaches only its group
      // A process that left the tree may hold stdout open: do not wait for it.
      setTimeout(() => {
        child.stdout.destroy();
        settle();
      }, 2000).unref();
    });
    child.on("close", (code) => {
      exitCode ??= code;
      settle();
    });
  }).catch(() => ({ exitCode: 127, timedOut: false, stdout: "" })); // E2BIG, a NUL: no run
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

/** What a run's stdout holds: past it, the output is dropped, so it reads as invalid JSON. */
const STDOUT_LIMIT = 64 * 1024 * 1024;
/** What a Definition of Done command does not get: it only runs tests (S-031). */
const SECRETS = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "HTTPS_PROXY", "NO_PROXY"];
const without = (env: Env) =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !SECRETS.includes(k)));

/** A review run reads no hook: the writer's would run the Definition of Done at its stop. */
const NO_HOOKS = '{"hooks":{}}';

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** A new `<folder>/home` with an empty configuration folder; anything there is removed first. */
function makeHome(folder: string): string {
  remove(folder); // a link is removed, never followed
  for (const d of [".claude", "tmp"]) mkdirSync(join(folder, "home", d), { recursive: true });
  return join(folder, "home");
}

type Usage = { tokens: Record<Tokens, number> | null; cost_usd: number | null };
type Tokens = "input" | "output" | "cache_creation" | "cache_read" | "total";

/** A role's runs and their summed usage: null when a run has none, or more than 100 can sum safely. */
function costOf(runs: Usage[]) {
  const all = runs.every((r) => (r.tokens?.total ?? NaN) < 2 ** 46 && (r.cost_usd ?? NaN) < 1e300);
  const sum = (f: (r: Usage) => number) => (all ? runs.reduce((n, r) => n + f(r), 0) : null);
  const keys: Tokens[] = ["input", "output", "cache_creation", "cache_read", "total"];
  const tokens = Object.fromEntries(keys.map((k) => [k, sum((r) => r.tokens?.[k] ?? 0)]));
  return { runs: runs.length, tokens: all ? tokens : null, cost_usd: sum((r) => r.cost_usd ?? 0) };
}

type Round = NonNullable<z.infer<typeof manifestSchema>["review"]>["rounds"][number];

/** The diff from the start commit to the work tree, from a commit in harness.git (no ref). */
function reviewDiff(harness: string, start: string, id: string): string {
  const sha = commit(harness, start, `Review of ${id}`, []);
  const options = ["--text", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
  return run(harness, ["diff-tree", "-p", "-r", ...options, start, sha], {}, true);
}

/** Checks the replica and runs every story; under --container, stops the proxy afterwards. */
async function runReplica(dir: string, o: RunOptions): Promise<void> {
  const proxy: { now?: ApiProxy } = {};
  try {
    await runStories(dir, o, proxy);
  } catch (err) {
    try {
      proxy.now?.stop();
    } catch {} // the first failure is the one to report
    throw err;
  }
  proxy.now?.stop(); // throws, and the run fails, when the proxy or a network is left
}

/** A model's full name as the CLI sends it: an alias has no "-", a suffix has "[" (S-049). */
export const MODEL_NAME = /^(?=[^-]*-)[a-z0-9][a-z0-9._-]{0,127}$/;

async function runStories(dir: string, o: RunOptions, proxy: { now?: ApiProxy }): Promise<void> {
  const model = o.model ?? process.env.SPL_BENCH_MODEL;
  if (!model)
    throw new Refused("SPL_BENCH_MODEL is not set: the model is never taken from settings");
  // The CLI sends a short name, or one with a suffix, as another name: the proxy would refuse every
  // request (S-049, docs/bench/run.md "The model").
  if (!MODEL_NAME.test(model))
    throw new Refused(
      `SPL_BENCH_MODEL must be the model's full name (lower case, digits, ".", "_", "-", with a "-"), not ${JSON.stringify(model)}`,
    );
  const timeoutMs = Number(o.timeout) * 1000;
  if (!(timeoutMs > 0))
    throw new Refused(`--timeout must be a number of seconds, not ${o.timeout}`);
  const prepFile = join(dir, "prepare.json");
  if (!lstatSync(prepFile, { throwIfNoEntry: false })?.isFile())
    throw new Refused(`${prepFile} is missing`);
  const prep = prepareSchema.safeParse(JSON.parse(readFileSync(prepFile, "utf8")));
  if (!prep.success) throw new Refused(`prepare.json does not validate: ${prep.error.message}`);
  const p = prep.data;
  // Fixed when the replica was prepared (S-031): a run cannot forget or change them.
  const rounds = p.review_rounds ?? rv.DEFAULT_ROUNDS;
  // The image is checked before anything is made: its ID must be the one prepare recorded.
  let image: { id: string; user: string } | undefined;
  if (o.container !== undefined) {
    if (o.claude !== undefined) throw new Refused("--claude does not apply with --container");
    if (p.image_digest === null) throw new Refused("the replica was prepared without --container");
    // The real key goes to the proxy only, which forwards to the one API host (S-038).
    if (!KEY_SHAPE.test(process.env.ANTHROPIC_API_KEY ?? ""))
      throw new Refused(
        "--container needs ANTHROPIC_API_KEY, printable with no space: the proxy adds it",
      );
    if (process.env.ANTHROPIC_BASE_URL !== undefined)
      throw new Refused("--container refuses ANTHROPIC_BASE_URL: the proxy names the API host");
    image = { id: imageId(o.container), user: containerUser() };
    guardSignals();
    if (image.id !== p.image_digest)
      throw new Refused(
        `the image ${o.container} is ${image.id}, not prepare.json's ${p.image_digest}`,
      );
  } else if (p.image_digest !== null) {
    throw new Refused("the replica was prepared for a container: run it with --container");
  }
  for (const name of ["runs", "records"]) {
    if (lstatSync(join(dir, name), { throwIfNoEntry: false }))
      throw new Refused("the replica has a run already");
  }
  const report = validateBenchmark(o.benchmark, o.repo);
  const b = report.benchmark;
  if (!b || report.problems.length > 0) throw new Refused("the benchmark does not validate");
  if (b.id !== p.benchmark.id || b.repository.commit !== p.benchmark.commit) {
    throw new Refused(`the replica was prepared from ${p.benchmark.id} at ${p.benchmark.commit}`);
  }
  const ws = join(dir, "workspace");
  const harness = join(dir, "harness.git");
  const heads = [workspaceHead(ws), run(harness, ["rev-parse", "HEAD"])];
  if (heads.some((h) => h !== p.start_commit))
    throw new Refused("the workspace's HEAD is not the prepared start commit");
  const governance = join(dir, "governance");
  const sprint = p.condition !== "baseline";
  const owned: Owned = { files: new Map(), folders: [b.visible_folder] };
  if (sprint) {
    owned.folders.push(".sprint");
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
    const managed = managedSettings();
    if (managed.length > 0) {
      throw new Refused(`a Claude Code managed folder would reach the run: ${managed.join(", ")}`);
    }
  };
  checkGovernance();
  // The reviewer's definition, read once the governance's hashes are checked (S-031 AC1).
  const reviewer = join(governance, "review", "reviewer.md");
  const agents =
    ROWS[p.condition]?.review && rounds > 0
      ? rv.reviewerAgents(readFileSync(reviewer, "utf8"))
      : undefined;
  // A review round's Definition of Done command gets no more time than the writer's Stop hook
  // (S-050): the timeout in the writer's settings, checked with the governance above.
  const dodMs =
    agents && ROWS[p.condition]?.stop
      ? Math.min(timeoutMs, stopDeadline(join(governance, "writer", "settings.json")) * 1000)
      : timeoutMs;
  if (JSON.stringify(hashTree(ws, [".git"])) !== JSON.stringify(p.hashes.workspace))
    throw new Refused("the workspace does not match prepare.json");
  const shared: Bind[] = [{ path: ws }, { path: governance, readonly: true }];
  if (image) {
    mounts(shared); // a link or an unmountable path is refused before any story
    proxy.now = await startProxy(image.id, image.user, model);
  }
  mkdirSync(join(dir, "runs"));
  const template = new URL("../../templates/sprint/workflow.yaml", import.meta.url);
  makeRecords(dir, o.benchmark, b, readFileSync(template, "utf8"));
  for (const s of b.stories) {
    checkGovernance();
    // A link at runs/ would send this story's folders outside the replica (#122 item 9).
    if (!lstatSync(join(dir, "runs")).isDirectory()) throw new Refused("runs/ is not a folder");
    if (proxy.now && !proxy.now.running()) throw new Refused("the model API proxy has stopped");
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
    start = startCommit(ws, harness, start, s.id, [...owned.files.keys()]);
    const expect = join(runDir, "expect.json");
    writeFileSync(expect, JSON.stringify(sprint ? sprintHashes(ws) : {}));

    const writerPrompt = prompt(p.condition, b, s, text);
    // Every run of the story: the same container arguments but for name, HOME and command (AC2,
    // AC4). A DoD command (`dod`) keeps its output's tail; on the host it gets no key or proxy.
    const agent = async (what: string, home: string, env: Env, command: string[], dod = false) => {
      const tail = dod ? rv.OUTPUT_LIMIT : 0;
      if (!image || !proxy.now) {
        const [program, ...args] =
          command[0] === "claude" ? [o.claude ?? "claude", ...command.slice(1)] : command;
        const own = dod ? without(env) : env;
        return runClaude(program as string, args, own, ws, dod ? dodMs : timeoutMs, { tail });
      }
      // Only LANG by name: the key, the base URL and the proxy variables stay on the host, and
      // the agent gets the dummy key and the proxy's URL (S-038).
      const byName = env.LANG === undefined ? [] : ["LANG"];
      const host = new Set(PASSED);
      const set = Object.entries({ ...env, ...agentApi() }).filter(
        ([k]) => !host.has(k) || k in agentApi(),
      );
      const name = containerName(what);
      const binds = [...shared, { path: home }, { path: expect, readonly: true, file: true }];
      const docker = runArgs({
        ...{ name, user: image.user, binds, workdir: ws, byName, image: image.id },
        network: { name: proxy.now.internal, dns: AGENT_DNS },
        ...{ env: Object.fromEntries(set), command },
      });
      // From `/`, by absolute path: never a `docker` in the workspace (B1, round 1 of #130).
      await settleSignals(); // a signal received during the host steps stops the run here
      const kill = () => killContainer(name);
      const start = (pid: number | undefined) => track(name, pid);
      const out = await runClaude(
        dockerClient(),
        docker,
        process.env as Env, // no value passes but LANG (S-038)
        "/",
        dod ? dodMs : timeoutMs,
        { onTimeout: kill, onStart: start, tail },
      );
      removeContainer(name); // before any host step: nothing of the run is left running
      return out;
    };
    // A folder the agent made unreadable must not hide its changes, and no file it left keeps a
    // setuid or setgid bit on the host (GNU chmod -R follows no link).
    const giveBack = (...m: string[]) => spawnSync("chmod", ["-R", "u+rwX,ug-s", "--", ws, ...m]);

    const home = join(runDir, "home");
    const { args, env } = launch(dir, model, writerPrompt, home, expect);
    const startedAt = now();
    const t0 = Date.now();
    const out = await agent(s.id, home, env, ["claude", ...args]);
    const wall = Date.now() - t0;
    giveBack();
    const recorded = recordRun(dir, runDir, s.id, out.stdout, out.timedOut, "writer");

    // Review rounds (S-031), then the boundary commit.
    const later: { run: { ledger_run: boolean }; recorded: ReturnType<typeof recordRun> }[] = [];
    /** A review or rework run in `runs/S-NNN/<folder>`, recorded as the writer's is. */
    const extra = async (folder: string, role: "reviewer" | "rework", text: string) => {
      const at = join(runDir, folder);
      const own = makeHome(at);
      const l = launch(dir, model, text, own, expect);
      if (role === "reviewer") {
        l.args[l.args.indexOf("--settings") + 1] = NO_HOOKS;
        l.args.splice(l.args.length - 2, 0, "--agents", agents as string, "--agent", "reviewer");
      }
      const [started_at, t] = [now(), Date.now()];
      const r = await agent(`${s.id}-${folder}`, own, l.env, ["claude", ...l.args]);
      const wall_time_ms = Date.now() - t;
      giveBack();
      const rec = recordRun(dir, at, s.id, r.stdout, r.timedOut, role);
      const { stop_hook_errors: _, ...fields } = rec.fields;
      const entry = {
        ...{ started_at, wall_time_ms, exit_code: r.exitCode, timed_out: r.timedOut },
        invalid_json: !isJson(r.stdout),
        ...fields,
        files: fields.files.map((f) => ({ ...f, path: `${folder}/${f.path}` })),
      };
      later.push({ run: entry, recorded: rec });
      return { out: r, run: entry };
    };
    const row = ROWS[p.condition] as (typeof ROWS)[string];
    const review = {
      rounds_limit: row.review ? rounds : 0,
      not_run: row.review
        ? rounds === 0
          ? "the replica was prepared with no review rounds"
          : null
        : `the condition ${p.condition} has no review rounds`,
      rounds: [] as Round[],
    };
    const copy = join(dir, "review-copy");
    const commands = row.stop ? [testCommand(b, s), regressionCommand(b)] : [];
    for (let r = 1; r <= review.rounds_limit; r++) {
      let diff = "";
      let why = rv.keep(ws, copy);
      try {
        if (!why) diff = reviewDiff(harness, start, s.id);
      } catch {
        why = "the work tree cannot be committed for the review diff"; // S-028: an empty nested repo
      }
      if (why) {
        review.not_run = r === 1 ? why : `round ${r}: ${why}`;
        break;
      }
      const dod: rv.DodOutput[] | null = commands.length > 0 ? [] : null;
      // Each Definition of Done command in a HOME of its own, where it writes its report.
      for (const [i, command] of commands.entries()) {
        const own = makeHome(join(runDir, `dod-${r}-${i + 1}`));
        const shell = ["/bin/sh", "-c", `exec 2>&1\n${command}`];
        const dodEnv = launch(dir, model, "", own, expect).env;
        const d = await agent(`${s.id}-dod-${r}`, own, dodEnv, shell, true);
        giveBack(own);
        dod?.push({ command, output: d.stdout, exit_code: d.exitCode, report: rv.readReport(own) });
      }
      const reviewed = await extra(`review-${r}`, "reviewer", rv.reviewPrompt(text, diff, dod));
      const reverted = rv.putBack(ws, copy); // throws, and stops the run, if it cannot
      const verdict = rv.parseVerdict(reviewed.out.stdout, reviewed.out.exitCode);
      const blocked = verdict.blockers.length > 0 && r < review.rounds_limit;
      const rework = blocked
        ? (await extra(`rework-${r}`, "rework", rv.reworkPrompt(writerPrompt, verdict.blockers)))
            .run
        : null;
      review.rounds.push({
        round: r,
        definition_of_done: dod?.map(({ command, exit_code }) => ({ command, exit_code })) ?? null,
        review: reviewed.run,
        verdict,
        reverted,
        rework,
      });
      if (!blocked) break;
    }
    rv.drop(copy);

    let boundary: string | null = null;
    try {
      const sha = commit(harness, start, `Boundary of ${s.id}`, []);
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
      invalid_json: !isJson(out.stdout),
      restored: { differences: restored.differences, agent_ledger_lines: restored.ledger.length },
      ...recorded.fields,
      review: {
        ...review,
        by_role: {
          writer: costOf([recorded.fields]),
          reviewer: costOf(review.rounds.map((x) => x.review)),
          rework: costOf(review.rounds.flatMap((x) => (x.rework ? [x.rework] : []))),
        },
      },
    };
    manifestSchema.parse(manifest);
    // Only now: a manifest the schema refuses leaves no run line (a throw writing it still can).
    manifest.ledger_run = recorded.appendRun(); // false where no manifest can be written
    for (const x of later) x.run.ledger_run = x.recorded.appendRun();
    if (recorded.writable)
      writeFresh(join(runDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    else console.error(`${s.id}: ${recorded.why}: no manifest written`);
    // Restore before the next story (and after the last one, so the workspace ends restored).
    remove(join(ws, ".git"));
    restored = restore(ws, owned, before);
    // Always removed: a file the agent left there must not read like lines copied here.
    if (recorded.writable) remove(join(runDir, "agent-ledger.jsonl"));
    if (recorded.writable && restored.ledger.length > 0) {
      writeFresh(join(runDir, "agent-ledger.jsonl"), `${restored.ledger.join("\n")}\n`);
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

/**
 * Commits the work tree in harness.git with `parent`, attributes and filters off. The runner's
 * files in `owned` (the start commit's, all present) are added even where an ignore rule of the
 * agent matches them.
 */
function commit(harness: string, parent: string, message: string, owned: string[]): string {
  // A gitlink in the index makes `add` run `git status` in the agent's nested repository.
  const links = run(harness, ["ls-files", "-z", "-s"])
    .split("\0")
    .filter((e) => e.startsWith("160000 "))
    .map((e) => e.slice(e.indexOf("\t") + 1));
  if (links.length > 0) run(harness, ["update-index", "--force-remove", "--", ...links]);
  run(harness, ["add", "--all"]);
  if (owned.length > 0)
    run(harness, ["add", "--force", "--", ...owned], { GIT_LITERAL_PATHSPECS: "1" });
  const tree = run(harness, ["write-tree"]);
  return run(harness, ["commit-tree", tree, "-p", parent, "-m", message], IDENTITY);
}

/** The story's start commit, and a fresh workspace `.git` on it. */
function startCommit(ws: string, harness: string, parent: string, id: string, owned: string[]) {
  const sha = commit(harness, parent, `test(${id}): the story and its visible tests`, owned);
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
    "--no-recurse-submodules",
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
    // Relative PATH entries would find a program the agent left in the workspace (#130 R2-3).
    process.env.PATH = absolutePath(process.env.PATH);
    await runReplica(resolve(dir), { ...o, benchmark: resolve(o.benchmark) });
    await settleSignals(); // a signal during the last story's host steps still exits 128 + n
    return 0;
  } catch (err) {
    console.error(`✗ spl bench run: ${(err as Error).message}`);
    return 1;
  }
}
