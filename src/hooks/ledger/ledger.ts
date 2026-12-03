import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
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

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * The transcript files of a session: the main one and, beside it, `<session>/subagents/*.jsonl`
 * (Claude Code 2.1.331's layout).
 */
function transcriptFiles(path: string): string[] {
  const subagents = join(dirname(path), basename(path, ".jsonl"), "subagents");
  let extra: string[] = [];
  if (existsSync(subagents)) {
    extra = readdirSync(subagents)
      .filter((f) => f.endsWith(".jsonl"))
      .sort()
      .map((f) => join(subagents, f));
  }
  return [path, ...extra];
}

/**
 * Sums the usage of the `assistant` entries of a session transcript and its subagents. Claude
 * Code writes one line per content block, each with the whole message's usage, so each message
 * (by `message.id`) counts once. Lines that are not JSON, such as a truncated last line, are
 * skipped. Throws if the main transcript cannot be read.
 */
export function summarizeTranscript(path: string): TranscriptSummary {
  const tokens: Tokens = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
  const seen = new Set<string>();
  let startedMs: number | undefined;
  for (const file of transcriptFiles(path)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      let entry: { type?: unknown; timestamp?: unknown; uuid?: unknown; message?: unknown };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      if (entry === null || typeof entry !== "object") continue;
      const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
      if (Number.isFinite(time) && (startedMs === undefined || time < startedMs)) startedMs = time;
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
  const fd = openSync(file, "a+");
  try {
    let prefix = "";
    const size = fstatSync(fd).size;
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
