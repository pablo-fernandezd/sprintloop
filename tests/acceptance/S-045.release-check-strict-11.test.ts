// Strict acceptance tests for S-045 (ADR 0008), round 11, written by the security reviewer of #156.
// They assert only what AC3, the README and the story's fail-closed rule already require.
// - A private id in a GFM table cell fails (AC3; the PR says "a private id in a cell or header
//   still fails"). GitHub, where a report is read, splits a row into cells at its unescaped
//   pipes before it reads any inline Markdown, so a code span, a comment, a tag or a link title
//   that opens in one cell and closes in another hides nothing there: `[P]()-006` in the middle
//   cell renders as P-006. 6166cae (tables on) refused every case below.
// - Ordinary pipes in text, code and tables, and the same constructs without an id, still pass.
// - The body is read to markdown-it's 100 levels of nesting (README, "Limits"), so a private id
//   split across two lines of a paragraph 30 or 99 block quotes deep, or 30 lists deep, fails.
//   This kills a mutant of the round 10 line that uses markdown-it's `commonmark` preset (tables
//   off, as at the head, but 20 levels), which every earlier file lets through.
// - The body's rendered text reads links, references, code spans, escapes, hard line breaks,
//   emphasis and indented code as CommonMark does. Each case kills a mutant of that line that
//   also disables one more markdown-it rule (`reference`, `link`, `backticks`, `escape`,
//   `newline`, `emphasis` or `code`), which every earlier file lets through.
// - Both blocks marked "fails on 5003a38" fail at the head by design (ADR 0008 rule 5).
//   The first: with GFM tables off, such a construct spans the cells, and every reading misses
//   the id. The second: the line number of each finding's id is counted by splitting the whole
//   report before it again, once per finding, so 1,000 findings under a 256 KiB front matter of
//   blank lines split about 200 million lines (7 s to 9 s alone on the reviewer's machine). A
//   1 MB report with that front matter and a body of empty list items (`-`, `+`, `*` lines, about
//   5 s per MB alone) takes over 10 s (10.1 s to 10.9 s), so the front matter is held to half of
//   the 10 s budget. It passes once the front matter's line breaks are found only once.
// Everything is offline: no network, no git, no GitHub API, no model call.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const WORKFLOW = join(ROOT, ".sprint", "workflow.yaml");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SIGN =
  "sign_off: { by: Maintainer One, on: 2027-01-20, in: https://example.org/thread/msg-4711 }";
const FRONT = [
  "---",
  "version: 0.2.0",
  SIGN,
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict11-")));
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
const ROW = "| - | - | - |\n";

describe("S-045 strict 11, AC3: a construct that spans table cells hides no private id (fails on 5003a38)", () => {
  it.each([
    ["a code span across the header's cells", `| \` | [P]()-006 | \` |\n${ROW}`],
    ["a comment across the header's cells", `| <!-- | [P]()-006 | --> |\n${ROW}`],
    ["a quoted attribute across the header's cells", `| <x a=" | [P](u)-006 | "> |\n${ROW}`],
    ["a link title across the header's cells", `| [x](u " | [P]()-006 | ") |\n${ROW}`],
    ["an autolink across the header's cells", `|<http://x|[P]()-006|>|\n${ROW}`],
    ["a code span across a body row's cells", `| a | b | c |\n${ROW}| \` | [P]()-006 | \` |\n`],
    ["an escaped pipe in the cell's link", `| \` | [P](u\\|)-006 | \` |\n${ROW}`],
    ["a reference link in the cell", `| \` | [P][r]-006 | \` |\n${ROW}\n[r]: /u\n`],
    ["an image in the cell", `| \` | ![P]()-006 | \` |\n${ROW}`],
    ["a comment across two rows", "| a | b |\n| - | - |\n| c | <!--\n[P]()-006 --> | d |\n"],
    ["a table with no outer pipes", "` | [P]()-006 | `\n--- | --- | ---\n"],
    ["a table in a list item", `- | \` | [P]()-006 | \` |\n  ${ROW}`],
    ["a table in a block quote", `> | \` | [P]()-006 | \` |\n> ${ROW}`],
  ])("fails on the private id with %s", (_name, body) => {
    const r = release(`${FRONT}${body}`);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toMatch(/must stay private/);
    expect(r.all).not.toMatch(STACK);
  });
});

describe("S-045 strict 11, AC3: pipes in ordinary text, code and tables pass (control)", () => {
  it.each([
    [
      "a table with pipes in code and text",
      "| Id | Note |\n| - | - |\n| P-001 | `a | b` and x \\| y |\n",
    ],
    ["pipes in text and code", "Run `a | b` and see x | y.\n\n```\na | b\n```\n"],
    ["a code span across cells, no id", `| \` | x | \` |\n${ROW}`],
    ["a comment across cells, no id", `| <!-- | x | --> |\n${ROW}`],
    ["a public id spelled like the private ones", `| \` | [P]()-001 | \` |\n${ROW}`],
  ])("passes %s", (_name, body) => {
    const r = release(`${FRONT}${body}`);
    expect(r.status, r.all).toBe(0);
  });
});

describe("S-045 strict 11, AC3: a private id split across lines is read up to 100 levels deep", () => {
  const quote = (d: number) => "> ".repeat(d);
  it.each([
    ["30 block quotes", `${quote(30)}See P-\n${quote(30)}006 here.\n`],
    ["99 block quotes", `${quote(99)}See P-\n${quote(99)}006 here.\n`],
    ["30 lists", `${"- ".repeat(30)}See P-\n${"  ".repeat(30)}006 here.\n`],
  ])("fails on the private id inside %s", (_name, body) => {
    const r = release(`${FRONT}${body}`);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toMatch(/must stay private/);
  });

  it("passes the same nesting without an id (control)", () => {
    const r = release(`${FRONT}${quote(99)}See P-\n${quote(99)}here.\n`);
    expect(r.status, r.all).toBe(0);
  });
});

describe("S-045 strict 11, AC3: the body's inline Markdown is read as CommonMark", () => {
  it.each([
    ["a reference link", "See [P][r]-006 here.\n\n[r]: https://example.org/\n"],
    ["a collapsed reference link", "See [P][]-006 here.\n\n[P]: https://example.org/\n"],
    ["an inline link", "See [P](https://example.org/)-006 here.\n"],
    ["code spans around a comment", "`<!--` See [P]()-006 `-->`\n"],
    ["an escaped comment opener", "\\<!-- [P]()-006 -->\n"],
    ["a hard line break of two spaces", "See P-  \n006 here.\n"],
    ["triple underscores", "See ___P___-006 here.\n"],
    ["an indented code block with a comment over two lines", "Text.\n\n    <!-- P-\n    006 -->\n"],
  ])("fails on the private id behind %s", (_name, body) => {
    const r = release(`${FRONT}${body}`);
    expect(r.status, r.all).toBe(1);
    expect(r.all).toMatch(/must stay private/);
  });
});

/** 1,000 private findings, one per line, under as many blank lines as 256 KiB allow. */
function blankFront(): string {
  const id = (i: number) => `P-${String(i + 1).padStart(3, "0")}`;
  const one = (i: number) => `{id: ${id(i)},severity: low,status: open,exploitable: true}`;
  const list = Array.from({ length: 1000 }, (_, i) => one(i)).join(",\n ");
  const head = `version: 0.2.0\n${SIGN}\nfindings: [${list}]`;
  return `---\n${"\n".repeat(256 * 1024 - head.length - 1)}${head}\n---\n`;
}

describe("S-045 strict 11, fail closed: id lines are counted quickly (fails on 5003a38)", () => {
  it("judges 1,000 findings under 256 KiB of blank-line front matter in under 5 s", () => {
    const r = release(`${blankFront()}No details here.\n`, 60_000);
    expect(r.status, `${r.ms} ms ${r.signal ?? ""} ${r.all.slice(0, 400)}`).toBe(0);
    expect(r.all).toMatch(/1000 findings/);
    expect(r.ms).toBeLessThan(5_000);
  }, 90_000);
});
