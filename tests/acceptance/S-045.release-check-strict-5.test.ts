// Strict acceptance tests for S-045 (ADR 0008), round 5, written by the security reviewer of #156.
// They assert only what AC3 and AC4 already require, on inputs that kill mutants of the round 4
// fix (the HTML reading of each block and paragraph, and the keycap allowance) that the locked and
// strict tests let through:
// - AC3: a private finding's id may not be mentioned in the body in a way a reader reads as that id:
//   in an HTML block whose comments end with `--!>`, `<!-->` or `<!--->`, after a stray `<`, behind
//   a `<!--` in an attribute value, split by an upper-case tag, a declaration or a processing
//   instruction, and in a paragraph's inline HTML or link title;
// - AC4: a report that keeps the rules passes, keycap emoji included.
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(report: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict5-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "0.2.0.md"), report);
  return root;
}

type Run = { status: number | null; all: string };

function release(dir: string): Run {
  const r = spawnSync(process.execPath, [CLI, "check", "release", "0.2.0", "--dir", dir], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30_000,
  });
  return { status: r.status, all: `${r.stdout}\n${r.stderr}` };
}

const SIGN = [
  "sign_off:",
  "  by: Maintainer One",
  "  on: 2027-01-20",
  "  in: https://example.org/thread/msg-4711",
];
const PUBLIC = [
  "  - id: P-001",
  "    title: A planted link redirects a write",
  "    severity: critical",
  "    status: fixed",
  "    surface: cli",
  "    fixed_in: https://github.com/example/project/pull/201",
];
const PRIVATE = [
  "  - id: P-006",
  "    severity: medium",
  "    status: open",
  "    exploitable: true",
];
const SECTION = [
  "## P-001: A planted link redirects a write",
  "",
  "### Reproduction",
  "",
  "1. Steps.",
  "",
];

function report(body: string[]): string {
  const front = ["---", "version: 0.2.0", ...SIGN, "findings:", ...PUBLIC, ...PRIVATE, "---", ""];
  return [...front, ...SECTION, ...body].join("\n");
}

describe("S-045 strict 5, AC3: the HTML reading keeps what a browser shows", () => {
  const cases: Array<[string, string[]]> = [
    ["after a comment closed by --!>", ["<div><!-- x --!>P-<!-- > -->006</div>", ""]],
    ["after an empty comment <!-->", ["<div><!-->P-<!-- > -->006</div>", ""]],
    ["after an empty comment <!--->", ["<div><!--->P-<!-- > -->006</div>", ""]],
    ["after a stray less-than sign", ["<div>", "I <3 P-", "006 > x", "</div>", ""]],
    [
      "behind a comment opener inside an attribute value",
      ['<div><span title="<!--">P-<b></b>006</span><span title="-->"></span></div>', ""],
    ],
    ["split by an upper-case tag", ["<div>P-<B></B>006</div>", ""]],
    ["split by a declaration", ["<div>P-<!X>006</div>", ""]],
    ["split by a processing instruction", ["<div>P-<?x>006</div>", ""]],
    ["in a paragraph, after a comment closed by --!>", ["Text <!-- x --!>P-<!-- -->006 end.", ""]],
    ["in a link title split over lines", ['See [a](https://example.org/ "P-', '006") here.', ""]],
  ];
  for (const [name, body] of cases) {
    it(`fails when the private id is ${name}`, () => {
      const r = release(project(report(body)));
      expect(r.status, r.all).toBe(1);
      expect(r.all).toMatch(/must stay private/);
      expect(r.all).not.toMatch(/\n\s+at .+:\d+:\d+\)?\n/);
    });
  }
});

describe("S-045 strict 5, AC4: a report that keeps the rules passes", () => {
  it("passes with keycap emoji in the text", () => {
    const keycaps = `Step 1${u(0xfe0f, 0x20e3)} done, #${u(0xfe0f, 0x20e3)} and *${u(0xfe0f, 0x20e3)} too.`;
    const r = release(project(report([keycaps, ""])));
    expect(r.status, r.all).toBe(0);
  });

  it("still refuses U+FE0F hidden between the digits of an id", () => {
    const r = release(project(report([`See P-0${u(0xfe0f)}06 here.`, ""])));
    expect(r.status, r.all).toBe(1);
    expect(r.all).not.toContain(u(0xfe0f));
  });
});
