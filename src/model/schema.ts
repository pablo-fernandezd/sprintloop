import { z } from "zod";

export const STORY_ID = /^S-\d{3,}$/;
export const EPIC_ID = /^E\d+$/;

export const RISKS = ["low", "medium", "high"] as const;

/** The kinds of change that ADR 11 point 2 lists: a story declares its own in `touches` (S-041). */
export const CHANGE_KINDS = ["usage", "security", "legal", "release"] as const;
export const EVIDENCE = ["none", "optional", "required"] as const;

const oneOf = (values: readonly string[]) => ({ message: `must be one of: ${values.join(", ")}` });
const riskSchema = z.enum(RISKS, oneOf(RISKS));
const kindsSchema = z.array(z.enum(CHANGE_KINDS, oneOf(CHANGE_KINDS)));

/** Whether a value is a check a person can read: text with at least one letter or digit. */
export const isHumanCheck = (value: unknown): value is string =>
  typeof value === "string" && /[\p{L}\p{N}]/u.test(value);

const humanChecksSchema = z
  .array(z.string().refine(isHumanCheck, "must be a sentence, not empty or blank"))
  .superRefine((checks, ctx) => {
    const seen = new Set<string>();
    for (const [i, check] of checks.entries()) {
      const text = check.trim().replace(/\s+/g, " ");
      if (seen.has(text)) {
        ctx.addIssue({ code: "custom", path: [i], message: "the same check is given twice" });
      }
      seen.add(text);
    }
  });

/** Default states, used when `.sprint/workflow.yaml` is missing. */
export const DEFAULT_STATES = [
  "backlog",
  "refined",
  "specified",
  "in_progress",
  "verified",
  "in_review",
  "merged",
  "done",
] as const;

export function storySchema(states: readonly string[]) {
  const fields = z.strictObject({
    id: z.string().regex(STORY_ID, "must look like S-001"),
    title: z.string().min(1, "must not be empty"),
    epic: z.string().regex(EPIC_ID, "must look like E1"),
    status: z.string().refine((s) => states.includes(s), {
      message: `must be one of: ${states.join(", ")}`,
    }),
    risk: riskSchema,
    sprint: z.number().int().nonnegative(),
    depends_on: z.array(z.string().regex(STORY_ID, "must look like S-001")).default([]),
    scope: z.strictObject({
      include: z.array(z.string()).default([]),
      exclude: z.array(z.string()).optional(),
    }),
    issue: z.number().int().positive().optional(),
    human_checks: humanChecksSchema.optional(),
    evidence: z.enum(EVIDENCE, oneOf(EVIDENCE)).optional(),
    touches: kindsSchema.optional(),
  });
  return fields.refine((s) => s.evidence !== "required" || (s.human_checks ?? []).length > 0, {
    path: ["evidence"],
    message: "is required, but human_checks lists no check",
  });
}

export const epicSchema = z.strictObject({
  id: z.string().regex(EPIC_ID, "must look like E1"),
  title: z.string().min(1, "must not be empty"),
  release: z.string().optional(),
  first_sprint: z.number().int().nonnegative().optional(),
  stories: z.array(z.string().regex(STORY_ID, "must look like S-001")).default([]),
  issue: z.number().int().positive().optional(),
});

/** The plugin's roles, and the tiers and efforts `roles` in workflow.yaml may give them (S-025). */
export const ROLES = ["refiner", "test-author", "implementer", "reviewer", "explorer"] as const;
export const TIERS = ["light", "standard", "strong", "inherit"] as const;
export const EFFORTS = ["low", "medium", "high", "xhigh", "max", "inherit"] as const;

const routeSchema = z.strictObject({
  tier: z.enum(TIERS, { message: `must be one of: ${TIERS.join(", ")}` }).default("inherit"),
  effort: z.enum(EFFORTS, { message: `must be one of: ${EFFORTS.join(", ")}` }).default("inherit"),
});

export const rolesSchema = z.partialRecord(
  z.enum(ROLES, { message: `must be one of: ${ROLES.join(", ")}` }),
  routeSchema,
);

export type Route = z.infer<typeof routeSchema>;
export type Roles = z.infer<typeof rolesSchema>;

/** Which stories need at least one human check (S-041). Both lists must be written out. */
const humanChecksRuleSchema = z.strictObject({
  required_for: z.strictObject({ risk: z.array(riskSchema), touches: kindsSchema }),
});

export type HumanChecksRule = z.infer<typeof humanChecksRuleSchema>;

export const workflowSchema = z.object({
  version: z.literal(1),
  states: z.array(z.object({ id: z.string().min(1), description: z.string().optional() })).min(1),
  roles: rolesSchema.optional(),
  human_checks: humanChecksRuleSchema.optional(),
});

export type Story = z.infer<ReturnType<typeof storySchema>> & { file: string; body: string };
export type Epic = z.infer<typeof epicSchema> & { file: string; body: string };
