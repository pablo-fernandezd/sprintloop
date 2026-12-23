import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readStdin } from "../hooks/input.js";
import { appendLine, ledgerPath, readLedger } from "../ledger/file.js";
import {
  COMMIT_SHA,
  type HumanCheckLine,
  REVIEW_STAGES,
  REVIEWER_ROLE,
  type ReviewRoundLine,
  type RunLine,
  type SessionLine,
  TIME,
} from "../ledger/schema.js";
import { loadProject } from "../model/load.js";
import { STORY_ID } from "../model/schema.js";
import { printable, say, warn } from "../security/common.js";

const count = z.number().int().min(0);

/** Longest id shown in a `Recorded ...` line, in characters; the ledger line keeps it whole. */
const ID_CHARS = 80;

/** An id from the input as the `Recorded ...` lines show it. */
function shownId(id: string): string {
  const chars = Array.from(id);
  return printable(chars.length > ID_CHARS ? `${chars.slice(0, ID_CHARS).join("")}…` : id);
}

/** The fields read from a `claude -p --output-format json` result. */
const runResult = z.object({
  type: z.literal("result"),
  session_id: z.string().min(1),
  duration_ms: count,
  total_cost_usd: z.number().min(0),
  usage: z.object({
    input_tokens: count,
    output_tokens: count,
    cache_creation_input_tokens: count,
    cache_read_input_tokens: count,
  }),
  is_error: z.boolean().optional(),
  num_turns: count.optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
});

/** One model's usage in a result's `modelUsage`. */
const modelUse = z.object({
  inputTokens: count,
  outputTokens: count,
  cacheCreationInputTokens: count,
  cacheReadInputTokens: count,
  costUSD: z.number().min(0),
});
type ModelUse = z.infer<typeof modelUse>;

const counts = (input: number, output: number, cacheCreation: number, cacheRead: number) => ({
  input,
  output,
  cache_creation: cacheCreation,
  cache_read: cacheRead,
  total: input + output + cacheCreation + cacheRead,
});

const isResult = (v: unknown) =>
  v !== null && typeof v === "object" && (v as { type?: unknown }).type === "result";

/**
 * The result of a headless run: the object itself, or the one result element of `--verbose`.
 * `modelUsage` has a null prototype and every model of the input, `__proto__` included.
 */
export function parseResult(
  text: string,
): Omit<z.infer<typeof runResult>, "modelUsage"> & { modelUsage?: Record<string, ModelUse> } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("the input is not JSON");
  }
  if (Array.isArray(value)) {
    const results = value.filter(isResult);
    if (results.length !== 1) {
      throw new Error(`the input holds ${results.length} result elements, not exactly one`);
    }
    value = results[0];
  }
  const parsed = runResult.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`not a run result: ${issue?.path.join(".") || "input"}: ${issue?.message}`);
  }
  const raw = (value as { modelUsage?: object }).modelUsage;
  const { modelUsage: _, ...rest } = parsed.data;
  if (raw === undefined) return rest;
  // A zod record drops a key named __proto__: read every own key of the input instead.
  const modelUsage: Record<string, ModelUse> = Object.create(null);
  for (const [name, use] of Object.entries(raw)) {
    const m = modelUse.safeParse(use);
    if (!m.success) {
      const issue = m.error.issues[0];
      const at = ["modelUsage", name, ...(issue?.path ?? [])].join(".");
      throw new Error(`not a run result: ${at}: ${issue?.message}`);
    }
    modelUsage[name] = m.data;
  }
  return { ...rest, modelUsage };
}

/** The story to record: `--story` if given (it must exist), else the one story in progress. */
function chooseStory(dir: string, given: string | undefined): string {
  const project = loadProject(dir);
  const missing = project.problems.find((p) => p.file === join(dir, ".sprint"));
  if (missing) throw new Error(`${missing.file}: ${missing.message}`);
  if (given !== undefined) {
    if (!STORY_ID.test(given)) throw new Error(`${given} is not a story id (S-001, for example).`);
    if (!project.stories.some((s) => s.id === given)) throw new Error(`Unknown story ${given}.`);
    return given;
  }
  const broken = [...project.brokenIds].join(", ");
  if (broken) throw new Error(`unreadable story files (${broken}): pass --story`);
  const active = project.stories.filter((s) => s.status === "in_progress").map((s) => s.id);
  if (active.length !== 1) {
    const which = active.length === 0 ? "no story is" : `${active.join(", ")} are`;
    throw new Error(`${which} in_progress: pass --story`);
  }
  return active[0] as string;
}

export interface AddRunOptions {
  dir: string;
  story?: string;
  effort?: string;
  /** The run's role in a benchmark story (S-031): `spl bench run` sets it. */
  role?: "writer" | "reviewer" | "rework";
}

/** The text of a file, or of stdin for `-`: that has no time limit, since a person can type it. */
const readSource = async (source: string): Promise<string> =>
  source === "-" ? readStdin() : readFileSync(source, "utf8");

/** Appends one `run` line for a headless run's JSON result and returns the exit code. */
export async function addRun(source: string, options: AddRunOptions): Promise<number> {
  try {
    if (source !== "-" && !statSync(source).isFile()) throw new Error(`${source}: not a file`);
    return addRunText(await readSource(source), options);
  } catch (err) {
    warn(`✗ spl ledger add-run: ${(err as Error).message}`);
    return 1;
  }
}

/** As addRun, for the result's text (S-036 passes the run's output it holds). */
export function addRunText(text: string, options: AddRunOptions): number {
  try {
    if (options.effort === "") throw new Error("--effort must not be empty");
    const result = parseResult(text);
    const story = chooseStory(options.dir, options.story);
    const u = result.usage;
    const tokens = counts(
      u.input_tokens,
      u.output_tokens,
      u.cache_creation_input_tokens,
      u.cache_read_input_tokens,
    );
    const models = Object.fromEntries(
      Object.entries(result.modelUsage ?? {}).map(([name, m]) => [
        name,
        {
          ...counts(
            m.inputTokens,
            m.outputTokens,
            m.cacheCreationInputTokens,
            m.cacheReadInputTokens,
          ),
          cost_usd: m.costUSD,
        },
      ]),
    );
    const line: RunLine = {
      kind: "run",
      story,
      session_id: result.session_id,
      at: new Date().toISOString(),
      duration_ms: result.duration_ms,
      tokens,
      cost_usd: result.total_cost_usd,
      ...(result.is_error === undefined ? {} : { is_error: result.is_error }),
      ...(result.num_turns === undefined ? {} : { num_turns: result.num_turns }),
      ...(result.modelUsage === undefined ? {} : { models }),
      ...(options.effort === undefined ? {} : { effort: options.effort }),
      ...(options.role === undefined ? {} : { role: options.role }),
    };
    appendLine(ledgerPath(options.dir), line);
    say(`Recorded run ${shownId(result.session_id)} for ${story} in .sprint/ledger.jsonl.`);
    return 0;
  } catch (err) {
    warn(`✗ spl ledger add-run: ${(err as Error).message}`);
    return 1;
  }
}

/** The fields read from a session record of Claude Code's cloud platform; the rest is ignored. */
const sessionRecord = z.object({
  id: z.string().min(1),
  updated_at: z.string().regex(TIME, "must be a UTC time such as 2026-12-03T21:00:27.795481Z"),
  external_metadata: z.object({
    usage: z.object({
      input_tokens: count,
      output_tokens: count,
      cache_write_tokens: count,
      cache_read_tokens: count,
      cost_usd: z.number().min(0),
    }),
  }),
});

/** A session record: the object itself, or the object under its `ccr` key. */
function parseRecord(text: string): z.infer<typeof sessionRecord> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("the input is not JSON");
  }
  if (value !== null && typeof value === "object" && Object.hasOwn(value, "ccr")) {
    value = (value as { ccr: unknown }).ccr;
  }
  const parsed = sessionRecord.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`not a session record: ${issue?.path.join(".") || "input"}: ${issue?.message}`);
  }
  return parsed.data;
}

/** Appends one `session` line for a cloud session's record and returns the exit code. */
export async function addSession(
  source: string,
  options: { dir: string; story?: string },
): Promise<number> {
  try {
    if (source !== "-" && !statSync(source).isFile()) throw new Error(`${source}: not a file`);
    if (options.story === undefined) throw new Error("--story is required");
    const record = parseRecord(await readSource(source));
    const story = chooseStory(options.dir, options.story);
    const u = record.external_metadata.usage;
    const line: SessionLine = {
      kind: "session",
      session_id: record.id,
      story,
      reason: null,
      ended_at: record.updated_at,
      duration_s: null,
      tokens: counts(u.input_tokens, u.output_tokens, u.cache_write_tokens, u.cache_read_tokens),
      cost_usd: u.cost_usd,
      source: "session-record",
    };
    appendLine(ledgerPath(options.dir), line);
    say(`Recorded session ${shownId(record.id)} for ${story} in .sprint/ledger.jsonl.`);
    return 0;
  } catch (err) {
    warn(`✗ spl ledger add-session: ${(err as Error).message}`);
    return 1;
  }
}

export interface AddHumanCheckOptions {
  dir: string;
  story: string;
  checks: string;
  minutes?: string;
  findings?: string;
}

/** Appends one `human_check` line for the checks a person did and returns the exit code (S-042). */
export function addHumanCheck(options: AddHumanCheckOptions): number {
  try {
    const known = (option: string, text?: string) =>
      text === undefined ? undefined : wholeNumber(option, text, 0);
    const checks = wholeNumber("--checks", options.checks, 0);
    const minutes = known("--minutes", options.minutes);
    const findings = known("--findings", options.findings);
    const story = chooseStory(options.dir, options.story);
    const line: HumanCheckLine = {
      kind: "human_check",
      story,
      at: new Date().toISOString(),
      checks,
      ...(minutes === undefined ? {} : { minutes }),
      ...(findings === undefined ? {} : { findings }),
    };
    appendLine(ledgerPath(options.dir), line);
    say(`Recorded the human checks of ${story} (${checks}) in .sprint/ledger.jsonl.`);
    return 0;
  } catch (err) {
    warn(`✗ spl ledger add-human-check: ${(err as Error).message}`);
    return 1;
  }
}

export interface AddReviewOptions {
  dir: string;
  story: string;
  round: string;
  reviewer: string;
  commit: string;
  blocking: string;
  followUp: string;
  stage: string;
}

/** A count given as plain decimal digits: no sign, exponent, fraction or space. */
function wholeNumber(option: string, text: string, min: number): number {
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${option} must be a whole number of ${min} or more`);
  }
  return value;
}

/** Appends one `review_round` line, counts only, and returns the exit code (S-056). */
export function addReview(options: AddReviewOptions): number {
  try {
    const story = chooseStory(options.dir, options.story);
    const round = wholeNumber("--round", options.round, 1);
    const stage = REVIEW_STAGES.find((s) => s === options.stage);
    if (!stage) throw new Error(`--stage must be one of: ${REVIEW_STAGES.join(", ")}`);
    if (!REVIEWER_ROLE.test(options.reviewer)) {
      throw new Error("--reviewer must be a role such as clean-context (a-z, 0-9, - and _)");
    }
    if (!COMMIT_SHA.test(options.commit)) throw new Error("--commit must be a full commit hash");
    const line: ReviewRoundLine = {
      kind: "review_round",
      story,
      round,
      stage,
      reviewer: options.reviewer,
      commit: options.commit,
      blocking: wholeNumber("--blocking", options.blocking, 0),
      follow_up: wholeNumber("--follow-up", options.followUp, 0),
      at: new Date().toISOString(),
    };
    appendLine(ledgerPath(options.dir), line);
    say(`Recorded review round ${round} (${stage}) for ${story} in .sprint/ledger.jsonl.`);
    return 0;
  } catch (err) {
    warn(`✗ spl ledger add-review: ${(err as Error).message}`);
    return 1;
  }
}

/** Reports each ledger line that is not valid JSON or does not match the schema. */
export function checkLedger(dir: string): number {
  const file = ledgerPath(dir);
  const { lines, rounds, problems } = readLedger(file);
  for (const p of problems) {
    warn(`${file}: ${p.line === 0 ? "" : `line ${p.line}: `}${p.message}`);
  }
  if (problems.length > 0) return 1;
  say(`OK: ${lines.length + rounds.length} ledger lines of known kinds match the schema.`);
  return 0;
}
