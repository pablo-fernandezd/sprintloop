// Strict acceptance tests for S-045 (ADR 0008), round 15, written by the security reviewer of #156.
// They assert only what AC3 and the README ("What the check guards against": "an `<img>` tag reads
// as its `alt` text, which GitHub shows when the image does not load") already require: a private
// finding's id that GitHub shows fails the check. GitHub (cmark-gfm 0.29.0.gfm.13) and markdown-it
// 15 read every body below as the same inline HTML in the same paragraph; a browser shows the
// `alt` of an `<img>` that does not load, and takes the first `alt` attribute only:
// - the head's `TAG` stops an `alt` value at either quote and an unquoted one at `>` only, and
//   takes the first `alt` it meets anywhere in the tag: `alt=P src="x.png"` reads `P src=x.png`,
//   `alt="it's P"` reads `it`, and `data-alt="x" alt="P"` reads `x`.
// The orchestrator left out the reviewer's 4 tests of an `<img>` inside Markdown link syntax
// (`[<img alt="P" src="x.png">](u)-006`, a linked badge): only the HTML reading of the paragraph's
// source reads an `<img>` as its `alt`, and Markdown link syntax stays there. The round 15 fix
// admits them in the README's Limits instead of adding a second rendered reading.
// No older head reads an `<img>` tag's alt at all, so these are not regressions. Every block marked
// "fails at 6617e84" fails at the head by design (ADR 0008 rule 5). The block marked "passes at
// 6617e84" kills mutants that every earlier file lets through. The control block passes at the head
// and must keep passing.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict15-")));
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

describe("S-045 strict 15, AC3: an <img> tag's alt text as a browser reads it (fails at 6617e84)", () => {
  it.each([
    // GitHub, image not loaded: `See P-006 here.` The head reads `See P src=x.png-006 here.`
    ["unquoted, before another attribute", 'See <img alt=P src="x.png">-006 here.\n'],
    // GitHub: `See it's P-006 here.` The head reads `See it-006 here.`
    ["holding an apostrophe", 'See <img alt="it\'s P" src="x.png">-006 here.\n'],
    // GitHub: `See a "quoted" P-006 here.` The head reads `See a -006 here.`
    ["holding a double quote", 'See <img alt=\'a "quoted" P\' src="x.png">-006 here.\n'],
    // GitHub: `See P-006 here.` (`data-alt` is another attribute). The head reads `See x-006 here.`
    [
      "after an attribute whose name ends in alt",
      'See <img data-alt="x" alt="P" src="x.png">-006 here.\n',
    ],
    // GitHub: `See P-006 here.` The head reads the `alt=1` inside the URL: `See 1-006 here.`
    [
      "after a URL that holds alt=",
      'See <img src="https://e.org/b.svg?alt=1" alt="P" width="20">-006 here.\n',
    ],
    [
      "holding an apostrophe in an HTML block",
      '<div>\n<img alt="it\'s P" src="x.png">-006\n</div>\n',
    ],
  ])("fails on the private id with an <img> alt %s", (_name, body) => failsClosed(body));
});

describe("S-045 strict 15, AC3: the <img> reading (passes at 6617e84)", () => {
  // HTML tag and attribute names are case-insensitive. GitHub: `See P-006 here.`
  it("fails on the private id in an upper-case <IMG ALT>", () =>
    failsClosed('See <IMG ALT="P" SRC="x.png">-006 here.\n'));

  // A browser takes the first `alt`; a later `alt=` inside a URL is not one. GitHub: `See P-006`.
  it("fails on the private id in the first alt of an <img> whose URL holds alt=", () =>
    failsClosed('See <img alt="P" src="https://e.org/badge.svg?alt=1">-006 here.\n'));

  // `@click` is no attribute name to CommonMark, so markdown-it reads the tag as text when it reads
  // the block again as Markdown; a browser reads it as a tag. GitHub: `P -006`, carriage returns
  // collapsed like other whitespace.
  it("fails on the private id split by &#13; runs around a tag in an HTML block", () =>
    failsClosed("<div>\nP&#13;&#13;<b @click=x>&#13;&#13;-006</b>\n</div>\n"));

  // A tag that never closes: the reading of its alt must stay linear.
  it("judges 1 MB of an <img alt= that never closes in under 10 s", () => {
    const room = MAX_BYTES - Buffer.byteLength(FRONT) - 64;
    const r = release(`See <img alt=${"x".repeat(room)}\n`, 40_000);
    expect(r.status, `${r.ms} ms ${r.signal ?? ""} ${r.all}`).toBe(0);
    expect(r.ms).toBeLessThan(10_000);
  }, 60_000);
});

describe("S-045 strict 15: ordinary <img> tags and badges still pass (control)", () => {
  it.each([
    [
      "a centred logo",
      '<p align="center"><img src="logo.png" alt="Project logo" width="120"></p>\n',
    ],
    [
      "a linked badge",
      '[<img alt="build: passing" src="https://e.org/b.svg">](https://e.org/ci)\n',
    ],
    ["an alt with an apostrophe", '<img src="x.png" alt="it\'s the page"> 6 tests ran.\n'],
    ["an alt P before a word", '<img alt="P" src="p.svg"> key, then 6.\n'],
    [
      "a linked badge before a number",
      '[<img alt="npm" src="https://e.org/npm.svg">](https://e.org/p) version 6\n',
    ],
  ])("passes %s", (_name, body) => {
    const r = release(body);
    expect(r.status, r.all).toBe(0);
  });
});
