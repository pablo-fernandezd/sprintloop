import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendLine } from "../../ledger/file.js";
import type { SessionLine } from "../../ledger/schema.js";

/** Token counts of a session, summed over its API messages. */
export type Tokens = {
  input: number;
  output: number;
  cache_creation: number;
  cache_read: number;
  total: number;
};

/** One session line of `.sprint/ledger.jsonl` (schema: `src/ledger/ledger.schema.json`). */
export type LedgerLine = SessionLine;

export interface TranscriptSummary {
  tokens: Tokens;
  /** Earliest entry time, in ms since the epoch, if any entry has one. */
  startedMs: number | undefined;
}

/** A token count: a non-negative safe integer, anything else counts as 0. */
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Transcript files larger than this are not read (the agent can write them). */
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;
/** Caps on what a subagent can put on the committed session line (S-025). */
const MAX_AGENTS = 1000;
const MAX_NAME = 200;
const MAX_MODELS = 50;
/** Bytes of subagent transcripts read in all, so that SessionEnd stays within its budget. */
const MAX_SUBAGENT_BYTES = 256 * 1024 * 1024;

/** Every `agent-*.jsonl` file below `dir`, sorted, without following symbolic links. */
function agentFilesBelow(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) for (const f of agentFilesBelow(path)) found.push(f);
    else if (entry.isFile() && /^agent-.*\.jsonl$/.test(entry.name)) found.push(path);
  }
  return found.sort();
}

/**
 * The subagent transcripts of a session: every `agent-*.jsonl` below `<session>/subagents/`,
 * which in Claude Code 2.1.331 holds subagents and Workflow agents (`workflows/<runId>/`).
 * Each is named by its real path, which `readTranscript` compares with the file it opened.
 */
function subagentFiles(path: string): string[] {
  try {
    const session = join(realpathSync.native(dirname(path)), basename(path, ".jsonl"));
    const subagents = join(session, "subagents");
    if (!lstatSync(session).isDirectory()) return [];
    return lstatSync(subagents).isDirectory() ? agentFilesBelow(subagents) : [];
  } catch {
    return [];
  }
}

/**
 * A regular file's text, refusing anything else or anything over the size cap. The file is
 * checked and read through one descriptor, and no byte past the size checked is read: what is
 * appended meanwhile is left out. `own` is for a subagent's file, named by its real path: it must
 * have one link and is opened without following a symlink, and on Linux the open file must still
 * be at that path, so a folder replaced by a link since it was listed is not read.
 */
function readTranscript(file: string, maxBytes = MAX_TRANSCRIPT_BYTES, own = false): string {
  // O_NONBLOCK: opening a FIFO must not wait for its writer.
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (own ? constants.O_NOFOLLOW : 0);
  const fd = openSync(file, flags);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${file} is not a regular file`);
    if (own && stat.nlink !== 1) throw new Error(`${file} has more than one link`);
    if (own && process.platform === "linux" && readlinkSync(`/proc/self/fd/${fd}`) !== file) {
      throw new Error(`${file} is not where it was listed`);
    }
    if (stat.size > maxBytes) throw new Error(`${file} is too large`);
    const bytes = Buffer.alloc(stat.size);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, length);
      if (read === 0) break; // the file shrank
      length += read;
    }
    return bytes.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

/**
 * Sums the usage of the `assistant` entries of a session transcript and its subagents. Claude
 * Code writes one line per content block, each with the whole message's usage, so each message
 * (by `message.id`) counts once. Lines that are not JSON, such as a truncated last line, are
 * skipped, and so is a subagent file that cannot be read. `startedMs` comes from the main
 * transcript only. Throws if the main transcript cannot be read.
 */
export function summarizeTranscript(path: string): TranscriptSummary {
  const tokens: Tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
  const seen = new Set<string>();
  let startedMs: number | undefined;
  const add = (file: string, text: string, main: boolean) => {
    for (const line of text.split("\n")) {
      let entry: { type?: unknown; timestamp?: unknown; uuid?: unknown; message?: unknown };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      if (entry === null || typeof entry !== "object") continue;
      const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
      if (main && Number.isFinite(time) && (startedMs === undefined || time < startedMs)) {
        startedMs = time;
      }
      const message = entry.message as { id?: unknown; usage?: Record<string, unknown> } | null;
      if (entry.type !== "assistant" || typeof message?.usage !== "object" || !message.usage) {
        continue;
      }
      const key = typeof message.id === "string" ? message.id : `${file}:${String(entry.uuid)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tokens.input += count(message.usage.input_tokens);
      tokens.output += count(message.usage.output_tokens);
      tokens.cache_creation += count(message.usage.cache_creation_input_tokens);
      tokens.cache_read += count(message.usage.cache_read_input_tokens);
    }
  };
  add(path, readTranscript(path), true);
  let budget = MAX_SUBAGENT_BYTES;
  for (const file of subagentFiles(path)) {
    let text: string;
    try {
      text = readTranscript(file, Math.min(budget, MAX_TRANSCRIPT_BYTES), true);
    } catch {
      continue;
    }
    budget -= Buffer.byteLength(text);
    add(file, text, false);
  }
  tokens.total = tokens.input + tokens.output + tokens.cache_creation + tokens.cache_read;
  return { tokens, startedMs };
}

/** One subagent of a session, from its transcript and the meta file next to it (S-025). */
export interface SubagentSummary {
  agentId: string;
  /** The meta file's `agentType`, or null when the file is missing or says nothing. */
  agentType: string | null;
  tokens: Tokens;
  /** The same tokens split by the model each message names. */
  models: Record<string, Tokens>;
}

const emptyTokens = (): Tokens => ({
  input: 0,
  output: 0,
  cache_creation: 0,
  cache_read: 0,
  total: 0,
});

/** The `agentType` of a subagent's `agent-<id>.meta.json`, or null. */
function agentTypeOf(file: string): string | null {
  try {
    const meta = JSON.parse(readTranscript(file.replace(/\.jsonl$/, ".meta.json"), 1 << 20, true));
    const type = (meta as { agentType?: unknown } | null)?.agentType;
    return typeof type === "string" && type !== "" && type.length <= MAX_NAME ? type : null;
  } catch {
    return null;
  }
}

/**
 * Each subagent of the session whose main transcript is `path`, with its own tokens: each
 * message (by `message.id`) once, split by `message.model`. A file that cannot be read is skipped.
 */
export function summarizeSubagents(path: string): SubagentSummary[] {
  const out: SubagentSummary[] = [];
  let budget = MAX_SUBAGENT_BYTES;
  for (const file of subagentFiles(path)) {
    const agentId = basename(file, ".jsonl").replace(/^agent-/, "");
    if (agentId === "" || agentId.length > MAX_NAME || out.length >= MAX_AGENTS) continue;
    let text: string;
    try {
      text = readTranscript(file, Math.min(budget, MAX_TRANSCRIPT_BYTES), true);
    } catch {
      continue;
    }
    budget -= Buffer.byteLength(text);
    const tokens = emptyTokens();
    const models = new Map<string, Tokens>();
    const seen = new Set<string>();
    for (const line of text.split("\n")) {
      let entry: { type?: unknown; uuid?: unknown; message?: unknown };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      const message = (entry as typeof entry | null)?.message as {
        id?: unknown;
        model?: unknown;
        usage?: Record<string, unknown>;
      } | null;
      if (entry?.type !== "assistant" || typeof message?.usage !== "object" || !message.usage) {
        continue;
      }
      const key = typeof message.id === "string" ? message.id : `uuid:${String(entry.uuid)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const named = typeof message.model === "string" && message.model.length <= MAX_NAME;
      let name = named && message.model ? (message.model as string) : "unknown";
      // Past the cap, every further model is counted under `unknown`.
      if (!models.has(name) && models.size >= MAX_MODELS) name = "unknown";
      const model = models.get(name) ?? emptyTokens();
      models.set(name, model);
      for (const t of [tokens, model]) {
        t.input += count(message.usage.input_tokens);
        t.output += count(message.usage.output_tokens);
        t.cache_creation += count(message.usage.cache_creation_input_tokens);
        t.cache_read += count(message.usage.cache_read_input_tokens);
        t.total = t.input + t.output + t.cache_creation + t.cache_read;
      }
    }
    out.push({ agentId, agentType: agentTypeOf(file), tokens, models: Object.fromEntries(models) });
  }
  return out;
}

/** Appends one session line to the ledger (S-014), through the shared writer of S-017. */
export const appendLedgerLine: (file: string, line: LedgerLine) => void = appendLine;
