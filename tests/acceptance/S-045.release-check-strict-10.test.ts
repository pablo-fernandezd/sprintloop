// Strict acceptance tests for S-045 (ADR 0008), round 10, written by the security reviewer of #156.
// They assert only what AC3, the README and the story's fail-closed rule already require.
// - Backslashes are removed before matching (README, "What the check guards against"), also where
//   CommonMark keeps them: `\0` is no escape, and a code span keeps every backslash. These kill
//   mutants of the first line of `fold` that keep backslashes.
// - A run of spacing combining marks (Mc) of falling classes is judged quickly, like a run of
//   nonspacing ones. This kills a mutant of that line that puts U+034F only after \p{Mn}.
// - The last block fails on 277fcef by design (ADR 0008 rule 5): markdown-it fills every short
//   table row up to the header's column count, up to 65,536 filled cells per table, so many small
//   tables turn 128 KB into about 17 million tokens; the check runs out of memory (1 GiB heap) or
//   takes minutes. It passes once the body is read without that amplification, for example with
//   markdown-it's `table` rule disabled (tables are not CommonMark).
// Everything is offline: no network, no git, no GitHub API, no model call.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/** Builds characters from code points, so that this file holds no invisible character. */
const u = (...points: number[]) => String.fromCodePoint(...points);

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const WORKFLOW = join(ROOT, ".sprint", "workflow.yaml");
const MAX_BYTES = 1024 * 1024;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FRONT = [
  "---",
  "version: 0.2.0",
  "sign_off: { by: Maintainer One, on: 2027-01-20, in: https://example.org/thread/msg-4711 }",
  "findings:",
  "  - { id: P-001, title: T, severity: low, status: fixed, surface: cli, fixed_in: https://github.com/o/r/pull/3 }",
  "  - id: P-006",
  "    severity: medium",
  "    status: open",
  "    exploitable: true",
  "---",
  "",
].join("\n");

type Run = { status: number | null; signal: string | null; all: string; ms: number };

function release(report: string, timeout = 30_000): Run {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict10-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), report);
  const t0 = Date.now();
  const args = ["--max-old-space-size=1024", CLI, "check", "release", "0.2.0", "--dir", root];
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout,
  });
  const all = `${r.stdout}\n${r.stderr}`;
  return { status: r.status, signal: r.signal, all, ms: Date.now() - t0 };
}

const STACK = /\n\s+at .+:\d+:\d+\)?\n/;

describe("S-045 strict 10, AC3: backslashes are removed before matching, where CommonMark keeps them too", () => {
  it.each([
    ["a backslash between the digits", "See P-0\\06 here."],
    ["a backslash before the last digit", "See P-00\\6 here."],
    ["backslashes in a code span", "See `P\\-\\-\\-006` here."],
    ["a backslash in a fenced code block", "```\nP-0\\06\n```"],
  ])("fails on the private id with %s", (_name, body) => {
    const r = release(`${FRONT}${body}\n`);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toMatch(/must stay private/);
    expect(r.all).not.toMatch(STACK);
  });

  it("passes backslashes next to a public id and in ordinary text (control)", () => {
    const r = release(`${FRONT}See P-0\\01, C:\\\\temp and \`a\\b\`.\n`);
    expect(r.status, r.all).toBe(0);
  });
});

/** A report whose body is `a`, then `hi` repeated, then `lo` as often, filling 1 MB. */
function halves(hi: string, lo: string): string {
  const room = MAX_BYTES - Buffer.byteLength(FRONT) - 16;
  const k = Math.floor(room / (Buffer.byteLength(hi) + Buffer.byteLength(lo)));
  return `${FRONT}a${hi.repeat(k)}${lo.repeat(k)}\n`;
}

/** A report whose body is `a`, then `unit` repeated to fill 1 MB. */
function fill(unit: string): string {
  const room = MAX_BYTES - Buffer.byteLength(FRONT) - 16;
  return `${FRONT}a${unit.repeat(Math.floor(room / Buffer.byteLength(unit)))}\n`;
}

function quick(text: string): void {
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_BYTES);
  const r = release(text, 20_000);
  expect(r.status, `${r.ms} ms ${r.signal ?? ""} ${r.all}`).toBe(0);
  expect(r.ms).toBeLessThan(10_000);
}

describe("S-045 strict 10, AC3: a run of spacing combining marks is judged quickly", () => {
  // U+1D16D (class 226) and U+1D165 (class 216) are spacing marks (Mc), not \p{Mn}.
  it("judges 1 MB of U+1D16D, then as many U+1D165, in under 10 s", () => {
    quick(halves(u(0x1d16d), u(0x1d165)));
  }, 60_000);

  it("judges 1 MB of U+1D16D and U+1D165 alternating in under 10 s", () => {
    quick(fill(u(0x1d16d, 0x1d165)));
  }, 60_000);
});

/** Many small tables, each with `n` columns and short rows that markdown-it fills to `n` cells. */
function tables(bytes: number, n = 181): string {
  const rows = Math.floor(65_536 / (n - 1));
  const one = `${"|a".repeat(n)}|\n${"|-".repeat(n)}|\n${"a\n".repeat(rows)}\n`;
  return `${FRONT}${one.repeat(Math.floor(bytes / Buffer.byteLength(one)))}`;
}

describe("S-045 strict 10, fail closed: many small tables are judged without a crash (fails on 277fcef)", () => {
  it("judges 128 KB of small tables with short rows in under 10 s, with a 1 GiB heap", () => {
    const r = release(tables(128 * 1024), 30_000);
    expect(r.status, `${r.ms} ms ${r.signal ?? ""} ${r.all.slice(0, 400)}`).toBe(0);
    expect(r.all).not.toMatch(/heap out of memory|FATAL ERROR/);
    expect(r.ms).toBeLessThan(10_000);
  }, 60_000);

  it("still fails on a private id inside a table cell (control for the fix)", () => {
    const r = release(`${FRONT}| a | b |\n| - | - |\n| x | P-006 |\n`);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toMatch(/must stay private/);
  });
});
