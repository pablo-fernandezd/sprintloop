// Records a story's run (S-036): copies its transcripts, sums its model usage, flags Stop hook
// errors and appends a run line to the replica's records ledger (docs/bench/run.md).
import {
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
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { z } from "zod";
import { addRun } from "../cli/ledger.js";
import { parseFrontMatter } from "../model/frontmatter.js";
import type { Benchmark } from "./benchmark.js";
import { sha256 } from "./prepare.js";

const MiB = 1024 * 1024;
/** A transcript larger than this is not copied: an hour's session is a few MiB. */
export const FILE_LIMIT = 64 * MiB;
/** Copies stop once a story's transcripts would pass this, so a run cannot fill the disk. */
export const STORY_LIMIT = 256 * MiB;

type Kind = "result" | "transcript" | "subagent_transcript";
export type FileEntry =
  | { kind: Kind; path: string; sha256: string }
  | { kind: Kind; path: string; missing: string };

const LINK = "a symbolic link: never followed";
const NOT_FILE = "not a regular file";
const NOT_FOLDER = "not a folder";

/** Removes a path without following a link. */
const remove = (path: string) => rmSync(path, { recursive: true, force: true });

/** Writes `bytes` at `path`, first removing any link, file or folder the agent left there. */
export function writeFresh(path: string, bytes: string | Buffer): void {
  remove(path);
  writeFileSync(path, bytes, { flag: "wx" });
}

/** Why the entry at `path` is not a folder to walk, or undefined when it is one. */
function notFolder(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory()) return undefined;
  return stat?.isSymbolicLink() ? LINK : NOT_FOLDER;
}

/** The bytes of a regular file, read without following a link, or why they were not read. */
function readNoFollow(path: string, budget: number): Buffer | string {
  try {
    return readFile(path, budget);
  } catch (err) {
    return (err as Error).message; // gone, or unreadable: the agent's folder
  }
}

function readFile(path: string, budget: number): Buffer | string {
  const before = lstatSync(path);
  if (before.isSymbolicLink()) return LINK;
  if (!before.isFile()) return NOT_FILE; // a FIFO, a socket or a device is never opened
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ELOOP" ? LINK : (err as Error).message;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev) return NOT_FILE;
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

type Found = { kind: Kind; from: string; path: string; missing?: string };

/** The names in folder `dir`, sorted, or why they cannot be listed. */
function list(dir: string): string[] | string {
  try {
    return readdirSync(dir).sort();
  } catch (err) {
    return (err as Error).message;
  }
}

/** The transcripts under `<home>/.claude/projects`: their kind, source and path in the run. */
function findTranscripts(home: string): Found[] {
  const kind: Kind = "subagent_transcript";
  let root = "";
  for (const part of [home, ".claude", "projects"]) {
    root = root ? join(root, part) : part;
    if (!lstatSync(root, { throwIfNoEntry: false })) return [];
    const why = notFolder(root);
    if (why) return [{ kind: "transcript", from: root, path: "transcripts", missing: why }];
  }
  const found: Found[] = [];
  /** Lists folder `from`, or records why it cannot be walked; a missing one holds nothing. */
  const walk = (from: string, path: string, k: Kind, optional = false): string[] => {
    if (optional && !lstatSync(from, { throwIfNoEntry: false })) return [];
    const names = notFolder(from) ?? list(from);
    if (typeof names !== "string") return names;
    found.push({ kind: k, from, path, missing: names });
    return [];
  };
  for (const slug of walk(root, "transcripts", "transcript")) {
    const out = `transcripts/${slug}`;
    const slugDir = join(root, slug);
    // Only a link is recorded in place of a folder: other files here are not transcripts.
    const names = notFolder(slugDir) === NOT_FOLDER ? [] : walk(slugDir, out, "transcript");
    for (const name of names) {
      const from = join(slugDir, name);
      if (name.endsWith(".jsonl")) {
        found.push({ kind: "transcript", from, path: `${out}/${name}` });
      } else if (notFolder(from) === LINK) {
        found.push({ kind, from, path: `${out}/${name}`, missing: LINK });
      } else if (!notFolder(from)) {
        const sub = `${out}/${name}/subagents`;
        for (const agent of walk(join(from, "subagents"), sub, kind, true)) {
          if (agent.endsWith(".jsonl"))
            found.push({ kind, from: join(from, "subagents", agent), path: `${sub}/${agent}` });
        }
      }
    }
  }
  return found;
}

/** Copies the transcripts into `runDir`; returns their entries and the copies' bytes. */
function copyTranscripts(runDir: string) {
  remove(join(runDir, "transcripts"));
  const entries: FileEntry[] = [];
  const copies: Array<{ kind: Kind; bytes: Buffer }> = [];
  let budget = STORY_LIMIT;
  for (const t of findTranscripts(join(runDir, "home"))) {
    const got = t.missing ?? readNoFollow(t.from, budget);
    if (typeof got === "string") {
      entries.push({ kind: t.kind, path: t.path, missing: got });
      continue;
    }
    budget -= got.length;
    mkdirSync(dirname(join(runDir, t.path)), { recursive: true });
    writeFileSync(join(runDir, t.path), got, { flag: "wx" });
    entries.push({ kind: t.kind, path: t.path, sha256: sha256(got) });
    copies.push({ kind: t.kind, bytes: got });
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
      const a =
        (record as { type?: unknown; attachment?: { type?: unknown; hookEvent?: unknown } })
          ?.type === "attachment"
          ? (record as { attachment?: { type?: unknown; hookEvent?: unknown } }).attachment
          : undefined;
      if (a?.hookEvent === "Stop" && HOOK_ERRORS.has(String(a.type))) count++;
    }
  }
  return count;
}

const count = z.number().int().min(0);
/** The fields of a run result that the manifest's usage needs. */
const usageResult = z.object({
  type: z.literal("result"),
  session_id: z.string().min(1),
  modelUsage: z.record(
    z.string().min(1),
    z.object({
      inputTokens: count,
      outputTokens: count,
      cacheCreationInputTokens: count,
      cacheReadInputTokens: count,
      costUSD: z.number().min(0),
    }),
  ),
});

/** Each model's tokens and cost, and their sums, or undefined when `stdout` is no run result. */
function usage(stdout: string) {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const parsed = usageResult.safeParse(value);
  if (!parsed.success) return undefined;
  const tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
  let cost = 0;
  const models: Record<string, typeof tokens & { cost_usd: number }> = {};
  for (const [name, m] of Object.entries(parsed.data.modelUsage)) {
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

/** The manifest fields of S-036 for a run whose output is in `runDir/result.json`. */
export function recordRun(
  dir: string,
  runDir: string,
  story: string,
  stdout: string,
  timedOut: boolean,
) {
  const { entries, copies } = copyTranscripts(runDir);
  const files: FileEntry[] = [{ kind: "result", path: "result.json", sha256: sha256(stdout) }];
  const used = timedOut ? undefined : usage(stdout);
  const records = join(dir, "records");
  let ledgerRun = false;
  if (used && !notFolder(records) && !notFolder(join(records, ".sprint"))) {
    ledgerRun = addRun(join(runDir, "result.json"), { dir: records, story }) === 0;
  }
  return {
    files: [...files, ...entries],
    models: used?.models ?? {},
    tokens: used?.tokens ?? null,
    cost_usd: used?.cost_usd ?? null,
    ledger_run: ledgerRun,
    stop_hook_errors: stopHookErrors(copies),
  };
}
