import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { warn } from "../security/common.js";
import { type GateLine, type LedgerLine, parseLedgerLine, type ReviewRoundLine } from "./schema.js";

export const ledgerPath = (root: string) => join(root, ".sprint", "ledger.jsonl");

/**
 * Appends one line to the ledger with a single write. The line must match the schema. If the file
 * does not end with a newline (an earlier write was cut short), one is written first, so lines
 * never merge. A symlink as the ledger or as the folder that holds it (`.sprint`), or a hard link,
 * is refused.
 */
export function appendLine(file: string, line: LedgerLine | ReviewRoundLine): void {
  const parsed = parseLedgerLine(line);
  if (!parsed.ok)
    throw new Error(`refused a ledger line that does not match the schema: ${parsed.error}`);
  const text = `${JSON.stringify(line)}\n`;
  const folder = dirname(file);
  if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`refusing ${file}: ${folder} is a link (links are refused)`);
  }
  const flags = fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT;
  const fd = fs.openSync(file, flags | (fs.constants.O_NOFOLLOW ?? 0), 0o644);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) {
      throw new Error(
        `${file} is not a regular file with a single link (copy it to a new file to break a hard link)`,
      );
    }
    let prefix = "";
    if (stat.size > 0) {
      const last = Buffer.alloc(1);
      fs.readSync(fd, last, 0, 1, stat.size - 1);
      if (last[0] !== 0x0a) prefix = "\n";
    }
    fs.writeSync(fd, prefix + text);
  } finally {
    fs.closeSync(fd);
  }
}

export interface LedgerProblem {
  /** 1-based line number, or 0 for the file itself. */
  line: number;
  message: string;
  /** The kind of a line that does not match its schema; absent when the kind is not known. */
  kind?: string;
}

/**
 * Reads the ledger: the lines of known kinds (review rounds apart, in `rounds`), and a problem for
 * each line that is not valid JSON or does not match the schema. Lines of unknown kinds are
 * skipped. A missing ledger is empty; one that is not a regular file is a problem.
 */
export function readLedger(file: string): {
  lines: LedgerLine[];
  rounds: ReviewRoundLine[];
  problems: LedgerProblem[];
} {
  const lines: LedgerLine[] = [];
  const rounds: ReviewRoundLine[] = [];
  const problems: LedgerProblem[] = [];
  let rows: string[];
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error("not a regular file");
    rows = fs.readFileSync(file, "utf8").split("\n");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { lines, rounds, problems };
    return { lines, rounds, problems: [{ line: 0, message: (err as Error).message }] };
  }
  if (rows.at(-1) === "") rows.pop();
  rows.forEach((row, index) => {
    let value: unknown;
    try {
      value = JSON.parse(row);
    } catch {
      problems.push({ line: index + 1, message: "not valid JSON" });
      return;
    }
    const parsed = parseLedgerLine(value);
    if (!parsed.ok) {
      const kind = parsed.kind === undefined ? {} : { kind: parsed.kind };
      problems.push({ line: index + 1, message: parsed.error, ...kind });
    } else if (parsed.line?.kind === "review_round") {
      rounds.push(parsed.line as ReviewRoundLine);
    } else if (parsed.line) lines.push(parsed.line as LedgerLine);
  });
  return { lines, rounds, problems };
}

/** A failed gate, as `recordGateFailures` takes it. */
export interface GateFailure {
  gate: string;
  story: string;
  command: string;
  manual: boolean;
  from?: string;
  to?: string;
}

/**
 * Appends one `gate` line per failure, each with its own write, when the project has `.sprint/`.
 * A write that fails prints one warning on stderr and stops; it never throws, so the gate's
 * verdict, messages and exit code stay as they are.
 */
export function recordGateFailures(root: string, failures: GateFailure[]): void {
  try {
    const sprint = join(root, ".sprint");
    if (failures.length === 0 || !fs.existsSync(sprint) || !fs.statSync(sprint).isDirectory())
      return;
    const at = new Date().toISOString();
    for (const f of failures) {
      const line: GateLine = { kind: "gate", ...f, at, ok: false };
      appendLine(ledgerPath(root), line);
    }
  } catch (err) {
    warn(`Sprintloop did not record the gate failure in the ledger: ${(err as Error).message}`);
  }
}
