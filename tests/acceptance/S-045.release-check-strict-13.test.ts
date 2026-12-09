// Strict acceptance tests for S-045 (ADR 0008), round 13, written by the security reviewer of #156.
// They assert only what AC3, the README ("What the check guards against") and the story's
// fail-closed rule already require: a private finding's id that GitHub shows fails the check.
// GitHub (cmark-gfm 0.29.0.gfm.13, with its tag filter) reads these lines otherwise than markdown-it 15:
// - a link or image to a `javascript:`, `vbscript:`, `file:` or `data:` URL keeps its text on
//   GitHub; markdown-it's link check drops the link, so its label stays `[P](javascript:x)`;
// - an image's alt text is its label's rendered text (`![![P](u)](u)` reads `P`), and the check
//   read the raw label;
// - an `_` next to a symbol (`£`, `$`, `♥`) closes emphasis under CommonMark 0.29, not 0.31;
// - a tab before a line break is dropped on GitHub, and the check read it as a separator;
// - an autolink's text has its character references decoded on GitHub;
// - `<xmp …>`, `<title …>` (the tag filter), a lower-case declaration `<!x …>` and a tag holding a
//   no-break space are text on GitHub, so an id that runs out of one of them shows.
// - GitHub starts an HTML block at `<source>` and not at `<search>`, and a browser shows
//   consecutive HTML blocks, or a tight list item's text and an HTML block, as one run of text.
// - Every block marked "fails on c3910b8" fails at the head by design (ADR 0008 rule 5); every
//   case passes at 6166cae and 003fbaa too, so none is a regression of round 13.
// - The control block passes at the head and must keep passing.
// The orchestrator dropped 13 of the reviewer's 19 blocker tests (`_` emphasis next to a symbol, a
// reference in an autolink, HTML that GitHub shows as text or starts, ends or joins otherwise, and a
// reproduction heading such a block hides): the reviewer's fix for them adds 48 lines of code, and
// the round 13 fix admits them in the README's Limits instead, pending the maintainer's decision on
// how far the check follows GitHub's parser. The cases are kept in the review notes.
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
  "## P-001: T",
  "",
].join("\n");

type Run = { status: number | null; all: string };

function release(body: string): Run {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict13-")));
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

describe("S-045 strict 13, AC3: a link markdown-it will not make still shows its text (fails on c3910b8)", () => {
  it.each([
    // GitHub: `See P-006 here.` (the link keeps its text; its URL is dropped).
    ["a javascript: link", "See [P](javascript:x)-006 here.\n"],
    ["a vbscript: image", "See ![P](vbscript:x)-006 here.\n"],
    ["a data: reference definition", "[r]: data:x\n\nSee [P][r]-006 here.\n"],
  ])("fails on the private id after %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 13, AC3: GitHub's reading of alt text and tabs (fails on c3910b8)", () => {
  it.each([
    // GitHub: alt text `P` (an image in an image), then `-006`.
    ["an image inside an image", "See ![![P](u)](u)-006 here.\n"],
    // GitHub: alt text `P-006` (a link in an image's label).
    ["a link inside an image's label", "See ![[P](u)-006](x) here.\n"],
    // GitHub: `P-` and `-006` on two lines; the tab before the line break is dropped.
    ["a tab before a line break", "See [P](u)-\t\n-006 here.\n"],
  ])("fails on the private id with %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 13: ordinary links, images, emphasis and HTML still pass (control)", () => {
  it.each([
    ["links and images", '[docs](https://e.org/a_b) and ![logo](https://e.org/l.png "Logo")\n'],
    ["a payload link in a public finding", "The payload [click](javascript:alert(1)) runs.\n"],
    ["underscores and symbols", "Use `snake_case`, __init__ and _emphasis_; 5 € _per_ run.\n"],
    ["a tab before a line break", "A line with a trailing tab\t\nand the next line.\n"],
    ["autolinks", "See <https://e.org/a&amp;b> and <mailto:x@e.org>.\n"],
    ["keys with a no-break space", "Press <kbd>Ctrl</kbd> <kbd>C</kbd> to stop.\n"],
    ["a title block", "<title>Report</title>\n\nText after it.\n"],
    ["details", "<details><summary>Logs</summary>\n\nerror 6 at line 12\n\n</details>\n"],
    ["comment lines", "<!-- note one -->\n<!-- note two -->\nText after them.\n"],
    ["a tight list with comments", "- Run it.\n  <!-- try 6 -->\n- Read the log.\n"],
    ["video sources in a fence", "```html\n<video>\n<source src=a.mp4>\n</video>\n```\n"],
  ])("passes %s", (_name, body) => {
    const r = release(body);
    expect(r.status, r.all).toBe(0);
  });
});
