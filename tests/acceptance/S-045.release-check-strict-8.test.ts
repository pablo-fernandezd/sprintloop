// Strict acceptance tests for S-045 (ADR 0008), round 8, written by the security reviewer of #156.
// They assert only what AC3 already requires (and the README states): a private finding's id is
// read after Cyrillic and Greek look-alikes of P become P, `*`, `~` and `` ` `` are removed,
// combining marks are dropped, and a keycap mark (U+20E3) before a letter reads as a space. So a
// private id right after a keycap emoji is a mention, whichever of these stands between them, in
// the body or in a public finding's title. They kill mutants of the round 7 fix (the keycap
// lookahead in `fold`) that the locked and strict tests let through: the lookahead narrowed to
// ASCII letters, `*~` + "`" or the marks dropped from it, at most one character allowed in it, and
// the replacement made non-global. The control checks that keycap text still passes.
// The last block (the reviewer's timing candidate, added to this file by the orchestrator) fails
// on e3ab882 by design, under ADR 0008 rule 5: the round 7 lookahead rescans a run of marks at
// every keycap mark.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict8-")));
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
const PRIVATE = [
  "  - id: P-006",
  "    severity: medium",
  "    status: open",
  "    exploitable: true",
];

/** A keycap emoji: the sign, U+FE0F, U+20E3. */
const kc = (sign: string) => `${sign}${u(0xfe0f, 0x20e3)}`;

function report(title: string, body: string[]): string {
  const front = [
    "---",
    "version: 0.2.0",
    ...SIGN,
    "findings:",
    "  - id: P-001",
    `    title: ${JSON.stringify(title)}`,
    "    severity: low",
    "    status: fixed",
    "    surface: cli",
    "    fixed_in: https://github.com/example/project/pull/201",
    ...PRIVATE,
    "---",
    "",
  ];
  const section = ["## P-001: A planted link", "", "Text.", ""];
  return [...front, ...section, ...body].join("\n");
}

function fails(text: string): Run {
  const r = release(project(text));
  expect(r.status, r.all).toBe(1);
  expect(r.all).toMatch(/✗/);
  expect(r.all).toMatch(/must stay private/);
  expect(r.all).not.toMatch(STACK);
  return r;
}

describe("S-045 strict 8, AC3: a private id after a keycap is read whatever stands between them", () => {
  it("passes keycap emoji before words, alone and in a number (control)", () => {
    const body = [`${kc("1")}Install, ${kc("2")}Run, then ${kc("#")} and 10${kc("0")} times.`, ""];
    const r = release(project(report(`Fix ${kc("1")}Install`, body)));
    expect(r.status, r.all).toBe(0);
  });

  const body: Array<[string, string]> = [
    ["a Cyrillic er for P", `See ${kc("1")}${u(0x440)}-006 here.`],
    ["a Greek capital rho for P", `See ${kc("1")}${u(0x3a1)}-006 here.`],
    ["an asterisk between them", `See ${kc("1")}*P-006 here.`],
    ["two asterisks between them", `See ${kc("1")}**P-006 here.`],
    ["a tilde between them", `See ${kc("1")}~P-006 here.`],
    ["a backtick between them", `See ${kc("1")}\`P-006 here.`],
    ["a combining acute between them", `See ${kc("1")}${u(0x301)}P-006 here.`],
    ["a keycap before a word earlier on the line", `${kc("1")}Install, ${kc("2")}P-006 here.`],
  ];
  for (const [name, line] of body) {
    it(`fails in the body with ${name}`, () => {
      fails(report("A planted link", [line, ""]));
    });
  }

  const titles: Array<[string, string]> = [
    ["bold", `Fix ${kc("1")}**P-006**`],
    ["code", `Fix ${kc("1")}\`P-006\``],
    ["strikethrough", `Fix ${kc("1")}~~P-006~~`],
  ];
  for (const [name, title] of titles) {
    it(`fails in a public finding's title with the id in ${name} markup after a keycap`, () => {
      fails(report(title, []));
    });
  }
});

function timedRun(body: string): { status: number | null; ms: number } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-keycap-time-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(join(ROOT, ".sprint", "workflow.yaml"), join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  const front = [
    "---",
    "version: 0.2.0",
    "sign_off: { by: Maintainer One, on: 2027-01-20, in: https://example.org/thread/msg-4711 }",
    "findings:",
    "  - { id: P-001, title: T, severity: low, status: fixed, surface: cli, fixed_in: https://github.com/o/r/pull/3 }",
    "---",
    "",
  ].join("\n");
  writeFileSync(join(folder, "0.2.0.md"), `${front}${body}\n`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CLI, "check", "release", "0.2.0", "--dir", root], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 10_000,
  });
  return { status: r.status, ms: Date.now() - t0 };
}

describe("S-045 strict 8, AC3: a long run of keycap marks is judged quickly (fails on e3ab882)", () => {
  for (const [name, unit] of [
    ["keycap marks", "⃣"],
    ["keycap marks and asterisks", "⃣*"],
  ] as const) {
    it(`exits 0 within 10 s on one line of 40,000 ${name}`, () => {
      const r = timedRun(`Text ${unit.repeat(40_000)} end.`);
      expect(r.status, `${r.ms} ms`).toBe(0);
    }, 30_000);
  }
});
