// The lines of `.sprint/ledger.jsonl`. `ledger.schema.json` next to this file is the published
// contract; this zod schema gives the same verdicts (the unit tests hold them together).
import { z } from "zod";
import { STORY_ID } from "../model/schema.js";
import { printable } from "../security/common.js";

export const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

const story = z.string().regex(STORY_ID);
const time = z.string().regex(TIME);
/** A non-negative safe integer (zod's `int` stays within the safe range). */
const count = z.number().int().min(0);

const tokens = z.looseObject({
  input: count,
  output: count,
  cache_creation: count,
  cache_read: count,
  total: count,
});

const model = tokens.extend({ cost_usd: z.number().min(0) });

const name = z.string().min(1).nullable();

/** A record that keeps every own key, `__proto__` included, which `z.record` drops. */
const ownRecord = <T extends z.ZodType>(value: T) =>
  z.unknown().transform((input, ctx): Record<string, z.infer<T>> => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      ctx.addIssue({ code: "custom", message: "expected an object" });
      return z.NEVER;
    }
    const out: Record<string, z.infer<T>> = Object.create(null);
    for (const [key, item] of Object.entries(input)) {
      const result = value.safeParse(item);
      if (!result.success) {
        ctx.addIssue({ code: "custom", path: [key], message: "invalid model tokens" });
        return z.NEVER;
      }
      Object.defineProperty(out, key, { value: result.data, enumerable: true });
    }
    return out;
  });

/** One subagent of a session (S-025): part of the session's tokens, not added to them. */
const agent = z.looseObject({
  agent_id: z.string().min(1),
  agent_type: name,
  role: name,
  tier: name,
  effort: name,
  tokens,
  models: ownRecord(tokens),
});

const session = z.looseObject({
  kind: z.literal("session").optional(),
  session_id: z.string(),
  story: story.nullable(),
  reason: z.string().nullable(),
  ended_at: time,
  duration_s: count.nullable(),
  tokens: tokens.nullable(),
  agents: z.array(agent).optional(),
  cost_usd: z.number().min(0).optional(),
  source: z.string().optional(),
});

const run = z.looseObject({
  kind: z.literal("run"),
  story,
  session_id: z.string().min(1),
  at: time,
  duration_ms: count,
  tokens,
  cost_usd: z.number().min(0),
  is_error: z.boolean().optional(),
  num_turns: count.optional(),
  models: z.record(z.string(), model).optional(),
  effort: z.string().min(1).optional(),
  role: z.enum(["writer", "reviewer", "rework"]).optional(),
});

const gate = z.looseObject({
  kind: z.literal("gate"),
  gate: z.string().min(1),
  story,
  at: time,
  command: z.string().min(1),
  ok: z.boolean(),
  manual: z.boolean(),
  from: z.string().optional(),
  to: z.string().optional(),
});

/** The human checks that a person did on a pull request of the story (S-042). */
const humanCheck = z.looseObject({
  kind: z.literal("human_check"),
  story,
  at: time,
  checks: count,
  minutes: count.optional(),
  findings: count.optional(),
});

/** A reviewer's role: a short lower-case name, so that the line has no room for a finding's text. */
export const REVIEWER_ROLE = /^[a-z][a-z0-9_-]{0,39}$/;
export const COMMIT_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** `pr` reviews the pull request; `oracle` reviews the acceptance tests before the code. */
export const REVIEW_STAGES = ["pr", "oracle"] as const;

/** One reviewer's round of review (S-056): counts only, never a finding's text. */
const reviewRound = z.looseObject({
  kind: z.literal("review_round"),
  story,
  round: count.min(1),
  stage: z.enum(REVIEW_STAGES),
  reviewer: z.string().regex(REVIEWER_ROLE),
  commit: z.string().regex(COMMIT_SHA),
  blocking: count,
  follow_up: count,
  at: time,
});

export type Tokens = z.infer<typeof tokens>;
export type SessionLine = z.infer<typeof session>;
export type RunLine = z.infer<typeof run>;
export type GateLine = z.infer<typeof gate>;
export type HumanCheckLine = z.infer<typeof humanCheck>;
export type Agent = z.infer<typeof agent>;
export type ReviewRoundLine = z.infer<typeof reviewRound>;
/** The lines that hold usage, a gate's result or a person's checks. */
export type LedgerLine = SessionLine | RunLine | GateLine | HumanCheckLine;

const schemas = { session, run, gate, human_check: humanCheck, review_round: reviewRound } as const;

export type Parsed =
  | { ok: true; line: LedgerLine | ReviewRoundLine }
  | { ok: true; line: undefined; kind: string }
  | { ok: false; error: string; kind?: string };

/**
 * Checks one parsed JSON value against the schema. A line without `kind` is a session line;
 * a line of an unknown kind is valid and comes back without a `line`, for readers to skip.
 */
export function parseLedgerLine(value: unknown): Parsed {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "not a JSON object" };
  }
  const kind = Object.hasOwn(value, "kind") ? (value as { kind: unknown }).kind : "session";
  if (typeof kind !== "string" || kind === "") {
    return { ok: false, error: "kind: must be a non-empty string" };
  }
  if (!Object.hasOwn(schemas, kind)) return { ok: true, line: undefined, kind };
  const result = schemas[kind as keyof typeof schemas].safeParse(value);
  if (result.success) return { ok: true, line: result.data };
  const issue = result.error.issues[0];
  // The path holds the line's own keys, such as a model's name: shown as every message shows them.
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  const error = printable(`${kind} line: ${where}${issue?.message ?? "invalid"}`);
  return { ok: false, kind, error };
}
