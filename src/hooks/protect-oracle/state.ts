// PostToolUse hook (S-047): after every tool call, the protected files of each project with a
// story in progress must match HEAD, whichever process wrote them. Exit 2 lists them otherwise.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MalformedInput } from "./errors.js";
import { mayAffect, normalizePattern, staticPrefix } from "./glob.js";
import { activeStories, canonical, projects, readProtectedPaths } from "./policy.js";

type Change = { path: string; kind: "changed" | "deleted" | "new" | "staged"; inGit: boolean };

/** Git without the system and user config, inherited `GIT_*` variables or the fsmonitor. */
function git(root: string, args: string[], index?: string): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
  Object.assign(env, { GIT_OPTIONAL_LOCKS: "0" }, index ? { GIT_INDEX_FILE: index } : {});
  const off = ["core.fsmonitor=false", "core.untrackedCache=false", "core.quotePath=false"];
  const options = off.flatMap((c) => ["-c", c]);
  try {
    return execFileSync("git", ["--no-replace-objects", ...options, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: 20_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
    const why = stderr.split("\n")[0] || (err as Error).message;
    throw new Error(`git ${args[0]} failed in ${root}: ${why}`);
  }
}

/** Protected files of `root` unlike HEAD: work tree through a fresh index, and the real index. */
export function lockedChanges(root: string, patterns: string[]): Change[] {
  const prefix = git(root, ["rev-parse", "--show-prefix"]).trim();
  const folders = patterns.map((p) => staticPrefix(normalizePattern(p)).join("/"));
  const literal = [...new Set(folders)].map((f) => `:(literal,icase)${f}`);
  const specs = ["--", ...(folders.includes("") ? ["."] : literal)];
  const ours = (path: string) => {
    const rel = path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
    return rel !== undefined && patterns.some((p) => mayAffect(rel, p)) ? rel : undefined;
  };
  const changes = new Map<string, Change>();
  const temp = mkdtempSync(join(tmpdir(), "spl-oracle-"));
  try {
    // A fresh index from HEAD has no flags and no cached times: git hashes every file.
    const index = join(temp, "index");
    git(root, ["read-tree", "HEAD"], index);
    const flags = ["--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"];
    const status = git(root, ["status", ...flags, "--no-renames", ...specs], index);
    for (const entry of status.split("\0").filter((e) => e.length > 3)) {
      const path = ours(entry.slice(3));
      const code = entry.slice(0, 2);
      const kind = code === "??" ? "new" : code.includes("D") ? "deleted" : "changed";
      if (path !== undefined) changes.set(path, { path, kind, inGit: kind !== "new" });
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const diff = ["diff-index", "--cached", "--name-only", "-z", "--no-renames", "HEAD"];
  for (const name of git(root, [...diff, "--ignore-submodules=none", ...specs]).split("\0")) {
    const path = name === "" ? undefined : ours(name);
    if (path === undefined) continue;
    // A staged file: `git restore` also takes back one HEAD does not have.
    changes.set(path, { ...(changes.get(path) ?? { path, kind: "staged" }), inGit: true });
  }
  return [...changes.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

const quote = (p: string) => (/^[\w./@%+=:,-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`);

/** The message for one project, or undefined when nothing is locked and changed. */
function reportFor(root: string): string | undefined {
  const active = activeStories(root);
  if (active.length === 0) return undefined;
  const changes = lockedChanges(root, readProtectedPaths(root));
  if (changes.length === 0) return undefined;
  const are = active.length > 1 ? "are" : "is";
  return [
    `Sprintloop's test oracle is locked while ${active.join(", ")} ${are} in_progress, and after this tool call these locked files no longer match HEAD:`,
    ...changes.map((c) => `  ${c.path} (${c.kind})`),
    `Restore them now, from the project root ${root}:`,
    ...changes.map((c) =>
      c.inGit
        ? `  git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits -- ${quote(c.path)}`
        : `  git clean -f -- ${quote(c.path)}`,
    ),
    "If a locked test is wrong, do not change it: stop and report it.",
  ].join("\n");
}

/** Runs the hook on its stdin; returns the exit code (2 blocks) and the message for stderr. */
export function postToolUse(stdin: string, env = process.env): { code: number; message: string } {
  try {
    const input: unknown = JSON.parse(stdin);
    if (Object(input) !== input || Array.isArray(input)) {
      throw new MalformedInput("hook input is not a JSON object");
    }
    const at = (input as { cwd?: unknown }).cwd;
    const cwd = canonical(typeof at === "string" && at !== "" ? at : process.cwd());
    const anchor = env.CLAUDE_PROJECT_DIR ? canonical(env.CLAUDE_PROJECT_DIR) : cwd;
    const reports = projects(cwd, anchor, [], false).flatMap((root) => reportFor(root) ?? []);
    return { code: reports.length > 0 ? 2 : 0, message: reports.join("\n\n") };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      code: 2,
      message: `Sprintloop's oracle check after the call failed closed: ${message}`,
    };
  }
}
