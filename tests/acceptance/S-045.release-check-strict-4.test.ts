// Strict acceptance tests for S-045 (ADR 0008), round 4, written by the security reviewer of #156.
// They assert only what AC3 and AC4 already require, on the round 3 bypasses (which now fail) and
// on inputs that kill mutants of the round 3 rewrite (the CommonMark readings) that the locked and
// strict tests let through:
// - AC3: a private finding's id may not be mentioned in the body in a way a reader reads as that
//   id (in code split over lines, in inline code, in an image's text, in an HTML block's text with
//   a comment, a tag or a reference inside it, behind a bidi override);
// - AC3: a reproduction heading outside a public finding's section fails wherever CommonMark reads
//   a heading (after a fence opened on a list item, in containers, through tags in the word);
// - AC3/AC4: a report that keeps the rules still passes, and a large one is judged in time.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict4-")));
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

describe("S-045 strict 4, AC3/AC4 control: a report that keeps the rules passes", () => {
  const cases: Array<[string, string]> = [
    ["with a byte order mark at the start", `${u(0xfeff)}${report()}`],
    ["with CRLF line ends", report().replace(/\n/g, "\r\n")],
    [
      "with emoji sequences in the text",
      report({
        body: [
          ...SECTION,
          `Careful ${u(0x26a0, 0xfe0f)}: the team ${u(0x1f469, 0x200d, 0x1f4bb)} checked it.`,
          "",
        ],
      }),
    ],
    [
      "with references that are not entities in code",
      report({ body: [...SECTION, "```sh", 'set -- "&args;"', "cd x&&make;", "```", ""] }),
    ],
    [
      "with a fence opened on a list item that holds a shell comment",
      report({
        body: [...SECTION, "2. Plant it:", "   ```sh", "   # reproduce: ln -s a b", "   ```", ""],
      }),
    ],
    [
      "with an HTML comment and a less-than sign in the text",
      report({ body: [...SECTION, "<!-- reviewed -->", "", "It holds when a < b.", ""] }),
    ],
    [
      "with a heading about reprogramming",
      report({ body: [...SECTION, "## Notes", "", "### How to reprogram the hook", ""] }),
    ],
  ];
  for (const [what, text] of cases) {
    it(`passes ${what}`, () => passed(release(project(text))));
  }
});

describe("S-045 strict 4, AC3: a reproduction heading outside a public section fails", () => {
  const notes = (...lines: string[]) => [...SECTION, "## Notes", "", ...lines, ""];
  const cases: Array<[string, string[]]> = [
    [
      "after a fence opened on a list item line",
      [
        ...SECTION,
        "1. ```sh",
        "   x",
        "   ```",
        "",
        "## Notes",
        "",
        "### Reproduction of the verdict forgery",
      ],
    ],
    ["after a fence left open in a quote", notes("> ```", "> x", "", "### Reproduction")],
    ["after a fence left open in a list item", notes("- ```", "  x", "", "### Reproduction")],
    [
      "after a line with an info string inside a fence",
      notes("```text", "x", "```bash", "y", "```", "", "### Reproduction"),
    ],
    ["after a one-line code span of backticks", notes("```ls -la```", "", "### Reproduction")],
    ["as a Setext heading in a list item", notes("- Reproduction", "  ---")],
    ["on a list item's continuation line", notes("10. Step", "    ### Reproduction")],
    ["in a quote inside a list item", notes("- > ### Reproduction")],
    ["with an empty tag inside the word", notes("### Rep<b></b>roduction")],
    ["with a comment inside the word", notes("### Rep<!-- -->roduction")],
    ["as Repros", notes("### Repros")],
    ["as ReproSteps", notes("### ReproSteps")],
    ["as repro_steps", notes("### repro_steps")],
  ];
  for (const [what, body] of cases) {
    it(`fails ${what}`, () => failedClosed(release(project(report({ body })))));
  }
});

describe("S-045 strict 4, AC3: the body never mentions a private finding", () => {
  const spellings: Array<[string, string]> = [
    ["across a comment that holds a >", "see P-<!-- > -->006"],
    ["across a comment split over two lines", "see P-<!--\n-->006"],
    ["across a tag split over two lines", 'see P-<span\nclass="x">006</span>'],
    ["in an HTML block with a long numeric reference", "<div>P&#00000045;006</div>"],
    ["in an HTML block with a legacy reference", "<div>P-0&shy06</div>"],
    ["with a decoded right-to-left override", "see P-&#x202E;600"],
    ["with a combining accent on the P", `see P${u(0x301)}-006`],
    ["after an underscore", "see advisory_P-006"],
    ["in a code block split over two lines", "```\nP-\n006\n```"],
    ["in an HTML block, around a comment that holds a >", "<div>P-<!-- > -->006</div>"],
    ["in an HTML block, with a reference and a tag", "<div>P&#45;<b></b>006</div>"],
    ["partly in inline code", "see P-<b></b>`006`"],
    ["in an image's text over two lines", "![P-\n006](shot.png)"],
    ["reversed behind a percent-encoded override", "<https://example.org/%E2%80%AE600-P>"],
  ];
  for (const [what, text] of spellings) {
    it(`fails when the id is written ${what}`, () =>
      failedClosed(release(project(report({ body: [...SECTION, text, ""] })))));
  }
  it("fails on a line separator escaped in the sign-off", () => {
    const sign = ["sign_off:", '  by: "Maintainer\\LOne"', ...SIGN.slice(2)];
    failedClosed(release(project(report({ sign }))));
  });
  it("fails on the id reversed behind an escaped override in a public title", () => {
    const pub = PUBLIC.map((l) =>
      l.startsWith("    title:") ? '    title: "Forgery \\u202E600-P"' : l,
    );
    failedClosed(release(project(report({ pub }))));
  });
});

describe("S-045 strict 4, AC4: a large report is judged in time", () => {
  it("judges 1,000 private findings and a body up to 1 MiB in under 10 s", () => {
    const priv = Array.from({ length: 999 }, (_, i) => [
      `  - id: P-${String(i + 6).padStart(4, "0")}`,
      "    severity: medium",
      "    status: open",
      "    exploitable: true",
    ]).flat();
    const head = report({ priv, body: SECTION });
    const line = "Plain words about the command line and its gates.\n";
    const text = head + line.repeat(Math.floor((1024 * 1024 - head.length) / line.length));
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1024 * 1024);
    const started = Date.now();
    passed(release(project(text)));
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
