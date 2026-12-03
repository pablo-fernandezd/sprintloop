import { z } from "zod";

export const STORY_ID = /^S-\d{3,}$/;
export const EPIC_ID = /^E\d+$/;

export const RISKS = ["low", "medium", "high"] as const;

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
  return z.strictObject({
    id: z.string().regex(STORY_ID, "must look like S-001"),
    title: z.string().min(1, "must not be empty"),
    epic: z.string().regex(EPIC_ID, "must look like E1"),
    status: z.string().refine((s) => states.includes(s), {
      message: `must be one of: ${states.join(", ")}`,
    }),
    risk: z.enum(RISKS, { message: `must be one of: ${RISKS.join(", ")}` }),
    sprint: z.number().int().nonnegative(),
    depends_on: z.array(z.string().regex(STORY_ID, "must look like S-001")).default([]),
    scope: z.strictObject({
      include: z.array(z.string()).default([]),
      exclude: z.array(z.string()).optional(),
    }),
    issue: z.number().int().positive().optional(),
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

export const workflowSchema = z.object({
  version: z.literal(1),
  states: z.array(z.object({ id: z.string().min(1), description: z.string().optional() })).min(1),
});

export type Story = z.infer<ReturnType<typeof storySchema>> & { file: string; body: string };
export type Epic = z.infer<typeof epicSchema> & { file: string; body: string };
