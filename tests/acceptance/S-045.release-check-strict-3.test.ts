// Strict acceptance tests for S-045 (ADR 0008), round 3, written by the security reviewer of #156.
// They assert only what AC3 and AC4 already require, on the round 2 bypasses (which now fail) and
// on inputs that kill mutants of the round 2 fixes that the locked and strict tests let through:
// - AC3: a private finding's id may not be mentioned in the report in a spelling a reader reads as
//   that id (full-width, a look-alike P, split by markup, an entity or a reference to an invisible
//   character), nor in an anchor or a decoded string of the front matter;
// - AC3: a reproduction heading outside a public finding's section fails (U+2028, nested lists and
//   quotes, emphasis inside the word, a Setext heading over several lines);
// - AC3/AC4: a report that keeps the rules still passes (fenced shell comments, a ZWNJ in a name).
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict3-")));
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

function failedClosed(r: Run) {
  expect(r.status, r.all).toBe(1);
  expect(r.all.trim()).not.toBe("");
  expect(r.all).not.toMatch(/\n\s+at .+:\d+:\d+\)?\n/);
}

function passed(r: Run) {
  expect(r.status, r.all).toBe(0);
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

function report(
  opts: { sign?: string[]; pub?: string[]; priv?: string[]; body?: string[] } = {},
): string {
  const front = [
    "---",
    "version: 0.2.0",
    ...(opts.sign ?? SIGN),
    "findings:",
    ...(opts.pub ?? PUBLIC),
    ...(opts.priv ?? PRIVATE),
    "---",
    "",
  ];
  return [...front, ...(opts.body ?? SECTION)].join("\n");
}

describe("S-045 strict 3, AC3/AC4 control: a report that keeps the rules passes", () => {
  const cases: Array<[string, string]> = [
    [
      "a shell comment that says reproduce in a public finding's fenced code",
      report({
        body: [...SECTION, "```sh", "# reproduce: plant the link", "ln -s a b", "```", ""],
      }),
    ],
    [
      "a fenced `# setup` before a reproduction in the same public section",
      report({
        body: [
          "## P-001: A planted link redirects a write",
          "",
          "```sh",
          "# setup",
          "mkdir x",
          "```",
          "",
          "### Reproduction on macOS",
          "",
          "1. Steps.",
        ],
      }),
    ],
    [
      "a ~~~ fence with a shell comment, after a public section",
      report({ body: [...SECTION, "~~~", "# reproduce", "~~~", ""] }),
    ],
    [
      "a heading about reprogramming outside a public section",
      report({ body: [...SECTION, "## Appendix", "", "### How to reprogram the hook", ""] }),
    ],
    [
      "a Persian name with a ZWNJ inside a word in by",
      report({
        sign: [
          ...SIGN.slice(0, 1),
          `  by: ${u(0x639)}${u(0x644)}${u(0x6cc)}${u(0x200c)}${u(0x631)}${u(0x636)}${u(0x627)}`,
          ...SIGN.slice(2),
        ],
      }),
    ],
  ];
  for (const [what, text] of cases) {
    it(`passes ${what}`, () => passed(release(project(text))));
  }
});

describe("S-045 strict 3, AC3: the body never mentions a private finding, in any spelling", () => {
  const spellings: Array<[string, string]> = [
    ["with a non-breaking hyphen", `see P${u(0x2011)}006`],
    ["with a minus sign", `see P${u(0x2212)}006`],
    ["in full-width letters", `see ${u(0xff30)}${u(0xff0d)}${u(0xff10)}${u(0xff10)}${u(0xff16)}`],
    ["with full-width digits", `see P-${u(0xff10)}${u(0xff10)}${u(0xff16)}`],
    ["with a Cyrillic Er", `see ${u(0x420)}-006`],
    ["with a Greek rho", `see ${u(0x3c1)}-006`],
    ["split by an empty tag", "see P-<span></span>006"],
    ["split by an HTML comment", "see P-<!-- -->006"],
    ["with emphasis on each part", "see **P**-**006**"],
    ["as P, a spaced dash, and the digits", "see P - 006"],
    ["with a non-breaking space entity", "see P&nbsp;006"],
    ["split by a reference to a zero-width space", "see P-0&#x200B;06"],
    ["split by a reference to a soft hyphen", "see P-0&#173;06"],
    ["with a named dash entity", "see P&hyphen;006"],
    ["split by a named zero-width entity", "see P-0&ZeroWidthSpace;06"],
    ["split by a raw combining grapheme joiner", `see P-0${u(0x34f)}06`],
    ["split by a raw variation selector", `see P-0${u(0xfe0f)}06`],
  ];
  for (const [what, line] of spellings) {
    it(`fails when the id is written ${what}`, () =>
      failedClosed(release(project(report({ body: [...SECTION, line, ""] })))));
  }
});

describe("S-045 strict 3, AC3: the front matter gives a private finding no details", () => {
  it("fails on an anchor that holds text on the private entry", () => {
    const priv = [
      "  - id: P-006",
      "    severity: &hooks_symlinked_git_hooks_bypass_repro_ln_-s medium",
      "    status: open",
      "    exploitable: true",
    ];
    failedClosed(release(project(report({ priv }))));
  });
  it("fails on an anchor above the private entry's id", () => {
    const priv = [
      "  - &symlink.git/hooks:bypass;ln-s:x:y",
      "    id: P-006",
      "    severity: medium",
      "    status: open",
      "    exploitable: true",
    ];
    failedClosed(release(project(report({ priv }))));
  });
  it("fails when the id is escaped in the front matter and written plain in the body", () => {
    const priv = [
      '  - id: "P-\\x30\\x306"',
      "    severity: medium",
      "    status: open",
      "    exploitable: true",
    ];
    const body = [...SECTION, "- id: P-006", "  - The verdict can be forged.", ""];
    failedClosed(release(project(report({ priv, body }))));
  });
  it("fails on the id escaped in a double-quoted sign-off", () => {
    const sign = [
      "sign_off:",
      '  by: "Maintainer One, P\\x2D006 is a verdict forgery"',
      ...SIGN.slice(2),
    ];
    failedClosed(release(project(report({ sign }))));
  });
  it("fails on the id escaped in a public finding's title", () => {
    const pub = PUBLIC.map((l) =>
      l.startsWith("    title:") ? '    title: "P\\x2D006 forgery"' : l,
    );
    failedClosed(release(project(report({ pub }))));
  });
});

describe("S-045 strict 3, AC3: a reproduction heading outside a public section fails", () => {
  const appendix = (...lines: string[]) => [...SECTION, "## Appendix", "", ...lines, ""];
  const cases: Array<[string, string[]]> = [
    ["ending in U+2028", appendix(`### Reproduction${u(0x2028)}`)],
    [
      "after a section heading ending in U+2028",
      [...SECTION, `## Appendix${u(0x2028)}`, "### Reproduction"],
    ],
    ["with emphasis inside the word", appendix("### Re**pro**duction")],
    ["with a ZWJ inside the word", appendix(`### Re${u(0x200d)}production`)],
    ["in a list nested on one line", appendix("- - ### Reproduction")],
    ["in a quote nested on one line", appendix("> > ### Reproduction")],
    [
      "as a Setext heading over two lines",
      appendix("Reproduction steps", "for the hooks bypass", "---"),
    ],
  ];
  for (const [what, body] of cases) {
    it(`fails ${what}`, () => failedClosed(release(project(report({ body })))));
  }
  it("fails fast on a 1 MB reproduction heading line with a line separator", () => {
    const line = `#${" ".repeat(1_000_000)}Reproduction${u(0x2028)}steps`;
    const started = Date.now();
    failedClosed(release(project(report({ body: [...SECTION, line, ""] }))));
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
