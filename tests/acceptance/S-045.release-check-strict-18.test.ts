// Strict acceptance tests for S-045 (ADR 0008), round 18, written by the security reviewer of #156.
// They assert only what AC3 and the README ("What the check guards against") already require: a
// private finding's id that GitHub shows fails the check. GitHub is cmark-gfm 0.29.0.gfm.13 and a
// browser (Chromium agrees on every body below); markdown-it 15 and cmark-gfm build the same HTML
// for each of them. GitHub shows an image's alt text when the image does not load, and nothing for
// a loaded 1-pixel image, whether the image is an `<img>` tag or Markdown image syntax.
// - A processing instruction (`<?x>…?>`) is one inline HTML token to both parsers. A browser ends
//   it at its first `>` and reads what follows as HTML: tags, comments and further processing
//   instructions show nothing, an `<img>` shows its alt. The check keeps that rest as plain text,
//   so a tag inside it splits the id. Older builds dropped the token whole and so refused the first
//   two bodies of the first block; the head passes them. No Limits sentence admits any of these.
// Every block marked "fails at 36287b4" fails at the head by design (ADR 0008 rule 5). The block
// marked "passes at 36287b4" kills mutants of the head's new code that every earlier file lets
// through (no reading with every image as nothing and every `<img>` as its alt; no reading with
// both as nothing, or one that reads `<img>` alts in it; a processing instruction's rest not
// decoded). The control block passes at the head and must keep passing.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict18-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), `${FRONT}${body}`);
  const args = ["--max-old-space-size=1024", CLI, "check", "release", "0.2.0", "--dir", root];
  const r = spawnSync(process.execPath, args, {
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
  expect(r.all).toMatch(/must stay private/);
  expect(r.all).not.toMatch(/P-006: medium, open/);
}

const LINK = "https://example.org/u";
const IMG = "https://example.org/a.png";
const PIXEL = "https://example.org/pixel.png";

describe("S-045 strict 18, AC3: HTML after a processing instruction's first > (fails at 36287b4)", () => {
  it.each([
    // Every build before the head refuses it. GitHub: `See P-?>006 here.` The check: `P-<b>?>006`.
    ["a tag, before the number", `See [P-](${LINK})<?x><b>?>006 here.\n`],
    // Every build before the head refuses it. GitHub: `P-[06?>`. The check: `P-[<?x?>06?>`.
    ["a second processing instruction, in a heading", `### P-[![](${PIXEL})<?x<b><?x?>06?>\n`],
    // GitHub: `See P-006?> here.` The check: `See P<b>-006?> here.`
    ["a tag", `See [P](${LINK})<?x><b>-006?> here.\n`],
    ["a comment", `See [P](${LINK})<?x><!-- c -->-006?> here.\n`],
    // GitHub, the image not loaded: `See P-006?> here.`
    ["an <img> alt", `See [P](${LINK})<?x><img alt="-006" src="${IMG}">?> here.\n`],
    // GitHub, the image loaded: `See P-006?> here.`
    [
      "a loaded 1-pixel <img>",
      `See [P](${LINK})<?x><img alt="" src="${PIXEL}" width="1">-006?> here.\n`,
    ],
  ])("fails on the private id split by %s inside it", (_name, body) => failsClosed(body));
});

describe("S-045 strict 18, AC3: the four rendered readings, each needed (passes at 36287b4)", () => {
  it.each([
    // README: only an id split between images of the same kind, some loaded, is admitted. GitHub,
    // the `<img>` not loaded and the 1-pixel Markdown image loaded: `See P-006 here.`
    [
      "an <img> alt and a loaded Markdown image",
      `See <img alt="P" src="${IMG}">![x](${PIXEL})-006 here.\n`,
    ],
    // GitHub, every image loaded: `See P-006 here.`
    [
      "a loaded <img> and a loaded Markdown image",
      `See P<img alt="x" src="${PIXEL}" width="1">![y](${PIXEL})-006 here.\n`,
    ],
  ])("fails on the private id split by %s", (_name, body) => failsClosed(body));

  it("fails on the private id whose dash is a character reference after a processing instruction", () => {
    // GitHub: `See P-006?> here.` Kills keeping the rest of the instruction undecoded.
    failsClosed(`See [P](${LINK})<?x>&#45;006?> here.\n`);
  });
});

describe("S-045 strict 18: ordinary processing instructions and images still pass (control)", () => {
  it.each([
    ["a PHP tag in a code span, then a count", "Run `<?php echo 1; ?>` once; 6 runs passed.\n"],
    ["an XML declaration, then a count", 'See <?xml version="1.0"?> and 6 rows.\n'],
    [
      "linked badges of both kinds, then a count",
      `[![build](${IMG})](${LINK}) [<img alt="coverage" src="${IMG}">](${LINK})\n\n6 tests ran.\n`,
    ],
  ])("passes %s", (_name, body) => {
    const r = release(body);
    expect(r.status, r.all).toBe(0);
  });
});
