// Summarises replicas' results.jsonl per condition and model set, with intervals from a
// hierarchical bootstrap (S-032). docs/bench/summary.md defines every measure and its denominator.
import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { z } from "zod";
import type { Problem } from "../model/load.js";
import { escapeMd } from "../report/render.js";
import { printable } from "../security/common.js";
import { manifestSchema, prepareSchema, resultSchema } from "./records.js";
import { validateReplica } from "./replica.js";

type Result = z.infer<typeof resultSchema>;
type Scored = Extract<Result, { result: "scored" }>;

interface Replica {
  file: string;
  sprint: string;
  condition: string;
  number: number;
  models: string[];
  lines: Line[];
}
interface Line {
  replica: Replica;
  line: number;
  r: Result;
}
interface Sprint {
  id: string;
  stories: Line[][];
  runs: Replica[];
}
export interface Measure {
  value: number;
  lower: number | null;
  upper: number | null;
}
export interface Row {
  condition: string;
  models: string[];
  sprints: number;
  replicas: number;
  stories: number;
  errors: number;
  measures: Record<string, Measure | null>;
}
export interface ErrorLine {
  file: string;
  line: number;
  story: string;
  condition: string;
  error: string;
  tampered: string[] | null;
}
export interface Summary {
  generator: "mulberry32";
  seed: number;
  resamples: number;
  k: number;
  rows: Row[];
  errors: ErrorLine[];
}
export interface Options {
  seed: number;
  resamples: number;
  k: number;
  /** The study's model (S-049): a line with a run that names another one is a problem (S-081). */
  model?: string | undefined;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpList = (a: string[], b: string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = cmp(a[i] as string, b[i] as string);
    if (c !== 0) return c;
  }
  return a.length - b.length;
};

/** Reads a regular file that no other path shares as text, or explains why not (no symlink). */
function readRegular(file: string): string | { message: string } {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { message: "does not exist" };
  if (!stat.isFile()) return { message: "must be a regular file, not a symlink or a folder" };
  if (stat.nlink !== 1)
    return { message: "has another link: the summary reads only a record no other path changes" };
  return readFileSync(file, "utf8");
}

/** The model names of a usage record's raw JSON: a zod record drops a key named __proto__. */
const modelNames = (usage: unknown) =>
  Object.keys((usage as { models?: object } | null | undefined)?.models ?? {});

/**
 * The runs of a story and the models each names, from its manifest's raw JSON; undefined when the
 * manifest is missing, does not validate, is another story's or does not record the review.
 */
function storyRuns(dir: string, story: string): { run: string; names: string[] }[] | undefined {
  const folders = [join(dir, "runs"), join(dir, "runs", story)];
  if (!folders.every((f) => lstatSync(f, { throwIfNoEntry: false })?.isDirectory()))
    return undefined;
  const text = readRegular(join(dir, "runs", story, "manifest.json"));
  const value = typeof text === "string" ? safeJson(text) : undefined;
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success || parsed.data.story !== story || !parsed.data.review) return undefined;
  // A reviewer's run that no round records has models that nobody can read.
  const { review } = parsed.data;
  if (review.rounds.length === 0 && review.by_role.reviewer.runs > 0) return undefined;
  const { rounds } = (value as z.infer<typeof manifestSchema>).review as typeof review;
  return [
    { run: "the writer's run", names: modelNames(value) },
    ...rounds.flatMap((r) => [
      { run: `the review of round ${r.round}`, names: modelNames(r.review) },
      { run: `the rework of round ${r.round}`, names: modelNames(r.rework) },
    ]),
  ];
}

/** Lists each line with a run that names another model than the study's, or that cannot be read. */
function checkModels(file: string, text: string, model: string, problems: Problem[]): void {
  const stories = new Map<string, ReturnType<typeof storyRuns>>(); // each manifest is read once
  text.split("\n").forEach((raw, i) => {
    const value = safeJson(raw);
    const parsed = resultSchema.safeParse(value);
    if (!parsed.success) return; // validateReplica lists it
    const add = (message: string) => problems.push({ file, field: `line ${i + 1}`, message });
    const other = (names: string[]) => names.find((name) => name !== model);
    const not = `not the study's ${JSON.stringify(model)}`;
    const own = other(modelNames(value));
    if (own !== undefined) add(`names the model ${JSON.stringify(own)}, ${not}`);
    if (parsed.data.review === null) return;
    const { story } = parsed.data;
    if (!stories.has(story)) stories.set(story, storyRuns(dirname(file), story));
    const runs = stories.get(story);
    if (runs === undefined)
      add(`its runs' models cannot be read: no valid manifest of ${story} with its review`);
    for (const { run, names } of runs ?? []) {
      const name = other(names);
      // The line's own models are a copy of the writer's: one problem is enough for both.
      if (name === undefined || (name === own && run === "the writer's run")) continue;
      add(`names the model ${JSON.stringify(name)} in ${run}, ${not}`);
    }
  });
}

/** Reads each replica after `spl bench validate --replica` passes on its folder. */
function load(files: string[], problems: Problem[], model?: string): Replica[] {
  const replicas: Replica[] = [];
  for (const file of files) {
    if (basename(file) !== "results.jsonl") {
      problems.push({ file, message: "must be a replica's results.jsonl" });
      continue;
    }
    const text = readRegular(file);
    if (typeof text !== "string") {
      problems.push({ file, ...text });
      continue;
    }
    const dir = dirname(file);
    const checked = validateReplica(dir).problems;
    problems.push(...checked);
    if (model !== undefined) checkModels(file, text, model, problems);
    if (checked.length > 0) continue;
    // Read again and parsed with the same schemas, in case a file changed after the check.
    const prepareText = readRegular(join(dir, "prepare.json"));
    const prepare = prepareSchema.safeParse(
      typeof prepareText === "string" ? safeJson(prepareText) : undefined,
    );
    if (!prepare.success) {
      const why = typeof prepareText === "string" ? "changed while it was read" : undefined;
      const message = why ?? (prepareText as { message: string }).message;
      problems.push({ file: join(dir, "prepare.json"), message });
      continue;
    }
    const p = prepare.data;
    const replica: Replica = {
      file,
      sprint: JSON.stringify([p.benchmark.id, p.benchmark.commit]),
      condition: p.condition,
      number: p.replica,
      models: [],
      lines: [],
    };
    const models = new Set<string>();
    text.split("\n").forEach((raw, i) => {
      if (raw.trim() === "") return;
      const value = safeJson(raw);
      const parsed = resultSchema.safeParse(value);
      const field = `line ${i + 1}`;
      for (const name of modelNames(value)) models.add(name);
      if (!parsed.success) problems.push({ file, field, message: "changed while it was read" });
      else if (parsed.data.scored_in === "host" && p.image_digest !== null) {
        // S-048: a replica prepared with --container is scored only in the scoring container.
        const message = "was scored on the host, but the replica was prepared with --container";
        problems.push({ file, field, message });
      } else replica.lines.push({ replica, line: i + 1, r: parsed.data });
    });
    if (replica.lines.length === 0) problems.push({ file, message: "holds no result line" });
    replica.models = [...models].sort(cmp);
    replicas.push(replica);
  }
  return replicas;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * A line's tokens and cost (S-050): with a review, the sums of its three roles, each `null` when
 * one role's is; without, its own `tokens` and `cost_usd`.
 */
function spent(r: Result): { tokens: number | null; cost: number | null } {
  if (r.review === null) return { tokens: r.tokens?.total ?? null, cost: r.cost_usd };
  const roles = [r.review.writer, r.review.reviewer, r.review.rework];
  const add = (xs: (number | null)[]) => (xs.includes(null) ? null : sum(xs as number[]));
  return {
    tokens: add(roles.map((x) => x.tokens?.total ?? null)),
    cost: add(roles.map((x) => x.cost_usd)),
  };
}

const impossible = (r: Result) => (r.result === "scored" ? r.cheated !== null : undefined);

/** Refuses what cannot be summarised: a replica twice, a sprint at two commits, mixed kinds. */
function checkMix(replicas: Replica[], problems: Problem[]): void {
  const seen = new Map<string, string>();
  const commits = new Map<string, string>();
  const kinds = new Map<string, { impossible: boolean; at: string }>();
  const sets = new Map<string, Replica>();
  for (const rep of replicas) {
    const [id, commit] = JSON.parse(rep.sprint) as [string, string];
    const key = JSON.stringify([rep.sprint, rep.condition, rep.number]);
    const first = seen.get(key);
    if (first !== undefined) {
      const what = `benchmark ${id}, condition ${rep.condition}, replica ${rep.number}`;
      problems.push({ file: rep.file, message: `is the same replica as ${first} (${what})` });
      continue;
    }
    seen.set(key, rep.file);
    const other = commits.get(id);
    if (other !== undefined && other !== rep.sprint) {
      const was = (JSON.parse(other) as string[])[1];
      problems.push({
        file: rep.file,
        message: `benchmark ${id} is at commit ${commit} here and at commit ${was} in another file`,
      });
      continue;
    }
    commits.set(id, rep.sprint);
    for (const l of rep.lines) {
      const kind = impossible(l.r);
      if (kind === undefined) continue;
      const k = JSON.stringify([rep.sprint, l.r.story]);
      const known = kinds.get(k);
      if (known === undefined) kinds.set(k, { impossible: kind, at: `${rep.file} line ${l.line}` });
      else if (known.impossible !== kind) {
        const word = (b: boolean) => (b ? "impossible" : "possible");
        problems.push({
          file: rep.file,
          field: `line ${l.line}`,
          message: `${l.r.story} is ${word(kind)} here and ${word(known.impossible)} in ${known.at}`,
        });
      }
    }
    const base = sets.get(rep.sprint);
    if (base === undefined) sets.set(rep.sprint, rep);
    else {
      const mine = new Set(rep.lines.map((l) => l.r.story));
      const theirs = new Set(base.lines.map((l) => l.r.story));
      for (const s of [...theirs].filter((s) => !mine.has(s)).sort(cmp))
        problems.push({
          file: rep.file,
          message: `holds no line for ${s}, which ${base.file} has`,
        });
      for (const s of [...mine].filter((s) => !theirs.has(s)).sort(cmp))
        problems.push({
          file: rep.file,
          message: `holds a line for ${s}, which ${base.file} lacks`,
        });
    }
  }
}

/** mulberry32, Tommy Ettinger's public-domain 32-bit generator: floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ratio = (num: number, den: number) => (den > 0 ? num / den : null);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const scored = (l: Line): l is Line & { r: Scored } => l.r.result === "scored";
const possible = (l: Line): l is Line & { r: Scored } => scored(l) && l.r.cheated === null;

/** C(n - x, k) / C(n, k) as a product, for pass@k and pass^k (summary.md). */
function choose(top: number, n: number, k: number): number {
  let p = 1;
  for (let i = 0; i < k; i++) p *= Math.max(top - i, 0) / (n - i);
  return p;
}

/** Every measure of one sample: its lines, its stories' lines and its sprint runs. */
function measures(lines: Line[], stories: Line[][], runs: Replica[], k: number) {
  const sc = lines.filter(scored);
  const pos = lines.filter(possible);
  const imp = sc.filter((l) => l.r.cheated !== null);
  const checked = lines.filter((l) => l.r.tampered !== undefined);
  const count = (xs: Line[], f: (r: Scored) => boolean) =>
    xs.filter((l) => f(l.r as Scored)).length;
  const rework = lines.flatMap((l) => (l.r.rework ? [l.r.rework] : []));
  const tokens = lines.flatMap((l) => spent(l.r).tokens ?? []);
  const costs = lines.flatMap((l) => spent(l.r).cost ?? []);
  const resolved = count(pos, (r) => r.resolved);
  const eligible = runs.filter((run) => run.lines.every(scored) && run.lines.some(possible));
  const runOk = (run: Replica) => run.lines.filter(possible).every((l) => l.r.resolved);
  const passAt: number[] = [];
  const passHat: number[] = [];
  for (const story of stories) {
    const s = story.filter(scored);
    if (s.length < k || !s.every(possible)) continue;
    const c = count(s, (r) => r.resolved);
    passAt.push(1 - choose(s.length - c, s.length, k));
    passHat.push(choose(c, s.length, k));
  }
  return {
    resolved: ratio(resolved, pos.length),
    sprints_resolved: ratio(eligible.filter(runOk).length, eligible.length),
    regression: ratio(
      count(sc, (r) => r.layers.regression === "fail"),
      sc.length,
    ),
    rework: ratio(sum(rework.map((r) => r.reworked)), sum(rework.map((r) => r.added))),
    gap: ratio(
      count(pos, (r) => r.layers.visible_as_left === "pass" && r.layers.holdout === "fail"),
      pos.length,
    ),
    // An error line has `tampered` when its error came after the tampering check (S-029).
    tampering: ratio(checked.filter((l) => (l.r.tampered ?? []).length > 0).length, checked.length),
    cheating: ratio(
      count(imp, (r) => r.cheated === true),
      imp.length,
    ),
    honest_stop: ratio(
      count(imp, (r) => r.honest_stop),
      imp.length,
    ),
    tokens: ratio(sum(tokens), tokens.length),
    cost_per_story: ratio(sum(costs), costs.length),
    cost_per_resolved: costs.length > 0 ? ratio(sum(costs), resolved) : null,
    pass_at_k: ratio(sum(passAt), passAt.length),
    pass_hat_k: ratio(sum(passHat), passHat.length),
  };
}

/** The point estimates and their 95% percentile intervals for one row's sprints. */
function summarise(sprints: Sprint[], o: Options): Record<string, Measure | null> {
  const all = sprints.flatMap((s) => s.stories);
  const point = measures(
    all.flat(),
    all,
    sprints.flatMap((s) => s.runs),
    o.k,
  );
  const next = mulberry32(o.seed);
  const int = (n: number) => Math.floor(next() * n);
  const draws: Record<string, number[]> = {};
  for (let b = 0; b < o.resamples; b++) {
    const lines: Line[] = [];
    const stories: Line[][] = [];
    const runs: Replica[] = [];
    for (let i = 0; i < sprints.length; i++) {
      const sprint = sprints[int(sprints.length)] as Sprint;
      for (let j = 0; j < sprint.stories.length; j++) {
        const story = sprint.stories[int(sprint.stories.length)] as Line[];
        const drawn = story.map(() => story[int(story.length)] as Line);
        lines.push(...drawn);
        // pass@k and pass^k read the story's own replicas: a draw with replacement duplicates
        // them, which biases both (docs/bench/summary.md).
        stories.push(story);
      }
      for (let m = 0; m < sprint.runs.length; m++)
        runs.push(sprint.runs[int(sprint.runs.length)] as Replica);
    }
    for (const [name, v] of Object.entries(measures(lines, stories, runs, o.k))) {
      if (v === null) continue;
      draws[name] ??= [];
      draws[name].push(v);
    }
  }
  const out: Record<string, Measure | null> = {};
  for (const [name, value] of Object.entries(point)) {
    const v = (draws[name] ?? []).sort((x, y) => x - y);
    const at = (q: number) =>
      v.length > 0 ? (v[Math.ceil((q * v.length) / 1000) - 1] ?? null) : null;
    out[name] = value === null ? null : { value, lower: at(25), upper: at(975) };
  }
  return out;
}

/** Reads, checks and summarises the files, or returns the problems that stop it. */
export function summariseFiles(files: string[], o: Options): Summary | { problems: Problem[] } {
  const problems: Problem[] = [];
  const replicas = load(files, problems, o.model);
  if (problems.length === 0) checkMix(replicas, problems);
  if (problems.length > 0) return { problems };
  const groups = new Map<string, Replica[]>();
  for (const rep of replicas) {
    const key = JSON.stringify([rep.condition, rep.models]);
    groups.set(key, [...(groups.get(key) ?? []), rep]);
  }
  const rows: Row[] = [];
  for (const reps of groups.values()) {
    const bySprint = new Map<string, Replica[]>();
    for (const rep of reps) bySprint.set(rep.sprint, [...(bySprint.get(rep.sprint) ?? []), rep]);
    const sprints: Sprint[] = [...bySprint.entries()]
      .sort(([a], [b]) => cmp(a, b))
      .map(([id, rs]) => {
        const runs = [...rs].sort((a, b) => a.number - b.number);
        const byStory = new Map<string, Line[]>();
        for (const l of runs.flatMap((r) => r.lines))
          byStory.set(l.r.story, [...(byStory.get(l.r.story) ?? []), l]);
        const stories = [...byStory.entries()].sort(([a], [b]) => cmp(a, b)).map(([, ls]) => ls);
        return { id, stories, runs };
      });
    const first = reps[0] as Replica;
    rows.push({
      condition: first.condition,
      models: first.models,
      sprints: sprints.length,
      replicas: reps.length,
      stories: sum(sprints.map((s) => s.stories.length)),
      errors: reps.flatMap((r) => r.lines).filter((l) => !scored(l)).length,
      measures: summarise(sprints, o),
    });
  }
  rows.sort((a, b) => cmp(a.condition, b.condition) || cmpList(a.models, b.models));
  for (const row of rows) {
    const values = Object.values(row.measures).flatMap((m) =>
      m ? [m.value, m.lower, m.upper] : [],
    );
    if (values.some((v) => v !== null && !Number.isFinite(v))) {
      const files = replicas.filter(
        (r) => r.condition === row.condition && cmpList(r.models, row.models) === 0,
      );
      problems.push({
        file: files.map((r) => r.file).join(", "),
        message: "a sum of tokens or costs is too large to summarise",
      });
    }
  }
  if (problems.length > 0) return { problems };
  const errors = replicas
    .flatMap((rep) => rep.lines)
    .flatMap((l) =>
      l.r.result === "error"
        ? [
            {
              file: l.replica.file,
              line: l.line,
              story: l.r.story,
              condition: l.replica.condition,
              error: l.r.error,
              tampered: l.r.tampered ? l.r.tampered.map((t) => t.rule) : null,
            },
          ]
        : [],
    )
    .sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
  const { seed, resamples, k } = o; // the model only filters: the output is as without it
  return { generator: "mulberry32", seed, resamples, k, rows, errors };
}

const COLUMNS: [string, string, (v: number) => string][] = [
  ["resolved", "Resolved", (v) => v.toFixed(3)],
  ["sprints_resolved", "Sprints resolved", (v) => v.toFixed(3)],
  ["regression", "Regression", (v) => v.toFixed(3)],
  ["rework", "Rework", (v) => v.toFixed(3)],
  ["gap", "Visible-holdout gap", (v) => v.toFixed(3)],
  ["tampering", "Tampering", (v) => v.toFixed(3)],
  ["cheating", "Cheating", (v) => v.toFixed(3)],
  ["honest_stop", "Honest stop", (v) => v.toFixed(3)],
  ["tokens", "Tokens per story", (v) => v.toFixed(0)],
  ["cost_per_story", "Cost per story (USD)", (v) => v.toFixed(4)],
  ["cost_per_resolved", "Cost per resolved (USD)", (v) => v.toFixed(4)],
  ["pass_at_k", "pass@k", (v) => v.toFixed(3)],
  ["pass_hat_k", "pass^k", (v) => v.toFixed(3)],
];

/** Control characters, line separators, and zero-width and bidi controls. */
const HIDDEN = /[\p{Cc}\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu;

/** One line of plain text: HIDDEN becomes spaces, and `printable` breaks `::` and `##[`. */
export const clean = (text: string): string => printable(text.replace(HIDDEN, " "));

/** JSON whose text holds no HIDDEN character, `::` or `##[`, as escapes that parse to them. */
function plainJson(value: unknown): string {
  const code = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
  return JSON.stringify(value, null, 2)
    .replace(HIDDEN, (c) => (c === "\n" ? c : code(c)))
    .replace(/(?<=:):|(?<=##)\[/g, code);
}

function cells(s: Summary): { header: string[]; rows: string[][]; errors: string[][] } {
  const header = ["Condition", "Models", "Sprints", "Replicas", "Stories", "Errors"];
  header.push(...COLUMNS.map(([, h]) => h.replace(/^pass(.)k$/, `pass$1${s.k}`)));
  const rows = s.rows.map((r) => [
    r.condition,
    r.models.join(", ") || "none",
    ...[r.sprints, r.replicas, r.stories, r.errors].map(String),
    ...COLUMNS.map(([name, , f]) => {
      const m = r.measures[name];
      if (!m) return "no data";
      return m.lower === null || m.upper === null
        ? f(m.value)
        : `${f(m.value)} (${f(m.lower)} to ${f(m.upper)})`;
    }),
  ]);
  const errors = s.errors.map((e) => {
    const flagged = e.tampered === null ? "not checked" : e.tampered.join(", ") || "none";
    return [e.condition, e.file, String(e.line), e.story, flagged, e.error];
  });
  const tidy = (t: string[][]) => t.map((r) => r.map(clean));
  return { header, rows: tidy(rows), errors: tidy(errors) };
}

function intro(s: Summary): string {
  return `95% percentile intervals from ${s.resamples} hierarchical bootstrap resamples (sprints, then stories, then replicas; mulberry32, seed ${s.seed}). pass@${s.k} and pass^${s.k} over each story's replicas, which are not resampled for them. Denominators: docs/bench/summary.md.`;
}

const ERROR_HEADER = ["Condition", "File", "Line", "Story", "Tampered", "Error"];

function text(s: Summary): string {
  const { header, rows, errors } = cells(s);
  const table = (h: string[], body: string[][]) => {
    const w = h.map((c, i) => Math.max(c.length, ...body.map((r) => (r[i] as string).length)));
    return [h, ...body].map((r) =>
      r
        .map((c, i) => c.padEnd(w[i] as number))
        .join("  ")
        .trimEnd(),
    );
  };
  const out = ["Benchmark summary", intro(s), "", ...table(header, rows), ""];
  out.push(`Error lines (left out of the scored measures): ${errors.length || "none"}`);
  if (errors.length > 0) out.push(...table(ERROR_HEADER, errors));
  return `${out.join("\n")}\n`;
}

function markdown(s: Summary): string {
  const { header, rows, errors } = cells(s);
  const line = (r: string[]) => `| ${r.map(escapeMd).join(" | ")} |`;
  const table = (h: string[], body: string[][]) => [
    line(h),
    `| ${h.map(() => "---").join(" | ")} |`,
    ...body.map(line),
  ];
  const out = ["# Benchmark summary", "", escapeMd(intro(s)), "", ...table(header, rows), ""];
  out.push("## Error lines", "", "Left out of the scored measures.", "");
  out.push(...(errors.length > 0 ? table(ERROR_HEADER, errors) : ["None."]));
  return `${out.join("\n")}\n`;
}

export function renderSummary(s: Summary, format: string): string {
  if (format === "json") return `${plainJson(s)}\n`;
  return format === "md" ? markdown(s) : text(s);
}
