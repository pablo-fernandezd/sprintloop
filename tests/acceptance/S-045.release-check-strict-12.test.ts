// Strict acceptance tests for S-045 (ADR 0008), round 12, written by the security reviewer of #156.
// They assert only what AC3, the README ("Tables", "Limits") and the story's fail-closed rule
// already require. GitHub, where a report is read, builds tables by cmark-gfm's block rules:
// - a delimiter row needs no pipe (`a` over `:-` is a one-column table), and its cells may hold
//   a vertical tab or form feed around the dashes;
// - a table ends at an indented line (indented code), a list item, an HTML line, a blank line;
// - the lines above the header row stay a paragraph of their own;
// - a list marker followed by a vertical tab or form feed starts a list item, even under a paragraph.
// markdown-it, with tables off, reads all of these as one paragraph, so a tag or comment that
// opens before GitHub's break and closes after it hides a private id that GitHub shows as text.
// - The blocks marked "fails on 003fbaa" fail at the head by design (ADR 0008 rule 5).
//   (1) The head refuses a table whose tag spans lines by comparing line counts, and a character
//   reference for a line feed (`&#10;`, `&NewLine;`, `&#xA;`) adds a line to the rendered text:
//   6166cae refused every case, the head passes them. (2) The head reads a paragraph by cell, and
//   refuses an ambiguous table, only when the paragraph holds a pipe. (3) The head's delimiter
//   row allows only spaces and tabs, and nothing refuses a vertical tab or form feed. (4) The head
//   reads HTML by markdown-it 15's grammar (CommonMark 0.31, JavaScript white space), which takes
//   as HTML some text that cmark-gfm renders as Markdown; this one is older than round 12.
// - The block "passes at 003fbaa" kills mutants of the table rule that every earlier file lets
//   through: a delimiter row that needs a leading pipe, an odd line only at column 0, and no check
//   of a Setext `-` line (which lets a reproduction under "Summary" on GitHub pass as P-001's).
// - The control block passes at the head and must keep passing: ordinary tables and text, and
//   prose lines that start with HTML or a number (kills a mutant that drops the table gate).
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

type Run = { status: number | null; all: string };

function release(body: string): Run {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict12-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), `${FRONT}${body}`);
  const r = spawnSync(process.execPath, [CLI, "check", "release", "0.2.0", "--dir", root], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30_000,
  });
  return { status: r.status, all: `${r.stdout}\n${r.stderr}` };
}

const STACK = /\n\s+at .+:\d+:\d+\)?\n/;

function failsClosed(body: string) {
  const r = release(body);
  expect(r.status, r.all).toBe(1);
  expect(r.all).not.toMatch(STACK);
  expect(r.all).not.toMatch(/P-006: medium, open/);
}

const NL3 = "&#10;&#10;&#10;";

describe("S-045 strict 12, AC3: a line feed reference does not hide a tag over a table's lines (fails on 003fbaa)", () => {
  it.each([
    // GitHub: the paragraph above the header row reads `x <a title=" P -006` as text.
    ["a tag above the header row", `x <a title="\nP\n-006\n"> | b${NL3} |\n| - | - |\n`],
    ["a comment above the header row", `x <!--\nP-\n006\n--> | b${NL3} |\n| - | - |\n`],
    [
      "named and hex references",
      'x <a title="\nP\n-006\n"> | b&NewLine;&#xA;&#x0a; |\n| - | - |\n',
    ],
    // GitHub: the indented line ends the table (indented code); `P -006` is a paragraph.
    [
      "a tag over indented code",
      `| a${NL3} | b |\n| - | - |\n| x <a title=" | y |\n    z\nP\n-006"> |\n`,
    ],
    [
      "a comment over indented code",
      `| a${NL3} | b |\n| - | - |\n| x <!-- | y |\n    z\nP-\n006 --> |\n`,
    ],
  ])("fails on the private id with %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 12, AC3: a table without a pipe is read as a table (fails on 003fbaa)", () => {
  it.each([
    // GitHub: a one-column table, then a list from 2 whose item reads `P -006">`.
    ["a list from 2 under it", 'a\n:-\nx <a title="\n2. P\n-006">\n'],
    // GitHub: the indented line ends the table; `P- 006 -->` is a paragraph.
    ["indented code under it", "a\n-:\nx <!--\n    y\nP-\n006 -->\n"],
    // GitHub: indented code ends the table, `[r]: /u` defines r, and the link reads P-006.
    ["a reference definition after it", "a\n:-:\n    z\n[r]: /u\n\nSee [P][r]-006.\n"],
  ])("fails on the private id with %s", (_name, body) => failsClosed(body));

  // GitHub: a table, an empty list item, then the reproduction under "Summary". markdown-it: a
  // Setext heading "P-001: x" that puts the reproduction in P-001's section.
  it("fails on a reproduction that a dash line moves into a public section", () => {
    failsClosed("## Summary\n\nP-001: x\n:-\n-\n\n### Reproduction\n\n1. Run it.\n");
  });
});

describe("S-045 strict 12, AC3: a vertical tab or form feed does not change the reading (fails on 003fbaa)", () => {
  it.each([
    [
      "a delimiter row that ends in a vertical tab",
      '| a | b |\n| - | - |\v\n| x <a title=" | y |\n2. P\n-006"> |\n',
    ],
    ["a form feed in a delimiter cell", "| a |\n|\f- |\n    z\n[r]: /u\n\nSee [P][r]-006.\n"],
    ["a list item after a form feed, no table", 'x <a title="\n-\fP\n-006">\n'],
    ["a list item after a vertical tab, no table", "x <!--\n+\vP-\n006 -->\n"],
  ])("fails on the private id with %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 12, AC3: HTML that markdown-it reads and GitHub does not hides nothing (fails on 003fbaa)", () => {
  it.each([
    // markdown-it's block names include `search` (CommonMark 0.31); cmark-gfm's do not, so on
    // GitHub the line goes on the paragraph and the link renders P-006.
    ["a <search> line under a paragraph", "Notes:\n<search>\n[P]()-006\n"],
    // cmark-gfm reads `<!` as a declaration only before an upper-case name and white space.
    ["a lower-case declaration", "See <!x [P]()-006 >.\n"],
    // cmark-gfm's tags allow only ASCII white space; markdown-it's `\s` takes U+00A0 too.
    ["a no-break space inside a tag", 'x <a b="[P]()-006"> y\n'],
  ])("fails on the private id with %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 12, AC3: the table rule holds without outer pipes (passes at 003fbaa)", () => {
  it.each([
    ["a tag over indented code", 'a | b\n--- | ---\nx <a title=" | y\n    z\nP\n-006">\n'],
    ["a comment over a list from 2", "a | b\n--- | ---\nx <!-- | y\n2. P-\n006 -->\n"],
    // GitHub: an indented footnote line ends the table, and `[r]: /u` then defines r.
    ["an indented footnote line", "| a | b |\n| - | - |\n  [^1]:\n   [r]: /u\n\nSee [P][r]-006.\n"],
  ])("fails on the private id with %s", (_name, body) => failsClosed(body));

  // GitHub: a table, an empty list item, then the reproduction under "Summary".
  it("fails on a reproduction that a dash line under a table moves into a public section", () => {
    failsClosed("## Summary\n\nP-001: x | y\n--- | ---\n-\n\n### Reproduction\n\n1. Run it.\n");
  });
});

describe("S-045 strict 12: ordinary tables and text still pass (control)", () => {
  it.each([
    [
      "a table with a blank line after it",
      "| Step | Result |\n|---|---|\n| 1 | ok |\n\nText after.\n",
    ],
    ["a table under a paragraph line", "Results:\n| a | b |\n|---|---|\n| 1 | 2 |\nSee above.\n"],
    ["a table without outer pipes", "Step | Command\n--- | ---\n1 | `x`\n"],
    ["a one-column table without pipes", "Step\n:--\nRun it\nRead it\n"],
    ["a line feed reference in a cell", "| a&#10;b | c |\n| - | - |\n| 1 | 2 |\n"],
    ["tabs in a table", "| a\t| b |\n|\t- | - |\n| 1 | 2 |\n"],
    [
      "a link and code in cells",
      "| Id | Note |\n| - | - |\n| P-001 | [x](https://x) and `a \\| b` |\n",
    ],
    [
      "inline HTML at the start of a line",
      "We piped `a | b` and pressed\n<kbd>Ctrl</kbd> to stop it.\n",
    ],
    [
      "a number at the start of a line",
      "We ran `a | b`; it failed on try\n2. It passed on try 3.\n",
    ],
  ])("passes %s", (_name, body) => {
    const r = release(`## P-001: T\n\n${body}`);
    expect(r.status, r.all).toBe(0);
  });
});
