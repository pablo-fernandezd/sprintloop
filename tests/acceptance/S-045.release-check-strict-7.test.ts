// Strict acceptance tests for S-045 (ADR 0008), round 7, written by the security reviewer of #156.
// They assert only what AC3 and AC4 already require, on inputs that kill mutants of the round 6
// fix (the key check before toJS, now that the yaml library's own duplicate-key check is off, and
// the keycap fold) that the locked and strict tests let through:
// - AC3: an open exploitable finding is private, so a report that also gives it a title and a
//   surface fails, even when a second `exploitable` or `status` key in the same mapping says
//   otherwise; a private finding's id after a keycap emoji (`1️⃣P-006`), or with a combining mark
//   on one of its digits (README: combining marks are dropped before matching), is a mention in
//   the body and fails;
// - AC4: an open critical finding fails, even when a second `severity` key in the same mapping
//   says low, in block or flow style, quoted or not (a mapping whose keys repeat is not valid YAML,
//   so the report is also unparsable); the same reports with each key once behave as the criteria
//   say.
// The last block (the reviewer's round 7 evidence, added to this file by the orchestrator) fails
// on ff052be by design, under ADR 0008 rule 5: a keycap on a digit inside a private id.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict7-")));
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

const STACK = /\n\s+at .+:\d+:\d+\)?\n/;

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
const SECTION = [
  "## P-001: A planted link redirects a write",
  "",
  "### Reproduction",
  "",
  "1. Steps.",
  "",
];

function report(finding: string[], body: string[] = []): string {
  const front = ["---", "version: 0.2.0", ...SIGN, "findings:", ...PUBLIC, ...finding, "---", ""];
  return [...front, ...SECTION, ...body].join("\n");
}

function fails(text: string): Run {
  const r = release(project(text));
  expect(r.status, r.all).toBe(1);
  expect(r.all).toMatch(/✗/);
  expect(r.all).not.toMatch(/no high or critical finding open/);
  expect(r.all).not.toMatch(STACK);
  return r;
}

describe("S-045 strict 7, AC4: an open critical finding fails, whatever a repeated key says", () => {
  const open = (severity: string[]) => [
    "  - id: P-006",
    "    title: Hook bypass through a crafted path",
    ...severity,
    "    status: open",
    "    exploitable: false",
    "    surface: hooks",
  ];

  it("passes the same finding, each key once, when it is low", () => {
    const r = release(project(report(open(["    severity: low"]))));
    expect(r.status, r.all).toBe(0);
  });

  const cases: Array<[string, string[]]> = [
    ["critical, then low", open(["    severity: critical", "    severity: low"])],
    ["high, then low", open(["    severity: high", "    severity: low"])],
    ["critical, then a quoted low", open(["    severity: critical", '    "severity": low'])],
    ["critical, then a single-quoted low", open(["    severity: critical", "    'severity': low"])],
    [
      "critical, then low, in a flow mapping",
      [
        "  - { id: P-006, title: Hook bypass, severity: critical, status: open, exploitable: false, surface: hooks, severity: low }",
      ],
    ],
  ];
  for (const [name, finding] of cases) {
    it(`fails when an open finding's severity is ${name}`, () => {
      fails(report(finding));
    });
  }
});

describe("S-045 strict 7, AC3: an open exploitable finding stays private", () => {
  const exploitable = (flags: string[]) => [
    "  - id: P-006",
    "    title: Hook bypass through a crafted path",
    "    severity: medium",
    "    status: open",
    ...flags,
    "    surface: hooks",
  ];

  it("passes the same finding, each key once, when it cannot be exploited", () => {
    const r = release(project(report(exploitable(["    exploitable: false"]))));
    expect(r.status, r.all).toBe(0);
  });

  it("fails when it has a title and a surface, and a second exploitable key says false", () => {
    fails(report(exploitable(["    exploitable: true", "    exploitable: false"])));
  });

  it("fails when the private finding's status is open, then fixed with a pull request", () => {
    const finding = [
      "  - id: P-006",
      "    title: Hook bypass through a crafted path",
      "    severity: medium",
      "    status: open",
      "    exploitable: true",
      "    status: fixed",
      "    surface: hooks",
      "    fixed_in: https://github.com/example/project/pull/202",
    ];
    fails(report(finding));
  });
});

describe("S-045 strict 7, AC3: a keycap before a private id does not hide it", () => {
  const PRIVATE = [
    "  - id: P-006",
    "    severity: medium",
    "    status: open",
    "    exploitable: true",
  ];
  const keycap = (sign: number) => u(sign, 0xfe0f, 0x20e3);

  it("passes keycap emoji in the text and a numbered list written with them", () => {
    const body = [`${keycap(0x31)} first step`, "", `${keycap(0x32)} second step`, ""];
    const r = release(project(report(PRIVATE, body)));
    expect(r.status, r.all).toBe(0);
  });

  for (const sign of [0x30, 0x31, 0x36, 0x39]) {
    it(`fails when the private id follows the keycap ${String.fromCodePoint(sign)}`, () => {
      const r = fails(report(PRIVATE, [`See ${keycap(sign)}P-006 here.`, ""]));
      expect(r.all).toMatch(/must stay private/);
    });
  }

  it("fails when the private id follows a keycap in a code span", () => {
    const r = fails(report(PRIVATE, [`Run \`${keycap(0x31)}P-006\` here.`, ""]));
    expect(r.all).toMatch(/must stay private/);
  });
});

describe("S-045 strict 7, AC3: a combining mark inside a private id does not hide it", () => {
  const PRIVATE = [
    "  - id: P-006",
    "    severity: medium",
    "    status: open",
    "    exploitable: true",
  ];
  const cases: Array<[string, string]> = [
    ["an acute accent on a digit", `See P-0${u(0x301)}06 here.`],
    ["a dot below the last digit but one", `See P-00${u(0x323)}6 here.`],
    ["a ring above after the hyphen", `See P-${u(0x30a)}006 here.`],
  ];
  for (const [name, line] of cases) {
    it(`fails with ${name}`, () => {
      const r = fails(report(PRIVATE, [line, ""]));
      expect(r.all).toMatch(/must stay private/);
    });
  }
});

describe("S-045 strict 7, AC3: a keycap inside a private id does not hide it (fails on ff052be)", () => {
  const PRIVATE = [
    "  - id: P-006",
    "    severity: medium",
    "    status: open",
    "    exploitable: true",
  ];
  const kc = (sign: number) => u(sign, 0xfe0f, 0x20e3);
  const cases: Array<[string, string]> = [
    ["P-0, keycap 0, 6", `See P-0${kc(0x30)}6 here.`],
    ["every digit a keycap", `See P-${kc(0x30)}${kc(0x30)}${kc(0x36)} here.`],
    ["a bare keycap mark on a digit", `See P-00${u(0x20e3)}6 here.`],
    ["a keycap in a code span", `Run \`P-0${kc(0x30)}6\` here.`],
  ];
  for (const [name, line] of cases) {
    it(`fails: ${name}`, () => {
      const r = fails(report(PRIVATE, [line, ""]));
      expect(r.all).toMatch(/must stay private/);
    });
  }
});
