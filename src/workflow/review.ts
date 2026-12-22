import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `review.max_rounds` of workflow.yaml, or undefined when the file has no `review` key. Anything
 * else than a whole number of 1 or more throws. It is read here and not in `loadWorkflow`, so that
 * a wrong value stops only the move that the cap guards (S-056).
 */
export function maxReviewRounds(root: string): number | undefined {
  const file = join(root, ".sprint", "workflow.yaml");
  const data: unknown = parse(readFileSync(file, "utf8"), { logLevel: "error" });
  if (!isMapping(data) || !Object.hasOwn(data, "review")) return undefined;
  const rounds = isMapping(data.review) ? data.review.max_rounds : undefined;
  if (typeof rounds !== "number" || !Number.isSafeInteger(rounds) || rounds < 1) {
    throw new Error("workflow.yaml: review.max_rounds must be a whole number of 1 or more");
  }
  return rounds;
}
