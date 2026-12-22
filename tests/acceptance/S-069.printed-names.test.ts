// Acceptance tests for S-069: names, ids and messages that `spl` prints hold no hidden character
// and no workflow command.
// Locked oracle: do not edit after the spec commit.
//
// Every test runs the built CLI (`dist/cli.js`) on files in a temp folder: diffs, SARIF files and
// pentest reports (AC1), temp git repositories with a `pull_request` payload (AC2), ledger inputs
// (AC3), a project synced with a local HTTP stub of GitHub's API (AC4) and a workflow.yaml that
// does not parse (AC6). AC5 is the older locked files themselves.
//
// "Hidden" below is a control or format character (Cc, Cf) or a separator U+2028 or U+2029. They
// are written as escapes, never as themselves. The only format character that the output may add
// is U+2060, inside a `::` or a `##[` that it breaks.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const WJ = "\u2060";
const TOKEN_LINE = `const t = "${["gh", "p_"].join("")}${"a1B2".repeat(10)}";`;

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((done) => s.close(done));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(name = "p"): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s069-")));
  dirs.push(base);
  const dir = join(base, name);
  mkdirSync(dir);
  return dir;
}

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  NO_COLOR: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
for (const key of [
  "GITHUB_ACTIONS",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_API_URL",
  "GITHUB_SERVER_URL",
  "SPRINTLOOP_PROJECT_ROOT",
  "CLAUDE_PROJECT_DIR",
])
  delete ENV[key];

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  all: string;
}

function spl(args: string[], extra: NodeJS.ProcessEnv = {}, input = "", cwd?: string): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...ENV, ...extra },
    input,
    timeout: 60_000,
    ...(cwd === undefined ? {} : { cwd }),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}${r.stderr}` };
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** The lines of an output that ends with a line feed. */
function linesOf(text: string): string[] {
  expect(text.endsWith("\n"), JSON.stringify(text)).toBe(true);
  return text.slice(0, -1).split("\n");
}

const codes = (text: string) =>
  Array.from(text, (c) => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}`);

/** The hidden characters of `text`, but for line feeds and U+2060 inside `::` and `##[`. */
function hidden(text: string): string[] {
  const rest = text.replace(/(?<=:)\u2060(?=:)|(?<=#)\u2060(?=#\[|\[)|\n/g, "");
  return codes((rest.match(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu) ?? []).join(""));
}

/** Every format character, and both separators, that is shown as `?` wherever it stands. */
const JOINERS = ["\u200C", "\u200D"];
const FORMAT: string[] = [];
for (let cp = 0x80; cp <= 0x10ffff; cp++) {
  if (cp === 0xd800) cp = 0xe000;
  const c = String.fromCodePoint(cp);
  if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(c) && !JOINERS.includes(c)) FORMAT.push(c);
}

// ---------------------------------------------------------------------------------------------
// AC1: spl security and spl check release
// ---------------------------------------------------------------------------------------------

/** A diff that adds a credential-shaped line to each file. */
const diffOf = (names: string[]) =>
  names
    .map((n) => `diff --git a/x b/x\n--- /dev/null\n+++ b/${n}\n@@ -0,0 +1 @@\n+${TOKEN_LINE}\n`)
    .join("");

/** A summary's text without its Markdown escapes. */
const unescaped = (text: string) => text.replace(/\\([<>`|*_[\]\\])/g, "$1");

/** The names that `spl security secrets` shows for `names`, checked on stdout and the summary. */
function shownNames(names: string[]): string[] {
  const dir = temp();
  write(dir, { "pr.diff": diffOf(names) });
  const summary = join(dir, "summary.md");
  const r = spl(["security", "secrets", "--diff", join(dir, "pr.diff"), "--summary", summary]);
  expect(r.status, r.all).toBe(1);
  expect(r.stderr).toBe("");
  const shown = linesOf(r.stdout).map((l) => {
    const m = /^✗ (.*):1: GitHub token$/su.exec(l);
    expect(m, JSON.stringify(l)).not.toBeNull();
    return m?.[1] ?? "";
  });
  const items = readFileSync(summary, "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("### "))
    .map(unescaped);
  expect(items).toEqual(shown.map((s) => `- ✗ ${s}:1: GitHub token`));
  return shown;
}

describe("S-069 AC1: spl security shows hidden characters as ?", () => {
  it("shows the story's three names, one line each, on stdout and in the summary", () => {
    expect(shownNames(["a\u202Eb.ts", "c\u2066d.ts", "e\u2028f.ts"])).toEqual([
      "a?b.ts",
      "c?d.ts",
      "e?f.ts",
    ]);
  });

  it("shows every format character and both separators as one ?", () => {
    expect(FORMAT.length).toBeGreaterThan(150);
    for (const c of ["\u00AD", "\u200B", "\u202A", "\u2029", "\u2060", "\u2069", "\uFEFF"])
      expect(FORMAT).toContain(c);
    expect(FORMAT).toContain("\u{E0001}");
    const names = FORMAT.map((c, i) => `f${i}/${c}x${c}${c}.ts`);
    expect(shownNames(names)).toEqual(FORMAT.map((_, i) => `f${i}/?x??.ts`));
  });

  it("still shows control characters as ?", () => {
    expect(shownNames(["a\u001B[31mb", "c\u0007d", "e\u009Bf", "g\rh"])).toEqual([
      "a?[31mb",
      "c?d",
      "e?f",
      "g?h",
    ]);
  });

  it("keeps U+200C and U+200D between two letters", () => {
    const names = [
      "a\u200Cb.ts",
      "a\u200Db.ts",
      "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645.ts",
      "\u{10400}\u200D\u{10401}.ts",
      "a\u200Cb\u200Dc.ts",
    ];
    expect(shownNames(names)).toEqual(names);
  });

  it("shows U+200C and U+200D as ? anywhere else", () => {
    for (const j of JOINERS) {
      const names = [
        `${j}a`,
        `a${j}`,
        `a${j}.ts`,
        `a.${j}ts`,
        `1${j}a`,
        `a${j}1`,
        `a${j}${j}b`,
        `a${j}\u202Eb`,
        `\u{1F469}${j}\u{1F4BB}`,
      ];
      expect(shownNames(names)).toEqual([
        "?a",
        "a?",
        "a?.ts",
        "a.?ts",
        "1?a",
        "a?1",
        "a??b",
        "a??b",
        "\u{1F469}?\u{1F4BB}",
      ]);
    }
  });

  it("still breaks :: and ##[, once, also next to a hidden character", () => {
    expect(
      shownNames([
        "a::b",
        "a:::b",
        "a##[b",
        "a###[b",
        "a:\u200B:b",
        "a#\u202E#[b",
        "::c\u2066##[d",
      ]),
    ).toEqual([
      `a:${WJ}:b`,
      `a:${WJ}:${WJ}:b`,
      `a#${WJ}#[b`,
      `a##${WJ}#[b`,
      "a:?:b",
      "a#?#[b",
      `:${WJ}:c?#${WJ}#[d`,
    ]);
  });

  it("shows a U+2060 that breaks nothing as ?", () => {
    expect(shownNames([`a${WJ}b`, `a:${WJ}b`, `a#${WJ}[b`, `a#${WJ}#b`])).toEqual([
      "a?b",
      "a:?b",
      "a#?[b",
      "a#?#b",
    ]);
  });

  it("follows the same rule in an error line, on stderr and in the summary", () => {
    const dir = temp();
    const summary = join(dir, "summary.md");
    const path = join(dir, "n\u202Eo\u2028p::q##[r.diff");
    const r = spl(["security", "secrets", "--diff", path, "--summary", summary]);
    expect(r.status).toBe(1);
    expect(linesOf(r.stderr)).toHaveLength(1);
    expect(r.stderr).toContain(`n?o?p:${WJ}:q#${WJ}#[r.diff`);
    const text = unescaped(readFileSync(summary, "utf8"));
    expect(hidden(text)).toEqual([]);
    expect(text).toContain(`n?o?p:${WJ}:q#${WJ}#[r.diff`);
  });

  it("follows the same rule in spl security sarif and deps", () => {
    const dir = temp();
    const bad = "u\u2067v\u2029w";
    const sarif = {
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: { name: "t", rules: [{ id: bad, properties: { "security-severity": "9.1" } }] },
          },
          results: [
            {
              ruleId: bad,
              message: { text: "m" },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "s\u202Dt.ts" },
                    region: { startLine: 3 },
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    const pkg = (dependencies: object) =>
      JSON.stringify({ name: "h", version: "1.0.0", dependencies });
    const lock = JSON.stringify({ name: "h", version: "1.0.0", lockfileVersion: 3, packages: {} });
    write(dir, {
      "sarif/a.sarif": JSON.stringify(sarif),
      "base/package.json": pkg({}),
      "base/package-lock.json": lock,
      "head/package.json": pkg({ [bad]: "1.0.0" }),
      "head/package-lock.json": lock,
    });
    const s = spl(["security", "sarif", "--sarif", join(dir, "sarif")]);
    expect(s.status, s.all).toBe(1);
    const d = spl(["security", "deps", "--base", join(dir, "base"), "--head", join(dir, "head")]);
    for (const r of [s, d]) {
      expect(r.all).toContain("u?v?w");
      expect(hidden(r.all)).toEqual([]);
    }
    expect(s.all).toContain("s?t.ts");
  });
});

describe("S-069 AC1: spl check release shows hidden characters as ?", () => {
  // A report that holds one is refused by its line number (S-045), so the text of a printed line
  // comes from the command's own input: the version and the project's folder.
  const release = (dir: string, version: string) => {
    cpSync(resolve(".sprint/workflow.yaml"), join(dir, ".sprint/workflow.yaml"));
    const r = spl(["check", "release", version, "--dir", dir]);
    expect(r.status, r.all).toBe(1);
    expect(linesOf(r.stderr)).toHaveLength(1);
    expect(hidden(r.all)).toEqual([]);
    return r.stderr;
  };

  it("in a version it cannot read", () => {
    const shown = release(temp(), "v\u202E1\u2028::ab\u200D##[c");
    expect(shown).toContain(`v?1?:${WJ}:ab?#${WJ}#[c`);
  });

  it("in the project's path", () => {
    expect(release(temp("q\u202Er\u2066s\u2029t"), "0.2.0")).toContain("q?r?s?t");
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: spl check pr and spl check tests
// ---------------------------------------------------------------------------------------------

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const story = (id: string, title = `Fixture ${id}`) =>
  [
    "---",
    `id: ${id}`,
    `title: ${JSON.stringify(title)}`,
    "epic: E1",
    "status: in_progress",
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    '  include: ["src/**"]',
    "---",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a, When b, Then c.",
    "",
  ].join("\n");

const workflow = (patterns = ["tests/acceptance/**"], limit = "600") =>
  [
    "version: 1",
    "states:",
    "  - id: in_progress",
    "  - id: verified",
    "transitions:",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture Definition of Done.",
    "    commands:",
    '      - node -e "process.exit(0)"',
    "oracle:",
    "  protected_paths:",
    ...patterns.map((p) => `    - ${JSON.stringify(p)}`),
    "limits:",
    `  max_pr_changed_lines: ${limit}`,
    "",
  ].join("\n");

type Change = string | Buffer | { link: string };

function commit(dir: string, subject: string, changes: Record<string, Change>): string {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    rmSync(full, { force: true });
    if (typeof content === "object" && "link" in content) symlinkSync(content.link, full);
    else writeFileSync(full, content);
  }
  git(dir, "add", "-A", "-f");
  git(dir, "commit", "-q", "--allow-empty", "--cleanup=verbatim", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const LOCKED = "tests/acceptance/S-042.alpha.test.ts";

/** A repository whose first commit is the pull request's base. */
function repo(limit = "600"): { dir: string; base: string } {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const base = commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflow(undefined, limit),
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/stories/S-042.md": story("S-042"),
    "src/a.ts": "export const a = 1;\n",
    [LOCKED]: "it('alpha', () => {});\n",
  });
  git(dir, "switch", "-q", "-c", "topic");
  return { dir, base };
}

function checkPr(dir: string, base: string, extra: NodeJS.ProcessEnv = {}): Run {
  const event = join(dirname(dir), "event.json");
  const pull = {
    number: 7,
    title: "S-041: a change",
    body: "",
    labels: [],
    base: { sha: base, ref: "main" },
    head: { sha: git(dir, "rev-parse", "HEAD"), ref: "topic" },
  };
  writeFileSync(event, JSON.stringify({ action: "opened", number: 7, pull_request: pull }));
  return spl(["check", "pr", "--dir", dir, "--event", event], extra);
}

/** AC2 on a whole output: the lines are the gate's own, and hold nothing hidden and no `##[`. */
function plain(r: Run) {
  expect(r.all).not.toContain("##[");
  expect(hidden(r.all)).toEqual([]);
  const starts = r.all.split("\n").filter((l) => /^\s*::/.test(l));
  expect(starts.filter((l) => !l.startsWith("::warning title=spl-gates::"))).toEqual([]);
}
/** An output without the U+2060 that breaks a `##[`. */
const joined = (text: string) => text.replaceAll(WJ, "");

// A name with a bidi control, both separators, a tag character above U+FFFF, `::` and `##[`.
const NAME = "a\u202Eb\u2028c\u2029d\u{E0001}e::f##[g\u200Dh";
const NAME_SHOWN = "a\\u202eb\\u2028c\\u2029d\\udb40\\udc01e::f##[g\\u200dh";

describe("S-069 AC2: spl check pr escapes hidden characters and breaks ##[", () => {
  it("in the size gate's binary files and links", () => {
    const { dir, base } = repo("1");
    commit(dir, "feat(S-041): assets", {
      [`src/${NAME}.bin`]: Buffer.from([0, 1, 0, 2, 10, 0, 10, 0, 10]),
      [`src/${NAME}.lnk`]: { link: "a.ts" },
    });
    const r = checkPr(dir, base);
    expect(r.status).toBe(1);
    plain(r);
    const shown = joined(r.stdout).split("\n");
    for (const end of [".bin", ".lnk"]) {
      const found = shown.filter((l) => l.includes(`${NAME_SHOWN}${end}`));
      expect(found, r.all).toHaveLength(1);
      expect(found[0]).toMatch(/^ {4}/);
    }
  });

  it("in the oracle gate's paths and commit subjects", () => {
    const { dir, base } = repo();
    commit(dir, `fix(S-041): x${NAME}`, {
      [LOCKED]: "it.skip('alpha', () => {});\n",
      [`tests/acceptance/${NAME}.ts`]: "x\n",
    });
    const r = checkPr(dir, base);
    expect(r.status).toBe(1);
    plain(r);
    expect(joined(r.stdout)).toContain(`tests/acceptance/${NAME_SHOWN}.ts`);
  });

  it("escapes every format character, those above U+FFFF as two halves", () => {
    const { dir, base } = repo("1");
    const all = [...FORMAT, ...JOINERS];
    const bin = Buffer.from([0, 1, 0, 2, 10, 0, 10]);
    commit(dir, "feat(S-041): assets", {
      ...Object.fromEntries(all.map((c, i) => [`src/n${i}-${c}z`, bin])),
    });
    const r = checkPr(dir, base);
    expect(r.status).toBe(1);
    plain(r);
    all.forEach((c, i) => {
      const units = c.split("").map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`);
      expect(r.stdout).toContain(`"src/n${i}-${units.join("")}z"`);
    });
  });

  it("in a configuration error", () => {
    for (const pattern of [`${NAME}/**x`, `::${NAME}/x`]) {
      const { dir, base } = repo();
      commit(dir, "chore(S-041): config", {
        ".sprint/workflow.yaml": workflow(["tests/acceptance/**", pattern]),
      });
      const r = checkPr(dir, base);
      expect(r.status).toBe(1);
      plain(r);
      expect(joined(r.all), r.all).toContain(NAME_SHOWN);
    }
  });

  it("in the notice line of a job, and in the gate's own lines", () => {
    const { dir, base } = repo();
    commit(dir, "ci(S-041): workflow", { [`.github/workflows/${NAME}%.yml`]: "name: x\n" });
    const r = checkPr(dir, base, { GITHUB_ACTIONS: "true" });
    plain(r);
    const notices = r.stdout.split("\n").filter((l) => l.startsWith("::"));
    expect(notices, r.all).toHaveLength(1);
    expect(notices[0]).toMatch(/^::warning title=spl-gates::/);
    expect(joined(notices[0] ?? "")).toContain(`.github/workflows/${NAME_SHOWN}%25.yml`);
    const rest = r.stdout.split("\n").filter((l) => !l.startsWith("::"));
    expect(joined(rest.join("\n"))).toContain(`.github/workflows/${NAME_SHOWN}%.yml`);
  });
});

describe("S-069 AC2: spl check tests escapes hidden characters and breaks ##[", () => {
  const run = (dir: string, base: string, title: string, status: string, file = LOCKED) => {
    const report = join(dirname(dir), "report.json");
    const results = [
      {
        name: join(dir, file),
        status,
        message: "",
        assertionResults: [{ title, ancestorTitles: [`::${title}`], fullName: title, status }],
      },
    ];
    writeFileSync(report, JSON.stringify({ success: status === "passed", testResults: results }));
    return spl(["check", "tests", "--dir", dir, "--report", report, "--base", base]);
  };

  it("in a test title, a file's path and a title the file writes", () => {
    const { dir } = repo();
    const file = `tests/acceptance/S-042.${NAME}.test.ts`;
    const base = commit(dir, "test(S-042): more", {
      [file]: `it(${JSON.stringify(NAME)}, () => {});\n`,
    });
    const r = run(dir, base, NAME, "failed", file);
    expect(r.status, r.all).toBe(1);
    plain(r);
    const shown = joined(r.stdout);
    expect(shown).toContain(`"::${NAME_SHOWN}" > "${NAME_SHOWN}": failed`);
    expect(shown).toContain(`S-042.${NAME_SHOWN}.test.ts`);
  });

  it("in an error line", () => {
    const { dir } = repo();
    const r = run(dir, `x${NAME}`, "alpha", "passed");
    expect(r.status).toBe(1);
    plain(r);
    expect(linesOf(r.stderr)).toHaveLength(1);
    expect(joined(r.stderr)).toContain(NAME_SHOWN);
  });
});

// ---------------------------------------------------------------------------------------------
// AC3: spl ledger add-run and add-session
// ---------------------------------------------------------------------------------------------

const runInput = (id: string, extra: object = {}) => ({
  type: "result",
  session_id: id,
  duration_ms: 5,
  total_cost_usd: 0.5,
  usage: {
    input_tokens: 1,
    output_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
  ...extra,
});
const sessionInput = (id: string) => ({
  id,
  updated_at: "2026-12-03T21:00:27.795481Z",
  external_metadata: {
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_write_tokens: 0,
      cache_read_tokens: 0,
      cost_usd: 0.5,
    },
  },
});

/** A project with S-041 in progress. */
function ledgerProject(): string {
  const dir = temp();
  write(dir, {
    ".sprint/workflow.yaml": workflow(),
    ".sprint/epics/E1.md": '---\nid: E1\ntitle: "Epic"\n---\n',
    ".sprint/stories/S-041.md": story("S-041"),
  });
  return dir;
}

const COMMANDS = {
  "add-run": { word: "run", input: (id: string) => runInput(id) as object },
  "add-session": { word: "session", input: (id: string) => sessionInput(id) as object },
};

for (const [command, { word, input }] of Object.entries(COMMANDS)) {
  describe(`S-069 AC3: spl ledger ${command} shows ids on one line`, () => {
    const add = (dir: string, value: object | string, ...extra: string[]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return spl(["ledger", command, "-", "--dir", dir, "--story", "S-041", ...extra], {}, text);
    };
    const record = (id: string) => {
      const dir = ledgerProject();
      const r = add(dir, input(id));
      expect(r.status, r.all).toBe(0);
      expect(r.stderr).toBe("");
      const kept = linesOf(readFileSync(join(dir, ".sprint/ledger.jsonl"), "utf8"));
      expect(kept).toHaveLength(1);
      expect(JSON.parse(kept[0] ?? "").session_id).toBe(id);
      return r.stdout;
    };
    const said = (shown: string) =>
      `Recorded ${word} ${shown} for S-041 in .sprint/ledger.jsonl.\n`;

    it("follows AC1's rule for the id, and records it as given", () => {
      expect(record("plain-id_01")).toBe(said("plain-id_01"));
      expect(record("a\u202Eb\u2028c\u200Dd\u200D1")).toBe(said("a?b?c\u200Dd?1"));
      expect(record("a\nb\r\nc\u001B[0m\td")).toBe(said("a?b??c?[0m?d"));
      expect(record("\n::error::a##[b")).toBe(said(`?:${WJ}:error:${WJ}:a#${WJ}#[b`));
    });

    it("cuts the id at 80 characters", () => {
      expect(record("x".repeat(80))).toBe(said("x".repeat(80)));
      expect(record("x".repeat(81))).toBe(said(`${"x".repeat(80)}…`));
      expect(record("y".repeat(5000))).toBe(said(`${"y".repeat(80)}…`));
      const smile = "\u{1F600}";
      expect(record(smile.repeat(80))).toBe(said(smile.repeat(80)));
      expect(record(smile.repeat(81))).toBe(said(`${smile.repeat(80)}…`));
    });

    it("shows no hidden character at the cut", () => {
      expect(record(`${"x".repeat(79)}\u200Dyz`)).toBe(said(`${"x".repeat(79)}?…`));
    });

    it("follows AC1's rule in an error line that holds text from its input", () => {
      const dir = ledgerProject();
      const id = "S-9\n::error::a\u202Eb##[c\u2029d";
      const r = spl(
        ["ledger", command, "-", "--dir", dir, "--story", id],
        {},
        JSON.stringify(input("i")),
      );
      expect(r.status).toBe(1);
      expect(linesOf(r.stderr)).toHaveLength(1);
      expect(r.stderr).toContain(`S-9?:${WJ}:error:${WJ}:a?b#${WJ}#[c?d`);
      expect(hidden(r.all)).toEqual([]);
      const missing = spl([
        "ledger",
        command,
        join(dir, "n\u2066o\n::p"),
        "--dir",
        dir,
        "--story",
        "S-041",
      ]);
      expect(missing.status).toBe(1);
      expect(linesOf(missing.stderr)).toHaveLength(1);
      expect(missing.stderr).toContain(`n?o?:${WJ}:p`);
      expect(hidden(missing.all)).toEqual([]);
    });
  });
}

describe("S-069 AC3: spl ledger add-run shows a model's name by the same rule", () => {
  it("in the error line about its usage", () => {
    const dir = ledgerProject();
    const text = JSON.stringify(
      runInput("i", { modelUsage: { "m\u202En\n::o##[p": { inputTokens: -1 } } }),
    );
    const r = spl(["ledger", "add-run", "-", "--dir", dir, "--story", "S-041"], {}, text);
    expect(r.status).toBe(1);
    expect(linesOf(r.stderr)).toHaveLength(1);
    expect(r.stderr).toContain(`modelUsage.m?n?:${WJ}:o#${WJ}#[p`);
    expect(hidden(r.all)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC4: spl sync push and spl sync pull
// ---------------------------------------------------------------------------------------------

/** A local stand-in for GitHub's API: `answer` gives the status and body of each request. */
async function stub(answer: (path: string) => [number, unknown]): Promise<string> {
  const server = createServer((req, res) => {
    req.resume();
    const [status, body] = answer(new URL(req.url ?? "/", "http://stub").pathname);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function sync(url: string, args: string[]): Promise<Run> {
  const env = { ...ENV, GITHUB_TOKEN: "stubTokenForTheLocalServer01", GITHUB_API_URL: url };
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, "sync", ...args, "--repo", "acme/lighthouse"], {
      env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (c) => {
      stdout += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c) => {
      stderr += c;
    });
    child.on("close", (status) => done({ status, stdout, stderr, all: stdout + stderr }));
  });
}

const BOARD = resolve("tests/fixtures/locked/S-016/board");

describe("S-069 AC4: spl sync shows hidden characters as ?", () => {
  it("in an issue title and a path that push prints", async () => {
    const dir = temp("k\u2067l\u2029m");
    cpSync(BOARD, dir, { recursive: true });
    // No story names an issue, so that push plans to create each one.
    for (const name of readdirSync(join(dir, ".sprint/stories"))) {
      const path = join(dir, ".sprint/stories", name);
      writeFileSync(path, readFileSync(path, "utf8").replace(/^issue: .*\n/m, ""));
    }
    const file = join(dir, ".sprint/stories/S-202.md");
    const title = `t\u202Eu\u2028v\u200Dw\u{E0001}x::y##[z${FORMAT.join("")}`;
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(/^title: .*$/m, () => `title: ${JSON.stringify(title)}`),
    );
    const r = await sync(await stub(() => [200, []]), ["push", "--dry-run", "--dir", dir]);
    expect(r.status, r.all).toBe(0);
    expect(hidden(r.all)).toEqual([]);
    expect(r.stdout).toContain(`t?u?v?w?x::y##[z${"?".repeat(FORMAT.length)}`);
    expect(r.stdout).toContain("k?l?m");
  });

  it("in a message from GitHub, for push and pull, with its line feeds", async () => {
    const dir = temp();
    cpSync(BOARD, dir, { recursive: true });
    const url = await stub(() => [422, { message: "g\u202Eh\u2028i\u2029j\u00ADk\u001Bl\u200Dm" }]);
    for (const command of ["push", "pull"]) {
      const r = await sync(url, [command, "--dir", dir]);
      expect(r.status).toBe(1);
      expect(r.stderr, r.all).toContain("g?h?i?j?k?l?m");
      expect(hidden(r.all)).toEqual([]);
    }
  });

  it("in a story id and a path that pull prints, and keeps line feeds", async () => {
    const dir = temp("k\u2067l\u2029m");
    cpSync(BOARD, dir, { recursive: true });
    const url = await stub(() => [200, []]);
    const r = await sync(url, ["pull", "S-9\u202E\n9", "--dir", dir]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("S-9?\n9");
    expect(hidden(r.all)).toEqual([]);

    const [first] = readdirSync(join(dir, ".sprint/stories"));
    writeFileSync(join(dir, ".sprint/stories", first ?? ""), "no front matter\n");
    const broken = await sync(url, ["pull", "--dir", dir]);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain("k?l?m");
    expect(hidden(broken.all)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC6: a workflow.yaml that does not parse
// ---------------------------------------------------------------------------------------------

describe("S-069 AC6: the Definition of Done that could not run is one line", () => {
  // Each text fails to parse on its first line, which the parser quotes. The second also has an
  // unknown tag, about which the yaml library warns by itself.
  const TEXTS = {
    "a word after a value": 'a: "b" c\u202Ed\u2028e::f##[g\nh: 1\n',
    "an unknown tag too": 'a: !t "b" c\u202Ed\u2028e::f##[g\nh: 1\n',
  };
  const project = (text: string) => {
    const dir = temp();
    write(dir, {
      ".sprint/workflow.yaml": text,
      ".sprint/epics/E1.md": '---\nid: E1\ntitle: "Epic"\n---\n',
      ".sprint/stories/S-041.md": story("S-041"),
    });
    git(dir, "init", "-q", "-b", "main");
    commit(dir, "chore: base", {});
    return dir;
  };
  const oneLine = (r: Run) => {
    expect(r.stdout).toBe("");
    expect(linesOf(r.stderr), r.stderr).toHaveLength(1);
    expect(r.stderr).toMatch(/^✗ S-041: the Definition of Done could not run: /);
    expect(r.stderr).not.toContain("::");
    expect(r.stderr).not.toContain("##[");
    expect(hidden(r.stderr)).toEqual([]);
  };

  for (const [name, text] of Object.entries(TEXTS)) {
    it(`for spl check dod: ${name}`, () => {
      const r = spl(["check", "dod", "S-041", "--dir", project(text)]);
      expect(r.status).toBe(1);
      oneLine(r);
      expect(r.stderr).toContain(`c?d?e:${WJ}:f#${WJ}#[g`);
    });

    it(`for the Stop hook: ${name}`, () => {
      const dir = project(text);
      const direct = spl(["check", "dod", "S-041", "--stop-hook", "--dir", dir]);
      expect(direct.status).toBe(2);
      oneLine(direct);
      const event = {
        session_id: "fixture-session",
        transcript_path: join(dir, "transcript.jsonl"),
        cwd: dir,
        hook_event_name: "Stop",
        stop_hook_active: false,
      };
      const r = spl(["hook", "stop"], {}, JSON.stringify(event), dir);
      expect(r.status, r.all).toBe(2);
      oneLine(r);
    });
  }
});
