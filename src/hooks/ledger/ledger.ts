import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

/** Token counts of a session, summed over its API messages. */
export interface Tokens {
  input: number;
  output: number;
  cache_creation: number;
  cache_read: number;
  total: number;
}

/** One line of `.sprint/ledger.jsonl`. S-017 publishes the schema. */
export interface LedgerLine {
  session_id: string;
  story: string | null;
  reason: string | null;
  ended_at: string;
  duration_s: number | null;
  tokens: Tokens | null;
}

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
/** Bytes of subagent transcripts read in all, so that SessionEnd stays within its budget. */
const MAX_SUBAGENT_BYTES = 256 * 1024 * 1024;

/** Every `agent-*.jsonl` file below `dir`, sorted, without following symbolic links. */
function agentFilesBelow(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...agentFilesBelow(path));
    else if (entry.isFile() && /^agent-.*\.jsonl$/.test(entry.name)) found.push(path);
  }
  return found.sort();
}

/**
 * The subagent transcripts of a session: every `agent-*.jsonl` below `<session>/subagents/`,
 * which in Claude Code 2.1.331 holds subagents and Workflow agents (`workflows/<runId>/`).
 */
function subagentFiles(path: string): string[] {
  const subagents = join(dirname(path), basename(path, ".jsonl"), "subagents");
  try {
    return lstatSync(subagents).isDirectory() ? agentFilesBelow(subagents) : [];
  } catch {
    return [];
  }
}

/** A regular file's text, refusing anything else or anything over the size cap. */
function readTranscript(file: string, maxBytes = MAX_TRANSCRIPT_BYTES): string {
  const stat = statSync(file);
  if (!stat.isFile()) throw new Error(`${file} is not a regular file`);
  if (stat.size > maxBytes) throw new Error(`${file} is too large`);
  return readFileSync(file, "utf8");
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
      text = readTranscript(file, Math.min(budget, MAX_TRANSCRIPT_BYTES));
    } catch {
      continue;
    }
    budget -= Buffer.byteLength(text);
    add(file, text, false);
  }
  tokens.total = tokens.input + tokens.output + tokens.cache_creation + tokens.cache_read;
  return { tokens, startedMs };
}

/**
 * Appends one line to the ledger with a single write. If the file does not end with a newline
 * (an earlier write was cut short), one is written first, so lines never merge.
 */
export function appendLedgerLine(file: string, line: LedgerLine): void {
  const text = `${JSON.stringify(line)}\n`;
  // No symlinks: the ledger must be a regular file, never a link to another file.
  const flags = constants.O_RDWR | constants.O_APPEND | constants.O_CREAT;
  const fd = openSync(file, flags | (constants.O_NOFOLLOW ?? 0), 0o644);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new Error(
        `${file} is not a regular file with a single link (copy it to a new file to break a hard link)`,
      );
    }
    let prefix = "";
    const size = stat.size;
    if (size > 0) {
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] !== 0x0a) prefix = "\n";
    }
    writeSync(fd, prefix + text);
  } finally {
    closeSync(fd);
  }
}
