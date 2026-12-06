// Strict acceptance tests for S-045 (ADR 0008), round 14, written by the security reviewer of #156.
// They assert only what AC3, the README ("What the check guards against": "an image read as its
// label's rendered text") and the story's fail-closed rule already require: a private finding's id
// that GitHub shows fails the check, and so does a reproduction heading outside a public section.
// GitHub (cmark-gfm 0.29.0.gfm.13) and markdown-it 15 build the same tree for every body below;
// only the check's reading of alt text differs from what both of them render:
// - inline HTML in a label is alt text on GitHub (and in markdown-it's own renderer), escaped and
//   shown: `![<!--P-` and `006-->](u)` on two lines shows `<!--P- 006-->`. The head drops it;
//   c3910b8, 003fbaa and 6166cae read the raw label and fail these bodies, so they are a
//   regression of round 13;
// - in an image inside an image, markdown-it leaves character references and escapes as
//   `text_special` tokens (its `text_join` joins one level only), and the head reads `text` only:
//   `![![&#80;-[](u)006](u)](u)` shows `P-006` on GitHub and reads `-006`. Older heads miss it too;
// - an HTML `<img>` tag's alt text is shown by a browser where the image does not load, and every
//   reading drops the tag: `See <img alt="P" src="x.png">-006` shows `See P-006`. Older heads miss
//   it too.
// Every block marked "fails at bbbe5e9" fails at the head by design (ADR 0008 rule 5). The block
// marked "passes at bbbe5e9" kills a mutant that every earlier file lets through (an image's label
// read with its line breaks dropped). The control block passes at the head and must keep passing.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict14-")));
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

function failsClosed(body: string, message: RegExp) {
  const r = release(body);
  expect(r.status, r.all).toBe(1);
  expect(r.all).not.toMatch(STACK);
  expect(r.all).toMatch(message);
  expect(r.all).not.toMatch(/P-006: medium, open/);
}

const PRIVATE = /must stay private/;

describe("S-045 strict 14, AC3: inline HTML in an image's label is alt text on GitHub (fails at bbbe5e9)", () => {
  it.each([
    // GitHub: alt text `<!--P- 006-->`.
    ["a comment", "See ![<!--P-\n006-->](u) here.\n"],
    // GitHub: alt text `<a title="P- 006">`.
    ["a tag's attribute", 'See ![<a title="P-\n006">](u) here.\n'],
    // GitHub: alt text `<?P- 006?>`.
    ["a processing instruction", "See ![<?P-\n006?>](u) here.\n"],
    // GitHub: alt text `<!X P- 006>` (an upper-case declaration is HTML in both parsers).
    ["a declaration", "See ![<!X P-\n006>](u) here.\n"],
  ])("fails on the private id in %s inside an image's label", (_name, body) =>
    failsClosed(body, PRIVATE),
  );
});

describe("S-045 strict 14, AC3: references in an image inside an image (fails at bbbe5e9)", () => {
  it.each([
    // GitHub: alt text `P-006`; the head reads `-006`.
    ["the P", "See ![![&#80;-[](u)006](u)](u) here.\n"],
    // GitHub: alt text `P-006`; the head reads `P-00`.
    ["a digit", "See ![![P-[](u)00&#54;](u)](u) here.\n"],
  ])("fails on the private id with %s written as a reference", (_name, body) =>
    failsClosed(body, PRIVATE),
  );

  it("fails on a reproduction heading outside a public section that GitHub reads through an image", () => {
    // GitHub: `### <img alt="Repro">duction`; the head reads `Rero` + `duction`.
    failsClosed(
      "## Summary\n\n### ![![Re&#112;ro](u)](u)duction\n\n1. Run it.\n",
      /reproduction outside the section of a public finding/,
    );
  });
});

describe("S-045 strict 14, AC3: an HTML image's alt text shows on GitHub (fails at bbbe5e9)", () => {
  it.each([
    // GitHub keeps `<img alt>`; a browser shows `P` where the image does not load: `See P-006 here.`
    ["before the rest of the id", 'See <img alt="P" src="x.png">-006 here.\n'],
    // `P-` then `006` on the next line.
    ["over two lines", 'See <img alt="P-">\n006 here.\n'],
    ["in an HTML block", '<div>\n<img alt="P-">\n006\n</div>\n'],
  ])("fails on the private id with an image's alt text %s", (_name, body) =>
    failsClosed(body, PRIVATE),
  );
});

describe("S-045 strict 14, AC3: an image's label over lines keeps its line breaks (passes at bbbe5e9)", () => {
  // GitHub: alt text `<a 6 P- 006>` (`<a 6` is not a tag). Joining the label's lines reads
  // `6P-006`, where no id starts after a digit; the head reads each line break as a space.
  it("fails on the private id on the lines of an image's label", () =>
    failsClosed("See ![<a 6\nP-\n006>](u) here.\n", PRIVATE));

  it("passes a table whose image label runs over two lines (README, Tables)", () => {
    const r = release("| a |\n| - |\n| ![A two-line\nlabel](u.png) |\n\nAfter it.\n");
    expect(r.status, r.all).toBe(0);
  });
});

describe("S-045 strict 14: ordinary images and badges still pass (control)", () => {
  it.each([
    ["an image with markup in its label", "![A **bold** `code` screenshot](https://e.org/s.png)\n"],
    ["an image with HTML in its label", "![A <b>bold</b> screenshot](https://e.org/s.png)\n"],
    ["a badge", "[![CI](https://e.org/badge.svg)](https://e.org/ci)\n"],
    ["references in labels", "![Login &amp; logout](a.png) and ![![A&#39;s view](b.png)](c.png)\n"],
    ["two images in a link", "[![a](u.png)![b](v.png)](w)\n"],
    ["a figure caption", "![Step 6 of the flow](u.png)\n\nFigure 6.\n"],
  ])("passes %s", (_name, body) => {
    const r = release(body);
    expect(r.status, r.all).toBe(0);
  });
});
