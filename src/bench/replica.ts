// Checks the records of a replica folder against the schemas in records.ts.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { Problem } from "../model/load.js";
import { STORY_ID } from "../model/schema.js";
import { manifestSchema, prepareSchema, resultSchema } from "./records.js";
import { zodProblems } from "./validate.js";

/** Reads a regular file without following a symlink: undefined when missing, null when refused. */
function readRecord(file: string, problems: Problem[]): string | undefined | null {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isFile()) return readFileSync(file, "utf8");
  if (stat) problems.push({ file, message: "must be a regular file, not a symlink or a folder" });
  return stat ? null : undefined;
}

/** Checks one JSON record, and returns its `story` when it has one, valid or not. */
function check(file: string, text: string, schema: z.ZodType, problems: Problem[], line = "") {
  const at = (field: string) => (line && field ? `${line}: ${field}` : line || field);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    problems.push({ file, field: line, message: `is not JSON: ${(err as Error).message}` });
    return undefined;
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    for (const p of zodProblems(file, result.error))
      problems.push({ ...p, field: at(p.field ?? "") });
  }
  const story = (value as { story?: unknown } | null)?.story;
  return typeof story === "string" ? story : undefined;
}

export function validateReplica(dir: string) {
  const problems: Problem[] = [];
  const report = { problems, manifests: 0, results: 0 };
  const prepare = join(dir, "prepare.json");
  const text = readRecord(prepare, problems);
  if (text === undefined) problems.push({ file: prepare, message: "does not exist" });
  else if (text !== null) check(prepare, text, prepareSchema, problems);

  const runs = join(dir, "runs");
  const stat = lstatSync(runs, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) problems.push({ file: runs, message: "must be a folder" });
  for (const id of stat?.isDirectory() ? readdirSync(runs).sort() : []) {
    const file = join(runs, id, "manifest.json");
    const folder = STORY_ID.test(id) && lstatSync(join(runs, id)).isDirectory();
    const manifest = folder ? readRecord(file, problems) : undefined;
    if (manifest === null) continue;
    if (manifest === undefined) {
      problems.push({ file, message: "does not exist, or the folder is not named after a story" });
      continue;
    }
    report.manifests++;
    const story = check(file, manifest, manifestSchema, problems);
    if (story !== undefined && story !== id) {
      problems.push({ file, field: "story", message: `must be ${id}, the folder's name` });
    }
  }

  const seen = new Set<string>();
  const lines = readRecord(join(dir, "results.jsonl"), problems)?.split("\n") ?? [];
  for (const [i, line] of lines.entries()) {
    if (line.trim() === "") continue;
    report.results++;
    const file = join(dir, "results.jsonl");
    const story = check(file, line, resultSchema, problems, `line ${i + 1}`);
    if (story !== undefined && seen.has(story)) {
      problems.push({ file, field: `line ${i + 1}`, message: `a second line for ${story}` });
    }
    if (story !== undefined) seen.add(story);
  }
  return report;
}
