// A maintainer-approved exception to a rule (ADR 0010), recorded in `.sprint/exceptions/`.
import { z } from "zod";
import { parseFrontMatter } from "./frontmatter.js";
import { STORY_ID } from "./schema.js";

export const EXCEPTION_ID = /^X-\d{3,}$/;
export const RULES = ["oracle_lock", "status_transition"] as const;

const isDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};

export function exceptionSchema(states: readonly string[]) {
  const state = z.string().refine((s) => states.includes(s), {
    message: `must be one of: ${states.join(", ")}`,
  });
  const common = {
    id: z.string().regex(EXCEPTION_ID, "must look like X-001"),
    story: z.string().regex(STORY_ID, "must look like S-001"),
    approved_by: z.string().trim().min(1, "must not be empty"),
    approved_on: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
      .refine(isDate, {
        message: "must be a real date",
      }),
    approved_in: z
      .url({ protocol: /^https$/, message: "must be an https:// link" })
      .regex(/^https:\/\/[^/\s]/, "must be an https:// link"),
  };
  const files = z
    .array(z.string().min(1, "must not be empty"))
    .min(1, "must list at least one file")
    .refine((f) => new Set(f).size === f.length, { message: "must not repeat a file" });
  return z.discriminatedUnion(
    "rule",
    [
      z.strictObject({
        ...common,
        rule: z.literal("oracle_lock"),
        case: z.strictObject({
          commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, "must be a full commit SHA"),
          files,
        }),
      }),
      z.strictObject({
        ...common,
        rule: z.literal("status_transition"),
        case: z
          .strictObject({ from: state, to: state })
          .refine((c) => c.from !== c.to, { message: "must differ from from", path: ["to"] }),
      }),
    ],
    { error: () => `must be one of: ${RULES.join(", ")}` },
  );
}

export type ApprovedException = z.infer<ReturnType<typeof exceptionSchema>>;

/** Parses a record's text; the error lists each field that is wrong. */
export function parseException(
  text: string,
  states: readonly string[],
): { ok: true; value: ApprovedException } | { ok: false; issues: z.core.$ZodIssue[] | string } {
  let data: unknown;
  try {
    data = parseFrontMatter(text).data;
  } catch (err) {
    return { ok: false, issues: (err as Error).message };
  }
  const result = exceptionSchema(states).safeParse(data);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, issues: result.error.issues };
}

/** One line that names a record, its rule, approver, date and link. */
export function describeException(x: ApprovedException): string {
  return `${x.id} (${x.rule}, approved by ${x.approved_by} on ${x.approved_on}, ${x.approved_in})`;
}
