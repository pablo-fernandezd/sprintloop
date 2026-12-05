// Strict acceptance tests for S-045 (ADR 0008), round 2, written by the security reviewer of #156.
// They assert only what AC3 and AC4 already require, on inputs the locked and strict tests do not
// try. Each block names the mutants of src/gates/release/pentest.ts that it kills.
// - AC3: a private finding's id may not be mentioned in the report in any spelling a reader reads
//   as that id (another case, `_` or a letter after it, a backslash escape, a character reference,
//   a zero-width character, leading zeros), nor in a YAML comment, the sign-off or another title;
// - AC3: a reproduction heading outside a public finding's section fails with any line end, inside
//   a block quote or a list item, as a Setext heading, and after the same decoding;
// - AC4: a sign-off's `in` is an `https://` link; a linked report (a hard link) fails;
// - AC3/AC4: a report that keeps the rules still passes (CRLF, a public finding naming another,
//   non-ASCII letters in `by`, ordinary block quotes and lists).
// Everything is offline: no network, no git, no GitHub API, no model call.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

function project(report: string | null): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict2-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  if (report !== null) writeFileSync(join(folder, "0.2.0.md"), report);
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
  opts: { sign?: string[]; pub?: string[]; priv?: string[]; body?: string[]; eol?: string } = {},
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
  return [...front, ...(opts.body ?? SECTION)].join(opts.eol ?? "\n");
}

describe("S-045 strict 2, AC3/AC4 control: a report that keeps the rules passes", () => {
  const cases: Array<[string, string]> = [
    ["the base report", report()],
    ["CRLF line ends", report({ eol: "\r\n" })],
    [
      "a public finding that names another public one",
      report({
        pub: [
          ...PUBLIC,
          "  - id: P-002",
          "    title: Same root as P-001",
          "    severity: low",
          "    status: open",
          "    exploitable: false",
          "    surface: action",
        ],
        body: [
          ...SECTION,
          "## P-002: Same root as P-001",
          "",
          "See p-001.",
          "",
          "### Reproduction",
          "",
          "1. x.",
          "",
        ],
      }),
    ],
    [
      "non-ASCII letters in by",
      report({ sign: SIGN.map((l) => l.replace("Maintainer One", "José Ñúñez 王")) }),
    ],
    [
      "ordinary block quotes and lists",
      report({
        body: [
          ...SECTION,
          "> A quoted note.",
          "> - a quoted item",
          "",
          "- an item",
          "  1. a sub-item",
          "* another",
          "",
        ],
      }),
    ],
  ];
  for (const [what, text] of cases) {
    it(`passes ${what}`, () => passed(release(project(text))));
  }
});

// Mutants: the id matched case-sensitively; `\b` instead of the letter-and-digit lookarounds;
// no backslash removal; no character-reference decoding; no \p{Cf} removal; a fixed number of
// leading zeros; mentions after the first one allowed.
describe("S-045 strict 2, AC3: the body never mentions a private finding, in any spelling", () => {
  const mentions: Array<[string, string[]]> = [
    ["in lower case", [...SECTION, "## Summary", "", "See p-006 for the slow input."]],
    [
      "as a lower-case section with its reproduction",
      [...SECTION, "## p-006: A slow input", "", "### Reproduction", "", "1. Do this."],
    ],
    ["between underscores", [...SECTION, "_P-006_: a slow input."]],
    ["followed by an underscore", [...SECTION, "P-006_slow is the input."]],
    ["with a backslash escape", [...SECTION, "See P\\-006."]],
    ["with a character reference", [...SECTION, "See P&#45;006."]],
    ["with a hexadecimal character reference", [...SECTION, "See P&#x2d;006."]],
    ["split by a zero-width space", [...SECTION, "See P-0​06."]],
    ["split by a soft hyphen", [...SECTION, "See P-0­06."]],
    ["with another leading zero", [...SECTION, "See P-0006."]],
    ["twice after its own id line", [...SECTION, "See P-006, and P-006 again."]],
  ];
  for (const [what, body] of mentions) {
    it(`fails when the id is ${what}`, () => failedClosed(release(project(report({ body })))));
  }
});

// Mutants: comments not refused; the id searched in the body only.
describe("S-045 strict 2, AC3: the front matter gives a private finding no title", () => {
  it("fails on a YAML comment on the private entry", () => {
    const priv = [
      "  - id: P-006 # hooks: a symlinked .git/hooks skips the guard",
      ...PRIVATE.slice(1),
    ];
    failedClosed(release(project(report({ priv }))));
  });
  it("fails on a YAML comment that gives the private entry a title without its id", () => {
    const priv = [
      PRIVATE[0] ?? "",
      "    severity: medium # hooks: a symlinked .git/hooks skips the guard",
      ...PRIVATE.slice(2),
    ];
    failedClosed(release(project(report({ priv }))));
    const above = [
      ...PRIVATE.slice(0, 2),
      "    # hooks: a symlinked .git/hooks skips the guard",
      ...PRIVATE.slice(2),
    ];
    failedClosed(release(project(report({ priv: above }))));
  });
  it("fails on the id in the sign-off", () => {
    const sign = SIGN.map((l) => l.replace("Maintainer One", "Maintainer One, see P-006 hooks"));
    failedClosed(release(project(report({ sign }))));
  });
  it("fails on the id in a public finding's title", () => {
    const pub = PUBLIC.map((l) =>
      l.replace("A planted link", "Same root as P-006: a planted link"),
    );
    failedClosed(release(project(report({ pub }))));
  });
});

// Mutants: the body split on \n or \r\n only; no block-quote or list-marker stripping; no
// Setext headings; no decoding of the heading text.
describe("S-045 strict 2, AC3: a reproduction heading outside a public section fails", () => {
  const headings: Array<[string, string]> = [
    [
      "with lone CR line ends",
      report({ body: [] }) +
        [...SECTION, "## Notes", "", "### Reproduction", "", "1. x."].join("\r"),
    ],
    [
      "inside a block quote",
      report({ body: [...SECTION, "## Notes", "", "> ### Reproduction", "> 1. x."] }),
    ],
    [
      "inside a list item",
      report({ body: [...SECTION, "## Notes", "", "- ### Reproduction", "  1. x."] }),
    ],
    [
      "as a Setext heading",
      report({ body: [...SECTION, "## Notes", "", "Reproduction", "------------", "", "1. x."] }),
    ],
    [
      "split by a zero-width space",
      report({ body: [...SECTION, "## Notes", "", "### Repro​duction", "", "1. x."] }),
    ],
    [
      "written with a character reference",
      report({ body: [...SECTION, "## Notes", "", "### R&#101;production", "", "1. x."] }),
    ],
    [
      "headed Repro steps",
      report({ body: [...SECTION, "## Notes", "", "### Repro steps", "", "1. x."] }),
    ],
  ];
  for (const [what, text] of headings) {
    it(`fails ${what}`, () => failedClosed(release(project(text))));
  }
});

// Mutant: `in` accepted when `new URL` parses it as https, without checking it is written as an
// https:// link in its normal form.
describe("S-045 strict 2, AC4: the sign-off links with https://", () => {
  for (const link of ["https:example.org/thread/msg-4711", "https:/example.org/thread/msg-4711"]) {
    it(`fails on in: ${link}`, () => {
      const sign = SIGN.map((l) => l.replace("https://example.org/thread/msg-4711", link));
      failedClosed(release(project(report({ sign }))));
    });
  }
});

// Mutant: fixed_in accepted on any https host with a /owner/repo/pull/N path.
describe("S-045 strict 2, AC4: a fixed finding links its pull request", () => {
  for (const link of [
    "https://evil.example/example/project/pull/201",
    "https://gist.github.com/example/project/pull/201",
  ]) {
    it(`fails on fixed_in: ${link}`, () => {
      const pub = PUBLIC.map((l) => l.replace("https://github.com/example/project/pull/201", link));
      failedClosed(release(project(report({ pub }))));
    });
  }
});

// Mutant: no nlink check.
describe("S-045 strict 2, AC4: a linked report fails", () => {
  it("fails on a hard-linked report", () => {
    const root = project(null);
    const outside = join(root, "elsewhere.md");
    writeFileSync(outside, report());
    linkSync(outside, join(root, "docs", "security", "pentests", "0.2.0.md"));
    failedClosed(release(root));
  });
});
