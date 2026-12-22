// Records a story's run (S-036): copies its transcripts, sums its model usage, flags Stop hook
// errors and appends a run line to the replica's records ledger (docs/bench/run.md). Whatever
// the agent left in its folders, recording never throws: an entry it cannot read or write is
// listed as missing, with a reason that names no host path.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { addRunText, parseResult } from "../cli/ledger.js";
import { parseFrontMatter } from "../model/frontmatter.js";
import type { Benchmark } from "./benchmark.js";
import { sha256 } from "./prepare.js";

const MiB = 1024 * 1024;
/** A transcript larger than this is not copied: an hour's session is a few MiB. */
export const FILE_LIMIT = 64 * MiB;
/** Copies stop once a story's transcripts would pass this, so a run cannot fill the disk. */
export const STORY_LIMIT = 256 * MiB;
/** What a run's `files` lists of its transcripts: at most this many, and paths of these bytes. */
export const ENTRY_LIMIT = 1000;
export const PATHS_LIMIT = MiB / 2;

type Kind = "result" | "transcript" | "subagent_transcript";
export type FileEntry =
  | { kind: Kind; path: string; sha256: string }
  | { kind: Kind; path: string; missing: string };

const LINK = "a symbolic link: never followed";
const NOT_FILE = "not a regular file";
const NOT_FOLDER = "not a folder";
const SAME_PATH = "another name reads as the same path";

/** Removes a path without following a link. */
const remove = (path: string) => rmSync(path, { recursive: true, force: true });

/** Writes `bytes` at `path`, first removing any link, file or folder the agent left there. */
export function writeFresh(path: string, bytes: string | Buffer): void {
  remove(path);
  writeFileSync(path, bytes, { flag: "wx" });
}

/** An error's code, never its message: messages hold host paths, and the records are public. */
const reason = (what: string, err: unknown) =>
  `${what} (${(err as NodeJS.ErrnoException).code ?? "error"})`;

/** The lstat of `path`, undefined when it is absent, or why it cannot be read. */
function stat(path: Buffer): Stats | undefined | string {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (err) {
    return reason("cannot be read", err);
  }
}

/** Why an entry is not a folder to walk (a link, a file, unreadable), or undefined. */
function notFolder(s: Stats | string): string | undefined {
  if (typeof s === "string") return s;
  if (s.isDirectory()) return undefined;
  return s.isSymbolicLink() ? LINK : NOT_FOLDER;
}

/** The bytes of a regular file, read without following a link, or why they were not read. */
function readNoFollow(path: Buffer, budget: number): Buffer | string {
  try {
    return readFile(path, budget);
  } catch (err) {
    return reason("cannot be read", err); // gone, or unreadable: the agent's folder
  }
}

function readFile(path: Buffer, budget: number): Buffer | string {
  const before = lstatSync(path);
  if (before.isSymbolicLink()) return LINK;
  if (!before.isFile()) return NOT_FILE; // a FIFO, a socket or a device is never opened
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ELOOP" ? LINK : reason("cannot be read", err);
  }
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.ino !== before.ino || s.dev !== before.dev) return NOT_FILE;
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(MiB, FILE_LIMIT + 1 - size));
      const n = chunk.length === 0 ? 0 : readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      chunks.push(chunk.subarray(0, n));
      size += n;
      if (size > FILE_LIMIT) return "larger than the 64 MiB limit";
      if (size > budget) return "past the story's 256 MiB limit";
    }
    return Buffer.concat(chunks);
  } finally {
    closeSync(fd);
  }
}

type Found = { kind: Kind; from: Buffer; path: string; missing?: string };
const at = (dir: Buffer, name: Buffer | string) =>
  Buffer.concat([dir, Buffer.from("/"), Buffer.from(name)]);

/**
 * The transcripts under `<home>/.claude/projects`: their kind, source and path in the run, up
 * to the limits, and how many come after them. Names are read as bytes, so a name that is not
 * UTF-8 is still read from its own file.
 */
function findTranscripts(home: string): { found: Found[]; more: number } {
  const found: Found[] = [];
  let more = 0;
  let paths = 0;
  const add = (entry: Found) => {
    paths += Buffer.byteLength(JSON.stringify(entry.path)); // as the manifest holds it: a name can need escapes
    if (more > 0 || found.length === ENTRY_LIMIT || paths > PATHS_LIMIT) more++;
    else found.push(entry);
  };
  const missing = (kind: Kind, from: Buffer, path: string, why: string) =>
    add({ kind, from, path, missing: why });
  let root = Buffer.from(home);
  for (const part of ["", ".claude", "projects"]) {
    if (part) root = at(root, part);
    const s = stat(root);
    if (s === undefined) return { found, more };
    const why = notFolder(s);
    if (why) {
      missing("transcript", root, "transcripts", why);
      return { found, more };
    }
  }
  const list = (dir: Buffer, kind: Kind, path: string): Buffer[] => {
    try {
      return readdirSync(dir, { encoding: "buffer" }).sort(Buffer.compare);
    } catch (err) {
      missing(kind, dir, path, reason("cannot be listed", err));
      return [];
    }
  };
  const sub: Kind = "subagent_transcript";
  for (const slug of list(root, "transcript", "transcripts")) {
    const slugDir = at(root, slug);
    const out = `transcripts/${slug.toString()}`;
    const s = stat(slugDir);
    // Only a link or an unreadable entry is recorded here: other files are not transcripts.
    if (s === undefined || (typeof s !== "string" && notFolder(s) === NOT_FOLDER)) continue;
    if (notFolder(s)) {
      missing("transcript", slugDir, out, notFolder(s) as string);
      continue;
    }
    for (const name of list(slugDir, "transcript", out)) {
      const from = at(slugDir, name);
      const path = `${out}/${name.toString()}`;
      if (name.toString().endsWith(".jsonl")) {
        add({ kind: "transcript", from, path });
        continue;
      }
      const session = stat(from);
      if (session === undefined || (typeof session !== "string" && session.isFile())) continue;
      if (notFolder(session)) {
        missing(sub, from, path, notFolder(session) as string);
        continue;
      }
      const agents = at(from, "subagents");
      const a = stat(agents);
      if (a === undefined) continue;
      if (notFolder(a)) {
        missing(sub, agents, `${path}/subagents`, notFolder(a) as string);
        continue;
      }
      for (const agent of list(agents, sub, `${path}/subagents`)) {
        if (agent.toString().endsWith(".jsonl"))
          add({ kind: sub, from: at(agents, agent), path: `${path}/subagents/${agent}` });
      }
    }
  }
  return { found, more };
}

/** Copies the transcripts into `runDir`; returns their entries and the copies' bytes. */
function copyTranscripts(runDir: string) {
  const entries: FileEntry[] = [];
  const copies: Array<{ kind: Kind; bytes: Buffer }> = [];
  let blocked: string | undefined;
  try {
    remove(join(runDir, "transcripts"));
    mkdirSync(join(runDir, "transcripts"));
  } catch (err) {
    blocked = reason("the transcripts folder cannot be written", err);
  }
  const used = new Set<string>();
  let budget = STORY_LIMIT;
  const { found, more } = findTranscripts(join(runDir, "home"));
  for (const t of found) {
    const seen = used.has(t.path);
    used.add(t.path);
    const got = t.missing ?? blocked ?? (seen ? SAME_PATH : readNoFollow(t.from, budget));
    if (typeof got === "string") {
      entries.push({ kind: t.kind, path: t.path, missing: got });
      continue;
    }
    try {
      mkdirSync(dirname(join(runDir, t.path)), { recursive: true });
      writeFileSync(join(runDir, t.path), got, { flag: "wx" });
    } catch (err) {
      entries.push({ kind: t.kind, path: t.path, missing: reason("cannot be written", err) });
      continue;
    }
    budget -= got.length;
    entries.push({ kind: t.kind, path: t.path, sha256: sha256(got) });
    copies.push({ kind: t.kind, bytes: got });
  }
  if (more > 0) {
    const missing = `${more} more transcript${more === 1 ? "" : "s"} neither copied nor listed: past the limit for one run`;
    entries.push({ kind: "transcript", path: "transcripts", missing });
  }
  return { entries, copies };
}

/** Attachment types the pinned CLI writes when a hook fails, is killed or times out. */
const HOOK_ERRORS = new Set([
  "hook_non_blocking_error",
  "hook_cancelled",
  "hook_error_during_execution",
]);

/** The Stop hook errors recorded in the saved transcripts, or null without a session one. */
function stopHookErrors(copies: Array<{ kind: Kind; bytes: Buffer }>): number | null {
  if (!copies.some((c) => c.kind === "transcript")) return null;
  let count = 0;
  for (const { bytes } of copies) {
    for (const line of bytes.toString("utf8").split("\n")) {
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const r = record as { type?: unknown; attachment?: { type?: unknown; hookEvent?: unknown } };
      const a = r?.type === "attachment" ? r.attachment : undefined;
      if (a?.hookEvent === "Stop" && HOOK_ERRORS.has(String(a.type))) count++;
    }
  }
  return count;
}

type Tokens = { input: number; output: number; cache_creation: number; cache_read: number };
type Usage = {
  models: Record<string, Tokens & { total: number; cost_usd: number }>;
  tokens: Tokens & { total: number };
  cost_usd: number;
};

/**
 * Each model's tokens and cost and their sums, read with `spl ledger add-run`'s parser, or why
 * there are none: no run result, no `modelUsage`, or sums that are not safe numbers.
 */
export function usage(stdout: string): Usage | string {
  if (stdout.trimEnd().includes("\n")) return "the output has more than one line"; // forged around
  let result: ReturnType<typeof parseResult>;
  try {
    result = parseResult(stdout);
  } catch (err) {
    return structuredClone((err as Error).message.slice(0, 1024)); // a copy: it can quote a forged name
  }
  if (result.modelUsage === undefined) return "the result has no modelUsage";
  if (Object.keys(result.modelUsage).some((n, i) => i >= 64 || n.length > 256))
    return "too many models, or too long a model name"; // the manifest's bound (S-031)
  const tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
  let cost = 0;
  const models: Usage["models"] = Object.create(null); // a model may be named __proto__
  for (const [name, m] of Object.entries(result.modelUsage)) {
    if (name === "") return "a model has no name";
    const t = {
      input: m.inputTokens,
      output: m.outputTokens,
      cache_creation: m.cacheCreationInputTokens,
      cache_read: m.cacheReadInputTokens,
      total: m.inputTokens + m.outputTokens + m.cacheCreationInputTokens + m.cacheReadInputTokens,
    };
    models[name] = { ...t, cost_usd: m.costUSD };
    for (const k of Object.keys(tokens) as Array<keyof typeof tokens>) tokens[k] += t[k];
    cost += m.costUSD;
  }
  const counts = [...Object.values(models).map((m) => m.total), ...Object.values(tokens)];
  if (!counts.every(Number.isSafeInteger) || !Number.isFinite(cost))
    return "a token count or cost is too large to sum";
  return { models, tokens, cost_usd: cost };
}

/** Makes `<dir>/records/.sprint/`: the benchmark's story files, their epic and a workflow. */
export function makeRecords(dir: string, folder: string, b: Benchmark, workflow: string): void {
  const sprint = join(dir, "records", ".sprint");
  mkdirSync(join(sprint, "stories"), { recursive: true });
  mkdirSync(join(sprint, "epics"));
  writeFileSync(join(sprint, "workflow.yaml"), workflow, { flag: "wx" });
  let epic = "";
  for (const s of b.stories) {
    const text = readFileSync(join(folder, s.file), "utf8");
    epic ||= String((parseFrontMatter(text).data as { epic?: unknown }).epic);
    writeFileSync(join(sprint, "stories", `${s.id}.md`), text, { flag: "wx" });
  }
  const front = stringify({ id: epic, title: b.id, stories: b.stories.map((s) => s.id) });
  writeFileSync(join(sprint, "epics", `${epic}.md`), `---\n${front}---\n`, { flag: "wx" });
}

/** The folder exists and is a folder, never through a link. */
const isFolder = (path: string) => {
  const s = stat(Buffer.from(path));
  return s !== undefined && !notFolder(s);
};

/**
 * The run folder, checked before anything is read or written in it. The agent's user can
 * remove it, replace it with a link, or take the modes of `runs/`: a link is never followed.
 * Returns why the transcripts cannot be recorded, and whether the runner can write there.
 */
function checkRunFolder(runDir: string): { lost?: string; writable: boolean } {
  const runs = stat(Buffer.from(dirname(runDir)));
  if (runs === undefined || notFolder(runs))
    return { lost: "runs/ is not a folder", writable: false };
  try {
    chmodSync(dirname(runDir), (runs as Stats).mode | 0o700);
  } catch {} // not ours to change: what follows fails into a reason
  const s = stat(Buffer.from(runDir));
  if (s !== undefined && !notFolder(s)) return { writable: true };
  const lost =
    s === undefined
      ? "the run folder was removed"
      : notFolder(s) === LINK
        ? "the run folder was a symbolic link: never followed"
        : `the run folder is ${notFolder(s)}`;
  try {
    remove(runDir); // a link is removed, never followed
    mkdirSync(runDir);
    return { lost, writable: true };
  } catch {
    return { lost: `${lost}, and could not be made again`, writable: false };
  }
}

/**
 * Records a run: saves `result.json` and the transcripts, and returns the manifest fields of
 * S-036, whether the run folder can take the manifest, and `appendRun`, which appends the run
 * line: the runner calls it only once the manifest's fields have validated. The run folder is
 * the agent's too: its modes are given back to the owner first (GNU `chmod -R` follows no
 * link), as the runner does for the workspace.
 */
export function recordRun(
  dir: string,
  runDir: string,
  story: string,
  stdout: string,
  timedOut: boolean,
  role: "writer" | "reviewer" | "rework" = "writer",
) {
  const { lost, writable } = checkRunFolder(runDir);
  let result: FileEntry = { kind: "result", path: "result.json", sha256: sha256(stdout) };
  let found: { entries: FileEntry[]; copies: Array<{ kind: Kind; bytes: Buffer }> } = {
    entries: [],
    copies: [],
  };
  if (writable) {
    spawnSync("chmod", ["-R", "u+rwX,ug-s", "--", runDir]);
    try {
      writeFresh(join(runDir, "result.json"), stdout);
    } catch (err) {
      result = { kind: "result", path: "result.json", missing: reason("cannot be written", err) };
    }
  } else result = { kind: "result", path: "result.json", missing: lost as string };
  if (lost) found.entries.push({ kind: "transcript", path: "transcripts", missing: lost });
  else found = copyTranscripts(runDir);
  const used = timedOut ? "the run timed out" : usage(stdout);
  const ok = typeof used === "string" ? undefined : used;
  const records = join(dir, "records");
  const kept = ok && (role === "writer" || stdout.length <= MiB) ? stdout : ""; // `later` holds it
  const appendRun = () =>
    writable && // no run line where the manifest cannot be written
    kept !== "" && // no usable result, or a review or rework output too large to keep
    isFolder(records) &&
    isFolder(join(records, ".sprint")) &&
    // The output held in memory, never result.json, which the agent's user can change.
    addRunText(kept, { dir: records, story, role }) === 0;
  const fields = {
    files: [result, ...found.entries],
    models: ok?.models ?? {},
    tokens: ok?.tokens ?? null,
    cost_usd: ok?.cost_usd ?? null,
    usage_error: typeof used === "string" ? used : null,
    ledger_run: false,
    stop_hook_errors: stopHookErrors(found.copies),
  };
  return { fields, writable, why: lost, appendRun };
}
