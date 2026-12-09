// Strict acceptance tests for S-045 (ADR 0008), round 16, written by the security reviewer of #156.
// They assert only what AC3 and the README ("What the check guards against") already require: a
// private finding's id that GitHub shows fails the check. GitHub is cmark-gfm 0.29.0.gfm.13 and a
// browser; markdown-it 15 and cmark-gfm build the same structure for every body below (an HTML
// block, or the same inline HTML in a paragraph). A browser takes an `<img>` tag's first `alt`
// attribute as HTML tokenizes the tag, shows that text when the image does not load, and shows
// nothing for a loaded 1-pixel image.
// - The head reads an `<img>` as its alt with comments removed and as nothing with comments kept.
//   A comment that holds `>` or `<` breaks the comments-kept reading, so an id split by a loaded
//   1-pixel image, or by an `<img>` whose `alt` the check misreads, gets through. 6166cae,
//   003fbaa, c3910b8 and bbbe5e9 read every `<img>` as nothing and refuse these: regressions.
// - The head's `TAG` misses an `alt` straight after a quoted value, gives up at a quote inside an
//   unquoted value, takes an `alt=` after a `/` inside an unquoted value, and ends an unquoted
//   value at a no-break space. 6617e84 refuses the first two; with comments kept, it also read an
//   `<img>` as its alt, which the README's sentence on a `<!--` inside an attribute value needs.
// - Only the HTML reading of a paragraph's source reads an `<img>` as its alt, and it reads as a
//   tag what GitHub shows as text (`<img/ alt="x">`) or as a link. 6617e84 refuses the first.
//   Its block needs a rendered reading with each `<img>` as its alt (+3 lines); the README's
//   Limits admit the linked badge today.
// Every block marked "fails at a9ca625" fails at the head by design (ADR 0008 rule 5). The block
// marked "passes at a9ca625" kills mutants of the round 15 code that every earlier file lets
// through (alt read only with comments kept; the last alt; no skipping of quoted values). The
// control block passes at the head and must keep passing.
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

function release(body: string, timeout = 30_000): Run {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict16-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), `${FRONT}${body}`);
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

function failsClosed(body: string) {
  const r = release(body);
  expect(r.status, r.all).toBe(1);
  expect(r.all).not.toMatch(STACK);
  expect(r.all).toMatch(PRIVATE);
  expect(r.all).not.toMatch(/P-006: medium, open/);
}

const PIXEL = 'src="https://example.org/pixel.png" width="1"';

describe("S-045 strict 16, AC3: an <img> and a comment that holds > or < (fails at a9ca625)", () => {
  it.each([
    // No alt at all. GitHub, loaded or not: `P-006`. The head reads `P-x.png006` with comments
    // removed (the `alt=` inside the path) and `P-!-- a006` with comments kept.
    ["an <img> with no alt", "<p>P-<img src=/a/alt=x.png width=1><!-- a<b -->006</p>\n"],
    // GitHub, the 1-pixel image loaded: `P-006`. The head reads `Px-006` and `Pb -->-006`.
    ["a loaded 1-pixel image", `<p>P<img alt="x" ${PIXEL}><!-- a -> b --!>-006</p>\n`],
    [
      "a loaded 1-pixel image, a < in the comment",
      `<p>P<img alt="x" ${PIXEL}><!-- a<b --!>-006</p>\n`,
    ],
    // `"src` with no space: CommonMark takes no such tag, so markdown-it's second reading reads it
    // as text, while a browser reads it as an <img>. GitHub, loaded: `P-006`.
    [
      "a loaded 1-pixel image, no space before src",
      `<div>\nP<img alt="x"${PIXEL}><!-- a>b -->-006\n</div>\n`,
    ],
  ])("fails on the private id split by %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 16, AC3: an <img> tag's first alt, as HTML reads the tag (fails at a9ca625)", () => {
  it.each([
    // A new attribute may follow a quoted value with no space. GitHub: `P-006`. 6617e84 refuses.
    ["straight after a quoted value", '<p><img src="x.png"alt="P" width="20">-006</p>\n'],
    // `it's` is one unquoted value. GitHub: `P-006`. The head reads no alt. 6617e84 refuses.
    ["after an unquoted value with a quote", '<p><img title=it\'s alt="P" src="x.png">-006</p>\n'],
    // `/img/alt=x.png` is one unquoted value: the first alt is `P`. GitHub: `P-006`.
    [
      "after an unquoted value that holds /alt=",
      '<p><img src=/img/alt=x.png alt="P" width="20">-006</p>\n',
    ],
    // An unquoted value runs to a space, tab or line break. GitHub: `x"P-006`.
    ["unquoted and holding a quote", '<p><img alt=x"P src="x.png">-006</p>\n'],
    // A no-break space is no HTML whitespace: the value is `x P`. GitHub: `See x P-006 here.`
    ["unquoted and holding a no-break space", "See <img alt=x P src=x.png>-006 here.\n"],
    // The `<!--` in the title hides the rest when comments are removed; the README says the
    // comments-kept reading finds such an id. GitHub: `P-006 -->`. 6617e84 refuses.
    [
      "after a <!-- in an attribute value",
      '<a title="<!--"></a><img alt="P-" src="x.png">006 -->\n',
    ],
  ])("fails on the private id in an <img> alt %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 16, AC3: an <img> alt next to what GitHub shows as text (fails at a9ca625)", () => {
  it.each([
    // CommonMark takes no `<img/ …>` tag: GitHub shows `<img/ alt="x">P-006`. The HTML reading
    // reads `xP-006`, the rendered one `<img/ alt="x">-006`. 6617e84 refuses.
    ["after an <img/ …> shown as text", '<img/ alt="x"><img alt="P" src="y.png">-006\n'],
    // A linked badge. GitHub: `See P-006 here.` The HTML reading: `See [P](https://e.org/s)-006`.
    ["inside link syntax", 'See [<img alt="P" src="x.png">](https://e.org/s)-006 here.\n'],
    // An empty link shows nothing. GitHub: `See P-006 here.`
    ["before an empty link", 'See <img alt="P-" src="x.png">[](u)006 here.\n'],
  ])("fails on the private id in an <img> alt %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 16, AC3: the round 15 <img> reading (passes at a9ca625)", () => {
  it.each([
    // GitHub: `See P-006 here.` Reading the alt with comments kept only lets it through.
    ["before a comment that holds >", 'See <img alt="P" src="x.png"><!-- a>b -->-006 here.\n'],
    // A browser takes the first alt. Taking the last lets it through.
    ["given twice", 'See <img alt="P" src="x.png" alt="y">-006 here.\n'],
    // `alt=x` sits inside a quoted value. Not skipping quoted values lets it through.
    [
      "after alt= inside a quoted value",
      'See <img title="a alt=x" alt="P" src="y.png">-006 here.\n',
    ],
  ])("fails on the private id in an <img> alt %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 16: <img> tags stay linear", () => {
  it("judges 1 MB of an <img> with many attributes and no alt in under 10 s", () => {
    const room = MAX_BYTES - Buffer.byteLength(FRONT) - 64;
    const unit = " a= b c='d'e=\"f\"g=h/alt=i";
    const r = release(`<div>\n<img${unit.repeat(Math.floor(room / unit.length))}>\n`, 40_000);
    expect(r.status, `${r.ms} ms ${r.signal ?? ""} ${r.all}`).toBe(0);
    expect(r.ms).toBeLessThan(10_000);
  }, 60_000);
});

describe("S-045 strict 16: ordinary <img> tags and comments still pass (control)", () => {
  it.each([
    [
      "a screenshot in a paragraph",
      '<p align="center"><img src="shot.png" alt="Login page" width="400"></p>\n',
    ],
    [
      "a badge with no space before alt",
      '<div>\n<img src="b.svg"alt="build passing"> 6 tests ran.\n</div>\n',
    ],
    ["a comment with an arrow", '<!-- TODO: a -> b -->\n<img alt="P" src="p.svg"> key, then 6.\n'],
    ["an unquoted path", "<div>\n<img src=/img/alt=dark.png alt=Logo> v6\n</div>\n"],
  ])("passes %s", (_name, body) => {
    const r = release(body);
    expect(r.status, r.all).toBe(0);
  });
});
