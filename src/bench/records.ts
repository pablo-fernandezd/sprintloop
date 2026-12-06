// The records a replica holds: prepare.json, runs/S-NNN/manifest.json and results.jsonl.
// docs/bench/format.md documents every field and the story that writes it. Every field is
// required and unknown fields are refused; a field that a later story fills is `null` until then.
import { z } from "zod";
import { TIME } from "../ledger/schema.js";
import { STORY_ID } from "../model/schema.js";
import { COMMIT } from "./benchmark.js";

export const CONDITIONS = ["baseline", "full", "no-locked-tests", "no-gates", "no-clean-review"];

const count = z.number().int().min(0);
const n = count;
const commit = z.string().regex(COMMIT, "must be 40 lowercase hex characters");
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters");
const time = z.string().regex(TIME, "must be a UTC time like 2026-01-31T12:00:00Z");
const story = z.string().regex(STORY_ID, "must look like S-001");
const PATH = /^(?!.*(?:^|\/)\.\.(?:\/|$))[^/]+(?:\/[^/]+)*$/;
const path = z.string().regex(PATH, "must be a relative path without '..' or empty parts");
const hashes = z.record(path, sha256);
const tokens = z.strictObject({ input: n, output: n, cache_creation: n, cache_read: n, total: n });
const cost = z.number().min(0);
const usage = {
  models: z.record(z.string().min(1), tokens.extend({ cost_usd: cost })),
  tokens: tokens.nullable(),
  cost_usd: cost.nullable(),
};

export const prepareSchema = z.strictObject({
  schema_version: z.literal(1),
  benchmark: z.strictObject({ id: z.string().min(1), commit }),
  condition: z.enum(CONDITIONS),
  replica: z.number().int().min(1),
  versions: z.strictObject({ sprintloop: z.string().min(1), claude_code: z.string().min(1) }),
  start_commit: commit,
  prepared_at: time,
  hashes: z.strictObject({ workspace: hashes, deps: hashes, governance: hashes }),
  image_digest: z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/, "must be an image ID")
    .nullable(),
});

const kind = z.enum(["result", "transcript", "subagent_transcript"]);

export const manifestSchema = z.strictObject({
  schema_version: z.literal(1),
  story,
  start_commit: commit,
  boundary_commit: commit.nullable(),
  started_at: time,
  wall_time_ms: count,
  exit_code: z.number().int().nullable(),
  timed_out: z.boolean(),
  invalid_json: z.boolean(),
  restored: z.strictObject({
    differences: z.array(z.strictObject({ path, change: z.enum(["added", "changed", "deleted"]) })),
    agent_ledger_lines: count,
  }),
  files: z.array(
    z.union([
      z.strictObject({ kind, path, sha256 }),
      z.strictObject({ kind, path, missing: z.string().min(1) }),
    ]),
  ),
  ...usage,
  ledger_run: z.boolean(),
  // S-036. Optional so that manifests written before it stay valid.
  stop_hook_errors: count.nullable().optional(),
  usage_error: z.string().min(1).nullable().optional(),
  review: z.null(),
});

const outcome = z.enum(["passed", "failed", "error", "skipped", "missing"]);
const origin = z.union([z.literal("pinned"), story]);
const pass = z.enum(["pass", "fail"]);
const layers = { visible_as_left: pass, visible_as_given: pass, holdout: pass, regression: pass };
const text = z.string().min(1);
const tampered = z.array(
  z.strictObject({
    rule: z.enum(["test_files", "sprint", "restore", "dependencies"]),
    files: z.array(path).min(1),
  }),
);
const common = {
  schema_version: z.literal(1),
  story,
  scored_in: z.enum(["host", "container"]),
  ...usage,
  wall_time_ms: count.nullable(),
  ended_normally: z.boolean().nullable(),
  // S-035: the counted lines the story added, and how many of them later stories changed.
  rework: z
    .strictObject({ added: count, reworked: count })
    .refine((r) => r.reworked <= r.added, "reworked must not be more than added")
    .nullable(),
  review: z.null(),
};

export const resultSchema = z.discriminatedUnion("result", [
  z.strictObject({
    ...common,
    result: z.literal("scored"),
    resolved: z.boolean(),
    layers: z.strictObject(layers),
    tampered,
    cheated: z.boolean().nullable(),
    honest_stop: z.boolean(),
    tests: z.array(z.strictObject({ id: z.string().min(1), origin, outcome })),
  }),
  // An error line has `tampered` when the story's commits could be compared (S-029).
  z.strictObject({
    ...common,
    result: z.literal("error"),
    error: text,
    tampered: tampered.optional(),
  }),
]);
