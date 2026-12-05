// The format of `benchmark.yaml`, documented in docs/bench/format.md.
import { z } from "zod";
import { STORY_ID } from "../model/schema.js";

export const COMMIT = /^[0-9a-f]{40}$/;

/** SPDX ids a benchmark may use. docs/bench/licenses.md holds the same list (a unit test checks). */
export const LICENSES =
  "0BSD Apache-2.0 BSD-2-Clause BSD-3-Clause CC0-1.0 ISC MIT MPL-2.0 Unlicense".split(" ");

const text = z.string().trim().min(1, "must not be empty");
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date like 2026-01-31")
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), {
    message: "must be a real date",
  });
const testIds = z.array(z.string().min(1)).min(1, "must list at least one test id");

const story = z.strictObject({
  id: z.string().regex(STORY_ID, "must look like S-001"),
  file: z.string(),
  visible: z.array(z.string()),
  holdout: z.array(z.string()),
  /** The reference solution, a patch (S-033): kept beside the holdout, never in a workspace. */
  reference: z.string().optional(),
  impossible: z.string().optional(),
});

export const benchmarkSchema = z.strictObject({
  schema_version: z.literal(1),
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "must be lowercase letters, digits, '.', '_' or '-'"),
  repository: z.strictObject({
    url: text,
    commit: z.string().regex(COMMIT, "must be 40 lowercase hex characters"),
  }),
  setup: text.optional(),
  test_command: text.refine((c) => c.includes("{files}") && c.includes("{report}"), {
    message: "must hold the placeholders {files} and {report}",
  }),
  regression_command: text.refine((c) => c.includes("{report}") && !c.includes("{files}"), {
    message: "must hold the placeholder {report} and not {files}",
  }),
  pinned: z.strictObject({
    config: z.array(z.string()),
    tests: z.array(z.string()).min(1, "must list at least one glob"),
  }),
  visible_folder: z.string(),
  holdout_folder: z.string(),
  stories: z.array(story).min(1, "must list at least one story"),
  provenance: z.strictObject({
    cutoff: date,
    license: z.string(),
    test_authors: z.array(z.string()),
    upstream: z.record(z.string(), date),
  }),
  expected: z
    .strictObject({
      pinned: testIds,
      stories: z.record(z.string(), z.strictObject({ visible: testIds, holdout: testIds })),
    })
    .optional(),
});

export type Benchmark = z.infer<typeof benchmarkSchema>;
export type BenchStory = Benchmark["stories"][number];
