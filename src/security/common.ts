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

/** Replaces control characters and breaks `::` and `##[`: no workflow command from an input. */
export const printable = (text: string) =>
  text.replace(/\p{Cc}/gu, "?").replace(/(?<=:):|(?<=#)#\[/g, "\u2060$&");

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
