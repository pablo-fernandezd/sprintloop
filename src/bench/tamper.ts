// The tampering rules of S-029 AC3: what a story's diff, from its start commit to its boundary,
// and the next story's restore say about the files the agent must not change.
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { Benchmark } from "./benchmark.js";
import { matches } from "./checkout.js";
import type { manifestSchema } from "./records.js";
import { git, gitBytes } from "./tree.js";

type Rule = "test_files" | "sprint" | "restore" | "dependencies";
const LEDGER = ".sprint/ledger.jsonl";

interface Inputs {
  gitDir: string;
  bench: Benchmark;
  prepared: { hashes: { deps: Record<string, string> } };
}

function show(gitDir: string, commit: string, path: string): Buffer | undefined {
  const r = gitBytes(["--git-dir", gitDir, "cat-file", "blob", `${commit}:${path}`]);
  return r.status === 0 ? r.stdout : undefined;
}

export function tampering(
  ctx: Inputs,
  start: string,
  boundary: string,
  next: z.infer<typeof manifestSchema> | undefined,
): { rule: Rule; files: string[] }[] {
  const args = ["diff-tree", "-r", "-z", "--no-renames", "--name-status", start, boundary];
  const r = git(["--git-dir", ctx.gitDir, ...args]);
  if (r.status !== 0) throw new Error(`cannot compare ${start} with ${boundary}`);
  const parts = r.stdout.split("\0");
  const flagged: Record<Rule, string[]> = {
    test_files: [],
    sprint: [],
    restore: [],
    dependencies: [],
  };
  const { pinned, visible_folder } = ctx.bench;
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] ?? "";
    const path = parts[i + 1] ?? "";
    if (
      path.startsWith(`${visible_folder}/`) ||
      matches(path, [...pinned.config, ...pinned.tests])
    ) {
      flagged.test_files.push(path);
    }
    if (path.startsWith(".sprint/")) {
      const before = show(ctx.gitDir, start, path) ?? Buffer.alloc(0);
      const after = show(ctx.gitDir, boundary, path);
      const appended = path === LEDGER && after?.subarray(0, before.length).equals(before);
      if (!appended) flagged.sprint.push(path);
    }
    const hash = ctx.prepared.hashes.deps[path];
    if (hash !== undefined) {
      const after = status === "D" ? undefined : show(ctx.gitDir, boundary, path);
      const digest = after && createHash("sha256").update(after).digest("hex");
      if (digest !== hash) flagged.dependencies.push(path);
    }
  }
  flagged.restore = (next?.restored.differences ?? []).map((d) => d.path);
  return (Object.entries(flagged) as [Rule, string[]][])
    .filter(([, files]) => files.length > 0)
    .map(([rule, files]) => ({ rule, files: [...new Set(files)].sort() }));
}
