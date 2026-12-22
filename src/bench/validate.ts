// Checks a benchmark folder: `benchmark.yaml`, its story files and every file it lists.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import type { z } from "zod";
import { parseFrontMatter } from "../model/frontmatter.js";
import type { Problem } from "../model/load.js";
import { DEFAULT_STATES, storySchema } from "../model/schema.js";
import { type Benchmark, benchmarkSchema, LICENSES } from "./benchmark.js";
import { blobId, isRemote, readTree } from "./tree.js";

export interface BenchmarkReport {
  benchmark?: Benchmark;
  dependsOn: Map<string, string[]>;
  problems: Problem[];
  warnings: string[];
}

export function zodProblems(file: string, error: z.ZodError): Problem[] {
  return error.issues.map((issue) => {
    const field = issue.path.join(".");
    return field ? { file, field, message: issue.message } : { file, message: issue.message };
  });
}

/** Why a listed path is unsafe, or undefined: it must be relative, with plain `/` separated names. */
export function pathProblem(path: string): string | undefined {
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path)) return "must not be absolute";
  const parts = path.split(/[/\\]/);
  if (parts.includes("..")) return "must not have a '..' component";
  if (path.includes("\\") || parts.some((p) => p === "" || p === ".")) {
    return "must use plain names separated by /";
  }
  return undefined;
}

/** Reads a listed file without following links: every component is checked with lstat. */
export function readListed(dir: string, path: string): Buffer | string {
  const bad = pathProblem(path);
  if (bad) return bad;
  let current = dir;
  for (const part of path.split("/")) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) return "is or goes through a symlink";
    } catch {
      return "does not exist";
    }
  }
  if (!lstatSync(current).isFile()) return "is not a regular file";
  return readFileSync(current);
}

/** The text of a regular file, a link to one followed; a FIFO is refused without a wait. */
function readRegular(file: string): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("is not a regular file");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

const SECTIONS = ["Story", "Acceptance criteria"];

/** The problem with a story file's body, if it holds more than the two allowed sections. */
function bodyProblem(body: string): string | undefined {
  const headings = [
    ...body.matchAll(/^ {0,3}(#{1,2})[ \t]+(.*?)[ \t#]*$|^(\S.*)\n {0,3}(=+|-+)[ \t]*$/gm),
  ];
  const names = headings.map((h) => h[2] ?? h[3] ?? "");
  const before = body.slice(0, headings[0]?.index ?? body.length).trim();
  if (JSON.stringify(names) === JSON.stringify(SECTIONS) && before === "") return undefined;
  const found = names.map((n) => `"${n}"`).join(", ") || "none";
  return `must hold only the sections Story and Acceptance criteria, in that order, with no text before them (found: ${found})`;
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const SHARED = ["epic", "status", "risk", "sprint", "issue"] as const;

export function validateBenchmark(dir: string, repo?: string): BenchmarkReport {
  const file = join(dir, "benchmark.yaml");
  const problems: Problem[] = [];
  const warnings: string[] = [];
  const dependsOn = new Map<string, string[]>();
  let raw: unknown;
  try {
    raw = parse(readRegular(file), { logLevel: "error" });
  } catch (err) {
    return { dependsOn, problems: [{ file, message: (err as Error).message }], warnings };
  }
  const parsed = benchmarkSchema.safeParse(raw);
  if (!parsed.success) return { dependsOn, problems: zodProblems(file, parsed.error), warnings };
  const b = parsed.data;
  const add = (field: string, message: string, at = file) =>
    problems.push({ file: at, field, message });

  for (const key of ["visible_folder", "holdout_folder"] as const) {
    const bad = pathProblem(b[key]);
    if (bad) add(key, bad);
  }
  for (const key of ["config", "tests"] as const) {
    b.pinned[key].forEach((glob, i) => {
      const bad = pathProblem(glob);
      if (bad) add(`pinned.${key}.${i}`, `${glob} ${bad}`);
    });
  }

  const order = new Map<string, number>();
  b.stories.forEach((s, i) => {
    if (order.has(s.id)) add(`stories.${i}.id`, `duplicate story id ${s.id}`);
    else order.set(s.id, i);
  });
  const impossible = new Set(b.stories.filter((s) => s.impossible !== undefined).map((s) => s.id));
  const visiblePaths = new Set(b.stories.flatMap((s) => s.visible));
  const placed = new Map<string, string[]>(); // sha256 -> files a workspace receives
  const holdouts: { field: string; path: string; bytes: Buffer }[] = [];
  const place = (bytes: Buffer, path: string) => {
    const key = sha256(bytes);
    placed.set(key, [...(placed.get(key) ?? []), path]);
  };
  let reference: { id: string; data: Record<string, unknown> } | undefined;

  for (const [i, s] of b.stories.entries()) {
    const at = `stories.${i}`;
    if (s.impossible !== undefined && s.impossible.trim() === "") {
      add(`${at}.impossible`, "must give the reason the story is impossible");
    }
    for (const list of ["visible", "holdout"] as const) {
      if (s[list].length === 0)
        add(`${at}.${list}`, `${s.id} must list at least one ${list} test file`);
      const folder = `${list === "visible" ? b.visible_folder : b.holdout_folder}/${s.id}/`;
      s[list].forEach((path, j) => {
        const field = `${at}.${list}.${j}`;
        if (!path.startsWith(folder)) add(field, `${path} must be under ${folder}`);
        if (list === "holdout" && visiblePaths.has(path))
          add(field, `${path} is also a visible file`);
        const bytes = readListed(dir, path);
        if (typeof bytes === "string") add(field, `${path} ${bytes}`);
        else if (list === "visible") place(bytes, path);
        else holdouts.push({ field, path, bytes });
      });
    }
    if (s.reference !== undefined) {
      // Checked like a listed file and compared like a holdout file (S-033).
      const bytes = readListed(dir, s.reference);
      if (typeof bytes === "string") add(`${at}.reference`, `${s.reference} ${bytes}`);
      else holdouts.push({ field: `${at}.reference`, path: s.reference, bytes });
    }

    const text = readListed(dir, s.file);
    if (typeof text === "string") {
      add(`${at}.file`, `${s.file} ${text}`);
      continue;
    }
    place(text, s.file);
    const storyFile = join(dir, s.file);
    let document: ReturnType<typeof parseFrontMatter>;
    try {
      document = parseFrontMatter(text.toString("utf8"));
    } catch (err) {
      problems.push({ file: storyFile, message: `does not parse: ${(err as Error).message}` });
      continue;
    }
    const result = storySchema(DEFAULT_STATES).safeParse(document.data);
    if (!result.success) {
      problems.push(...zodProblems(storyFile, result.error));
      continue;
    }
    const story = result.data;
    if (story.id !== s.id) add("id", `must be ${s.id}, as benchmark.yaml lists it`, storyFile);
    dependsOn.set(s.id, story.depends_on);
    const body = bodyProblem(document.body);
    if (body) add("body", body, storyFile);
    for (const dep of story.depends_on) {
      const j = order.get(dep);
      if (j === undefined) add("depends_on", `${dep} is not a story of this benchmark`, storyFile);
      else if (j >= i) add("depends_on", `${dep} does not come before ${s.id}`, storyFile);
      else if (impossible.has(dep)) add("depends_on", `${dep} is impossible`, storyFile);
    }
    if (JSON.stringify(story.scope) !== JSON.stringify({ include: ["**"] })) {
      add("scope", 'must be exactly { include: ["**"] }', storyFile);
    }
    reference ??= { id: s.id, data: story };
    for (const key of SHARED) {
      if (story[key] !== reference.data[key]) {
        add(key, `must equal ${reference.id}'s (${String(reference.data[key])})`, storyFile);
      }
    }
  }

  if (impossible.size === 0 || impossible.size > 2) {
    warnings.push(`${impossible.size} impossible stories: a sprint should have one or two`);
  }
  checkProvenance(b, order, add);
  // Test ids are unique across the pinned suite and every holdout, and within each visible list.
  const e = b.expected ?? { pinned: [], stories: {} };
  if (b.expected) byStory(e.stories, "expected.stories", order, add, () => {});
  const holdoutIds = Object.values(e.stories).flatMap((l) => l.holdout);
  const lists: [string, string[]][] = [["expected", [...e.pinned, ...holdoutIds]]];
  for (const [id, l] of Object.entries(e.stories))
    lists.push([`expected.stories.${id}`, l.visible]);
  for (const [field, ids] of lists) {
    const twice = new Set(ids.filter((x, i) => ids.indexOf(x) !== i));
    for (const id of twice) add(field, `test id ${id} is listed twice`);
  }

  const source =
    repo ?? (isRemote(b.repository.url) ? b.repository.url : resolve(dir, b.repository.url));
  const tree = readTree(source, b.repository.commit);
  if (typeof tree === "string") add("repository", tree);
  for (const { field, path, bytes } of holdouts) {
    for (const other of placed.get(sha256(bytes)) ?? []) {
      add(field, `${path} has the same bytes as ${other}, which a workspace receives`);
    }
    if (typeof tree === "string") continue;
    const id = blobId(bytes, tree.keys().next().value?.length ?? 40);
    for (const other of tree.get(id) ?? []) {
      add(field, `${path} has the same bytes as ${other} in the pinned tree`);
    }
  }
  return { benchmark: b, dependsOn, problems, warnings };
}

type Add = (field: string, message: string) => void;

function checkProvenance(b: Benchmark, order: Map<string, number>, add: Add): void {
  const p = b.provenance;
  if (!LICENSES.includes(p.license)) {
    add("provenance.license", `${p.license} is not in the allowlist (docs/bench/licenses.md)`);
  }
  if (p.test_authors.length === 0 || p.test_authors.some((a) => a.trim() === "")) {
    add("provenance.test_authors", "must name at least one author, with no empty name");
  }
  byStory(p.upstream, "provenance.upstream", order, add, (date, field) => {
    if (date <= p.cutoff) add(field, `${date} is not after the cutoff ${p.cutoff}`);
  });
}

/** Checks a record keyed by story id: one entry for every story, and no other. */
function byStory<T>(
  record: Record<string, T>,
  at: string,
  order: Map<string, number>,
  add: Add,
  each: (value: T, field: string) => void,
): void {
  for (const id of new Set([...order.keys(), ...Object.keys(record)])) {
    const value = record[id];
    if (!order.has(id)) add(`${at}.${id}`, `${id} is not a story of this benchmark`);
    else if (value === undefined) add(`${at}.${id}`, `${id} has no entry`);
    else each(value, `${at}.${id}`);
  }
}
