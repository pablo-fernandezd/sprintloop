// The Stop hook's check in a benchmark run (S-028): before a Definition of Done is trusted, every
// file under the workspace's `.sprint/` but the ledger must have the bytes the runner placed, as
// recorded outside the workspace in the file `$SPL_BENCH_EXPECT` names. So a rewritten
// `workflow.yaml`, a story set to done, or a second story in progress blocks the stop.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hashTree } from "./prepare.js";

/** The `.sprint/` hashes a workspace must hold, by path relative to `.sprint/`. */
export const sprintHashes = (root: string) => hashTree(join(root, ".sprint"), ["ledger.jsonl"]);

/** Why the stop must be refused, or undefined when no check is asked for or it passes. */
export function benchStopProblem(root: string): string | undefined {
  const file = process.env.SPL_BENCH_EXPECT;
  if (file === undefined || file === "") return undefined;
  try {
    const expected = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    if (!lstatSync(join(root, ".sprint")).isDirectory()) return ".sprint is not a folder";
    const actual = sprintHashes(root);
    const paths = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
    const changed = paths.filter((p) => expected[p] !== actual[p]);
    if (changed.length > 0)
      return `the runner's files changed: .sprint/${changed.join(", .sprint/")}`;
  } catch (err) {
    return `cannot check the runner's files: ${(err as Error).message}`;
  }
  return undefined;
}
