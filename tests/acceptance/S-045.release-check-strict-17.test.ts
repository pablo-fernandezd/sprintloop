// Strict acceptance tests for S-045 (ADR 0008), round 17, written by the security reviewer of #156.
// They assert only what AC3 and the README ("What the check guards against") already require: a
// private finding's id that GitHub shows fails the check. GitHub is cmark-gfm 0.29.0.gfm.13 and a
// browser (Chromium agrees on every body below); markdown-it 15 and cmark-gfm build the same
// structure for each of them. GitHub shows an image's alt text when the image does not load, and
// nothing for a loaded 1-pixel image, whether the image is an `<img>` tag or Markdown image syntax.
// - A Markdown image (`![x](…pixel.png)`) is read only as its alt text: no reading takes it as a
//   loaded image, so a loaded 1-pixel image between `P` and `-006` hides the id. Ordinary
//   Markdown; no Limits sentence admits it; every build since 6166cae lets it through.
// - In an HTML block a browser reads a tag, processing instruction or declaration up to its first
//   `>`, a `<` inside it included (`<b x<y>` is one tag, with an attribute named `x<y`). The HTML
//   reading starts a new tag at each `<`, so the start of such a tag is read as text and splits the
//   id. The Limits admit a `<` in a tag's name or in an attribute value, not these.
// Every block marked "fails at e258d3e" fails at the head by design (ADR 0008 rule 5). The block
// marked "passes at e258d3e" kills mutants of round 16's code that every earlier file lets through
// (no comments-kept text with each <img> as its alt; in the second rendered reading, only a
// double-quoted alt, only a space after `img`, or a case-sensitive `<img`; a front matter string
// refused only when every id in it is private). The control block passes at the head and must keep
// passing.
// Everything is offline: no network, no git, no GitHub API, no model call.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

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
  "## P-001: T",
  "",
].join("\n");

type Run = { status: number | null; signal: string | null; all: string; ms: number };

function release(body: string, timeout = 30_000, front = FRONT): Run {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict17-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), `${front}${body}`);
  const t0 = Date.now();
  const args = ["--max-old-space-size=1024", CLI, "check", "release", "0.2.0", "--dir", root];
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout,
  });
  return {
    status: r.status,
    signal: r.signal,
    all: `${r.stdout}\n${r.stderr}`,
    ms: Date.now() - t0,
  };
}

const STACK = /\n\s+at .+:\d+:\d+\)?\n/;
const PRIVATE = /must stay private/;

function failsClosed(body: string, front = FRONT) {
  const r = release(body, 30_000, front);
  expect(r.status, r.all).toBe(1);
  expect(r.all).not.toMatch(STACK);
  expect(r.all).toMatch(PRIVATE);
  expect(r.all).not.toMatch(/P-006: medium, open/);
}

const PIXEL = "https://example.org/pixel.png";

describe("S-045 strict 17, AC3: a Markdown image that loads (fails at e258d3e)", () => {
  it.each([
    // GitHub, the image loaded: `See P-006 here.` The check reads only `See Px-006 here.`
    ["in a paragraph", `See P![x](${PIXEL})-006 here.\n`],
    ["inside a link", `See [P![x](${PIXEL})-006](https://example.org/u) here.\n`],
    ["by reference", `See P![x][r]-006 here.\n\n[r]: ${PIXEL}\n`],
    ["between emphasis", `See *P*![x](${PIXEL})*-006* here.\n`],
    ["in a table cell", `| a | b |\n| - | - |\n| P![x](${PIXEL})-006 | c |\n\nAfter.\n`],
    ["in a heading", `### P![x](${PIXEL})-006\n`],
  ])("fails on the private id split by a Markdown image %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 17, AC3: a < inside a tag in an HTML block (fails at e258d3e)", () => {
  it.each([
    // A browser reads `<b x<y>` as one tag. GitHub: `P-006`. The check reads `b xP-006`.
    ["an attribute name", "<div>\n<b x<y>P</b>-006\n</div>\n"],
    ["an end tag's attribute name", "<div>\nP</b x<y>-006\n</div>\n"],
    // `<?x<b>` is one bogus comment, up to its first `>`. GitHub: `P-006`.
    ["a processing instruction", "<div>\nP<?x<b>-006\n</div>\n"],
    // GitHub, the image loaded: `P-006`. The check reads `Pimg x-006`.
    ["a loaded 1-pixel image", `<div>\nP<img x<y src="${PIXEL}" width="1">-006\n</div>\n`],
    // GitHub, the image not loaded: `P-006`. The check reads `img x-006`.
    ["an <img> alt", '<div>\n<img x<y alt="P" src="https://example.org/a.png">-006\n</div>\n'],
  ])("fails on the private id split by %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 17, AC3: round 16's readings, each needed (passes at e258d3e)", () => {
  it.each([
    // `"src` with no space: no CommonMark tag, so only the HTML reading takes it as an <img>. The
    // `<!--` in the title hides the rest with comments removed. GitHub: `P-006 -->`.
    [
      "with comments kept and its alt read",
      '<div>\n<b title="<!--"></b><img alt="P"src="x.png">-006 -->\n</div>\n',
    ],
    // Linked badges: only the second rendered reading takes the alt. GitHub: `See P-006 here.`
    [
      "single-quoted in a link",
      "See [<img alt='P' src=\"x.png\">](https://example.org/s)-006 here.\n",
    ],
    ["unquoted in a link", 'See [<img alt=P src="x.png">](https://example.org/s)-006 here.\n'],
    [
      "after a tab in a link",
      'See [<img\talt="P" src="x.png">](https://example.org/s)-006 here.\n',
    ],
    ["upper case in a link", 'See [<IMG ALT="P" SRC="x.png">](https://example.org/s)-006 here.\n'],
  ])("fails on the private id in an <img> alt %s", (_name, body) => failsClosed(body));

  it("fails on a public finding's title that names a private id and a public one", () => {
    // README: every string of the front matter is searched. `\x2D` is a YAML escape for `-`.
    const front = FRONT.replace("title: T,", 'title: "See P\\x2D006 and P-001",');
    expect(front).toContain("P\\x2D006");
    const r = release("", 30_000, front);
    expect(r.status, r.all).toBe(1);
    expect(r.all).not.toMatch(STACK);
    expect(r.all).toMatch(PRIVATE);
  });
});

describe("S-045 strict 17: HTML blocks stay linear", () => {
  it.each([
    ["tags that never close", "<a"],
    ["a < inside many tags", "<b x<y>"],
  ])(
    "judges 1 MB of %s in an HTML block in under 10 s",
    (_name, unit) => {
      const room = MAX_BYTES - Buffer.byteLength(FRONT) - 64;
      const r = release(`<div>\n${unit.repeat(Math.floor(room / unit.length))}\n`, 40_000);
      expect(r.status, `${r.ms} ms ${r.signal ?? ""} ${r.all}`).toBe(0);
      expect(r.ms).toBeLessThan(10_000);
    },
    60_000,
  );
});

describe("S-045 strict 17: ordinary images and HTML still pass (control)", () => {
  it.each([
    ["a screenshot, then a step", "![Login page](shot.png)\n\nStep 6: sign in.\n"],
    [
      "a badge before a count",
      "See ![build passing](https://img.shields.io/badge/build-passing-green.svg) and 6 tests.\n",
    ],
    [
      "a row of linked badges",
      "[![CI](https://example.org/ci.svg)](https://example.org/ci)[![npm v6](https://example.org/npm.svg)](https://example.org/npm)\n",
    ],
    [
      "a table of badges",
      "| Badge | Note |\n| --- | --- |\n| ![CI](ci.svg) | 6 tests |\n\nAfter.\n",
    ],
    ["a comparison in an HTML block", "<div>\n<p>When a < b, 6 rows move.</p>\n</div>\n"],
    [
      "an <img> in an HTML block, then a page number",
      '<div>\n<img src="shot.png" alt="Login page" width="400">\n</div>\n\nPage 6 shows it.\n',
    ],
  ])("passes %s", (_name, body) => {
    const r = release(body);
    expect(r.status, r.all).toBe(0);
  });
});
