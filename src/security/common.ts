// S-043: what the security checks share. Every input is read as a regular file, and any problem
// with it fails the check (fail closed).
import { appendFileSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A check could not judge its input: it fails with this message. */
export class CheckError extends Error {}

/** What a check found: `failures` fail it; `lines` are printed and written to the summary. */
export interface CheckResult {
  title: string;
  lines: string[];
  failures: number;
}

const MAX_BYTES = 256 * 1024 * 1024;

/**
 * Control and format characters, U+2028 and U+2029, except U+200C and U+200D between two letters,
 * which some scripts need, and the U+2060 that `printable` puts in `::` and `##[`, since some lines
 * pass through it twice.
 */
export const HIDDEN =
  /(?!(?<=\p{L})(?:\u200C|\u200D)(?=\p{L})|(?<=:)\u2060(?=:)|(?<=#)\u2060(?=#\[))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Shows each hidden character as `?`, then breaks `::` and `##[`: the text stays on one line, and holds
 * no control that reorders it and no workflow command. Right-to-left letters keep their own order.
 */
export const printable = (text: string) =>
  text.replace(HIDDEN, "?").replace(/(?<=:):|(?<=#)#\[/g, "\u2060$&");

/**
 * Prints one line of a message on stdout. The messages of `spl` go through `say` or `warn`;
 * docs/security/secure-coding.md, rule 2, lists the outputs that have a rule of their own.
 */
export const say = (line = ""): void => console.log(printable(line));

/** Prints one line of a message on stderr; the test ids (`file::title`) in it stay as written. */
export function warn(line = "", ids: string[] = []): void {
  let text = printable(line);
  // The longest first: an id can hold another one.
  for (const id of ids.map(printable).sort((a, b) => b.length - a.length))
    text = text.replaceAll(id, () => id.replace(/(?<=:)\u2060(?=:)/g, ""));
  console.error(text);
}

function lstat(path: string, what: string) {
  try {
    return lstatSync(path);
  } catch {
    throw new CheckError(`The ${what} ${path} does not exist.`);
  }
}

/** Reads a regular file (no link, FIFO or folder) as UTF-8. */
export function readText(path: string, what: string): string {
  const st = lstat(path, what);
  if (!st.isFile()) throw new CheckError(`The ${what} ${path} is not a regular file.`);
  if (st.size > MAX_BYTES) throw new CheckError(`The ${what} ${path} is over 256 MB.`);
  return readFileSync(path, "utf8");
}

/** Reads a JSON file that must hold an object. */
export function readJson(path: string, what: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = JSON.parse(readText(path, what));
  } catch (e) {
    throw e instanceof CheckError ? e : new CheckError(`The ${what} ${path} is not valid JSON.`);
  }
  if (!isObject(doc)) throw new CheckError(`The ${what} ${path} does not hold a JSON object.`);
  return doc;
}

/** The files of a folder whose names end with `suffix`; at least one. */
export function filesIn(dir: string, suffix: string, what: string): string[] {
  if (!lstat(dir, `${what} folder`).isDirectory()) throw new CheckError(`${dir} is not a folder.`);
  const files = readdirSync(dir).filter((f) => f.endsWith(suffix));
  if (files.length === 0) throw new CheckError(`The ${what} folder ${dir} has no ${suffix} file.`);
  return files.sort().map((f) => join(dir, f));
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Appends the result to a job summary file, as Markdown. */
export function writeSummary(path: string | undefined, result: CheckResult): void {
  if (path === undefined) return;
  const body = result.lines.map((l) => `- ${printable(l).replace(/[<>`|*_[\]\\]/g, "\\$&")}`);
  appendFileSync(path, `### ${result.title}\n\n${body.join("\n")}\n\n`);
}
