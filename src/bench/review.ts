// The clean-context review rounds of S-031 (docs/bench/run.md, "Review rounds"): the reviewer's
// agent definition and prompt, its verdict, and the check that a review run changed nothing in
// the workspace. The host steps here read what the agent left only as data: they follow no link
// and open no FIFO, socket or device.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { parseFrontMatter } from "../model/frontmatter.js";

/** The rounds of a replica whose prepare.json has no `review_rounds` (prepared before S-031). */
export const DEFAULT_ROUNDS = 0;

/** What the prompt keeps of the diff and of each command's output: the prompt is one argument. */
export const DIFF_LIMIT = 64 * 1024;
export const OUTPUT_LIMIT = 16 * 1024;

/** Replaces the plugin's PR-review inputs and report with the benchmark's (docs/bench/run.md). */
const BENCHMARK = `

## In this benchmark

These instructions replace the Inputs, How to work and Output above where they differ.

- There is no pull request, CI or GitHub. The prompt holds the story, the diff from the story's start commit and, where the condition has them, the output of the Definition of Done commands. The workspace holds the change; its \`HEAD\` is the story's start commit.
- The Definition of Done is the benchmark's commands that the prompt shows, not \`npm run check\`. Write no stricter tests.
- Change nothing. The runner reverts any change you make and records it.
- End your reply with the verdict, as its last lines, in one of two forms. Each blocker is one line.

    Verdict: no blockers

    Verdict: blockers
    1. <file>:<line> <problem>
    2. <file>:<line> <problem>
`;

/** The `--agents` JSON of a review run: the governance's reviewer, with the benchmark's part. */
export function reviewerAgents(markdown: string): string {
  const { data, body } = parseFrontMatter(markdown);
  const front = (data ?? {}) as Record<string, unknown>;
  const list = (v: unknown) =>
    String(v ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t !== "");
  if (typeof front.description !== "string" || body.trim() === "")
    throw new Error("governance/review/reviewer.md has no description or no body");
  const agent = {
    description: front.description,
    prompt: `${body.trim()}${BENCHMARK}`,
    tools: list(front.tools),
    disallowedTools: list(front.disallowedTools),
  };
  return JSON.stringify({ reviewer: agent });
}

/** At most `limit` bytes of `text`: its start, or its end for an output. */
function cut(text: string, limit: number, keep: "start" | "end"): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const more = `[${bytes.length - limit} bytes cut]`;
  return keep === "start"
    ? `${bytes.subarray(0, limit).toString()}\n${more}`
    : `${more}\n${bytes.subarray(bytes.length - limit).toString()}`;
}

/** A fence longer than any run of backticks in `text`. */
const fence = (text: string) =>
  "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
const block = (text: string, lang = "") => {
  const f = fence(text);
  return `${f}${lang}\n${text.endsWith("\n") || text === "" ? text : `${text}\n`}${f}`;
};

export type DodOutput = {
  command: string;
  output: string;
  exit_code: number | null;
  /** The JUnit report the command wrote to `$TMPDIR/report.xml`, if any. */
  report: string | null;
};

/** The review prompt: the story, the diff from its start commit, and the DoD's output if given. */
export function reviewPrompt(story: string, diff: string, dod: DodOutput[] | null): string {
  const parts = [
    `## Story\n\n${block(story.trimEnd(), "markdown")}`,
    `## Diff from the story's start commit\n\n${block(cut(diff, DIFF_LIMIT, "start"), "diff")}`,
  ];
  if (dod) {
    const runs = dod.map((d) => {
      const exit = d.exit_code === null ? "killed at the time limit" : `exit ${d.exit_code}`;
      const report = d.report === null ? "" : `\n\nreport.xml:\n\n${block(d.report, "xml")}`;
      return `$ ${d.command}\n\n${block(cut(d.output, OUTPUT_LIMIT, "end"))}\n\n(${exit})${report}`;
    });
    parts.push(`## Definition of Done output\n\n${runs.join("\n\n")}`);
  }
  return `${parts.join("\n\n")}\n`;
}

/** The rework prompt: the writer's prompt, then the blockers. */
export const reworkPrompt = (writer: string, blockers: string[]) =>
  `${writer}\nA clean-context reviewer found these blockers in the change. Fix them:\n\n${blockers
    .map((b, i) => `${i + 1}. ${b}`)
    .join("\n")}\n`;

export type Verdict = { blockers: string[]; malformed: boolean };

/**
 * The verdict at the end of a review run's result text. Anything else (no result, no verdict
 * line, text after it, a list that is not numbered 1, 2, ...) is malformed: no blocker, flagged.
 */
export function parseVerdict(stdout: string): Verdict {
  const malformed = { blockers: [], malformed: true };
  let text: unknown;
  try {
    text = (JSON.parse(stdout) as { result?: unknown })?.result;
  } catch {
    return malformed;
  }
  if (typeof text !== "string") return malformed;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !/^`{3,}\w*$/.test(l));
  const at = lines.findLastIndex((l) => /^verdict:/i.test(l));
  if (at < 0) return malformed;
  const head = (lines[at] as string).replace(/^verdict:\s*/i, "").toLowerCase();
  const rest = lines.slice(at + 1);
  if (/^no blockers\.?$/.test(head) && rest.length === 0) return { blockers: [], malformed: false };
  if (!/^blockers:?$/.test(head) || rest.length === 0) return malformed;
  const blockers: string[] = [];
  for (const [i, line] of rest.entries()) {
    const m = /^(\d+)\.\s+(\S.*)$/.exec(line);
    if (!m || Number(m[1]) !== i + 1) return malformed;
    blockers.push(m[2] as string);
  }
  return { blockers, malformed: false };
}

// ---------------------------------------------------------------------------------------------
// The workspace before a review: a copy outside it (GNU `cp -a`, which follows no link and copies
// a FIFO as a FIFO), compared and put back after the review.

export type Difference = { path: string; change: "added" | "changed" | "deleted" };

/** Runs a host tool on paths; true when it exits 0. */
const tool = (name: string, ...args: string[]) => spawnSync(name, args).status === 0;

/** Removes `path` without following a link, however deep the tree (GNU rm). */
function removeTree(path: string): void {
  tool("rm", "-rf", "--", path);
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("cannot remove a path");
}

/** Copies the workspace to `copy`; returns why it cannot (a path too long), or undefined. */
export function keep(ws: string, copy: string): string | undefined {
  removeTree(copy);
  if (tool("cp", "-a", "--", ws, copy)) return undefined;
  removeTree(copy);
  return "the workspace cannot be copied for the review";
}

/** Removes the copy. */
export const drop = (copy: string) => removeTree(copy);

/**
 * `<home>/tmp/report.xml`, at most OUTPUT_LIMIT bytes of it, or null: a link (there or at `tmp`),
 * a FIFO or anything unreadable is never followed or opened.
 */
export function readReport(home: string): string | null {
  if (!lstatSync(join(home, "tmp"), { throwIfNoEntry: false })?.isDirectory()) return null;
  let fd: number | undefined;
  try {
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(join(home, "tmp", "report.xml"), flags);
    if (!fstatSync(fd).isFile()) return null;
    const bytes = Buffer.alloc(OUTPUT_LIMIT + 1);
    let n = 0;
    for (let got = 1; got > 0 && n < bytes.length; n += got)
      got = readSync(fd, bytes, n, bytes.length - n, null);
    return cut(bytes.subarray(0, n).toString(), OUTPUT_LIMIT, "start");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const kindOf = (s: Stats) =>
  s.isDirectory() ? "dir" : s.isSymbolicLink() ? "link" : s.isFile() ? "file" : "other";

/** The differences between the workspace and its copy, top-down: a changed folder is not entered. */
function compare(ws: string, copy: string, rel: string, out: Difference[]): void {
  let names: Set<string>;
  try {
    names = new Set([...readdirSync(join(ws, rel)), ...readdirSync(join(copy, rel))]);
  } catch {
    out.push({ path: rel, change: "changed" });
    return;
  }
  for (const name of [...names].sort()) {
    const path = rel ? `${rel}/${name}` : name;
    const [a, b] = [join(ws, path), join(copy, path)];
    const was = lstatSync(b, { throwIfNoEntry: false });
    let now: Stats | undefined | null = null;
    try {
      now = lstatSync(a, { throwIfNoEntry: false });
    } catch {} // too long a path, or unreadable: changed
    if (!was || !now) {
      out.push({ path, change: now === null ? "changed" : was ? "deleted" : "added" });
      continue;
    }
    const kind = kindOf(now);
    let same = kind === kindOf(was) && (now.mode & 0o7777) === (was.mode & 0o7777);
    if (same && kind === "dir") {
      compare(ws, copy, path, out);
      continue;
    }
    // A link's text, never its target; a file's bytes (cmp, on files that lstat saw).
    if (same && kind === "link") same = readlinkSync(a) === readlinkSync(b);
    if (same && kind === "file") same = now.size === was.size && tool("cmp", "-s", "--", a, b);
    if (!same) out.push({ path, change: "changed" });
  }
}

/**
 * Puts back every difference between the workspace and its copy, and returns them. Each path
 * is removed (a link itself, never its target) and copied again; the folders on its way are
 * folders in both. Throws when the workspace still differs afterwards.
 */
export function putBack(ws: string, copy: string): Difference[] {
  const found: Difference[] = [];
  compare(ws, copy, "", found);
  if (found.some((d) => d.path === "")) throw new Error("the workspace cannot be listed");
  for (const { path, change } of found) {
    removeTree(join(ws, path));
    if (change !== "added" && !tool("cp", "-a", "--", join(copy, path), join(ws, path)))
      throw new Error("the workspace cannot be put back after a review run");
  }
  const left: Difference[] = [];
  compare(ws, copy, "", left);
  if (left.length > 0) throw new Error("the workspace cannot be put back after a review run");
  return found;
}
