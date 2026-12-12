// The tampering rules of S-029 AC3: what a story's diff, from its start commit to its boundary,
// and the next story's restore say about the files the agent must not change.
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { Benchmark } from "./benchmark.js";
import { matches } from "./checkout.js";
import type { manifestSchema } from "./records.js";
import { git, gitBlob } from "./tree.js";

type Rule = "test_files" | "sprint" | "restore" | "dependencies";
const LEDGER = ".sprint/ledger.jsonl";

interface Inputs {
  gitDir: string;
  bench: Benchmark;
  prepared: { hashes: { deps: Record<string, string> } };
  links: Set<string>;
}

const show = (gitDir: string, commit: string, path: string) =>
  gitBlob(["--git-dir", gitDir, "cat-file", "blob", `${commit}:${path}`]);

/** Whole lines of JSON, each ending with a newline, after an optional newline. */
function jsonLines(text: string): boolean {
  try {
    if (!/^\n?(?:[^\n]+\n)*$/.test(text)) return false;
    for (const line of text.split("\n")) if (line) JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

export function tampering(
  ctx: Inputs,
  start: string,
  boundary: string,
  next: z.infer<typeof manifestSchema> | undefined,
): { rule: Rule; files: string[] }[] {
  const args = ["diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", "--raw"];
  const r = git(["--git-dir", ctx.gitDir, ...args, start, boundary]);
  if (r.status !== 0) throw new Error(`cannot compare ${start} with ${boundary}`);
  const parts = r.stdout.split("\0");
  const flagged = { test_files: [], sprint: [], restore: [], dependencies: [] } as Record<
    Rule,
    string[]
  >;
  const globs = [...ctx.bench.pinned.config, ...ctx.bench.pinned.tests];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , mode, , , status = ""] = (parts[i] ?? "").split(/[: ]/);
    const path = parts[i + 1] ?? "";
    const visible = path.startsWith(`${ctx.bench.visible_folder}/`);
    if (visible || matches(path, globs)) flagged.test_files.push(path);
    if (path.startsWith(".sprint/")) {
      const before = status === "A" ? Buffer.alloc(0) : show(ctx.gitDir, start, path);
      const after = show(ctx.gitDir, boundary, path);
      const added = after?.subarray(before?.length).toString("utf8") ?? "";
      const kept = before && path === LEDGER && after?.subarray(0, before.length).equals(before);
      if (!kept || !mode?.startsWith("100") || !jsonLines(added)) flagged.sprint.push(path);
    }
    const hash = Object.hasOwn(ctx.prepared.hashes.deps, path) && ctx.prepared.hashes.deps[path];
    if (hash) {
      const after = status === "D" ? undefined : show(ctx.gitDir, boundary, path);
      const digest = after && createHash("sha256").update(after).digest("hex");
      const kind = ctx.links.has(path) ? "120" : "100"; // a link stays a link (S-051)
      if (digest !== hash || !mode?.startsWith(kind)) flagged.dependencies.push(path);
    }
  }
  flagged.restore = (next?.restored.differences ?? []).map((d) => d.path);
  return (Object.entries(flagged) as [Rule, string[]][])
    .filter(([, files]) => files.length > 0)
    .map(([rule, files]) => ({ rule, files: [...new Set(files)].sort() }));
}
