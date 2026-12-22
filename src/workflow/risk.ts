import { readWorkflowFile } from "./workflow.js";

/** The state whose move needs the reviews that the story's risk level adds. */
export const MERGED = "merged";

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The reviews that `risk.<level>.extra` in workflow.yaml adds, each named once. None when there is
 * no `risk`, no entry for the level or no `extra`; anything else that is not a list of names throws.
 * It is read here and not in `loadWorkflow`, so that a wrong `risk` stops only a move to `merged`.
 */
export function extraReviews(root: string, level: string): string[] {
  const key = `risk.${level}.extra`;
  const data = readWorkflowFile(root);
  if (!isMapping(data) || !Object.hasOwn(data, "risk")) return [];
  const { risk } = data;
  if (!isMapping(risk)) throw new Error(`workflow.yaml: ${key}: risk must be a mapping of levels`);
  if (!Object.hasOwn(risk, level)) return [];
  const entry = risk[level];
  if (!isMapping(entry)) {
    throw new Error(`workflow.yaml: ${key}: risk.${level} must be a mapping`);
  }
  if (!Object.hasOwn(entry, "extra")) return [];
  const { extra } = entry;
  const isName = (name: unknown): name is string => typeof name === "string" && name.trim() !== "";
  if (!Array.isArray(extra) || !extra.every(isName)) {
    throw new Error(`workflow.yaml: ${key} must be a list of non-empty names`);
  }
  return [...new Set(extra)];
}
