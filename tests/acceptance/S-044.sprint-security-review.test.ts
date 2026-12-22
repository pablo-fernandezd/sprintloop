// Acceptance tests for S-044: the sprint's security review as a skill, an agent and a check.
// Locked oracle: do not edit after the spec commit.
//
// AC1 and AC2 read the skill, the agent and the threat model of this repository. AC3 runs
// `spl check sprint` and AC4 `spl report` (dist/cli.js) on temp project roots that the tests write.
// Everything is offline: git runs only on those roots with an isolated configuration.
import { spawnSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const SKILL = join(ROOT, ".claude", "skills", "sprint-security-review", "SKILL.md");
const AGENT = join(ROOT, ".claude", "agents", "security-reviewer.md");
const THREAT_MODEL = "docs/security/threat-model.md";
const SECURE_CODING = "docs/security/secure-coding.md";
const RULES = "docs/security/rules-of-engagement.md";
const SEVERITIES = ["critical", "high", "medium", "low", "hardening"];
const PARTS: Array<[string, RegExp]> = [
  ["ci", /CI and the pull request judge/],
  ["plugin", /the plugin, its hooks and the local CLI/],
  ["harness", /the evaluation harness/],
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s044-")));
  dirs.push(dir);
  return dir;
}

function document(path: string): { front: Record<string, unknown>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(path, "utf8"));
  expect(m, `${path} has no front matter`).not.toBeNull();
  return { front: parse(m?.[1] ?? "") as Record<string, unknown>, body: m?.[2] ?? "" };
}

/** The text under a level-2 heading of a body. */
function section(path: string, heading: string): string {
  const parts = document(path).body.split(/^## /m);
  const found = parts.find((p) => p.startsWith(`${heading}\n`));
  expect(found, `${path} has no section ${heading}`).toBeDefined();
  return (found ?? "").slice(heading.length + 1);
}

/** The numbered steps of the skill, each with the lines indented under it, on one line. */
function steps(): string[] {
  return section(SKILL, "Steps")
    .split(/^(?=\d+\. )/m)
    .filter((s) => /^\d+\. /.test(s))
    .map((s) => (s.split(/\n\n(?!\s)/)[0] ?? "").replace(/\s+/g, " "));
}

/** The one step that matches, and only one. */
function step(re: RegExp): string {
  const found = steps().filter((s) => re.test(s));
  expect(found, `steps that match ${re}`).toHaveLength(1);
  return found[0] ?? "";
}

// ---------------------------------------------------------------------------------------------
// AC1: the skill and the agent
// ---------------------------------------------------------------------------------------------

describe("S-044 AC1: the skill sprint-security-review", () => {
  it("is named, takes a sprint number and uses it", () => {
    const { front, body } = document(SKILL);
    expect(front.name).toBe("sprint-security-review");
    expect(String(front["argument-hint"])).toMatch(/sprint number/);
    expect(body).toContain("sprint $0");
  });

  it("reads the rules of engagement in its first step, before anything else", () => {
    expect(steps()[0]).toContain(RULES);
    expect(steps()[0]).toMatch(/before anything else/);
  });

  it("names the range of commits the sprint merged before it starts a reviewer", () => {
    const naming = steps().findIndex((s) => /range of commits that the sprint merged/.test(s));
    const starting = steps().findIndex((s) => /`security-reviewer` agent/.test(s));
    expect(naming).toBeGreaterThan(0);
    expect(starting).toBeGreaterThan(naming);
    expect(steps()[naming]).toContain("<from>..<to>");
  });

  it("starts one security-reviewer per part, with the range and both documents", () => {
    const start = step(/`security-reviewer` agent/);
    expect(start).toMatch(/one `security-reviewer` agent for each part/);
    expect(start).toMatch(/the range/);
    expect(start).toContain(THREAT_MODEL);
    expect(start).toContain(SECURE_CODING);
    for (const [part, re] of PARTS) {
      expect(start).toContain(`\`${part}\``);
      expect(start, part).toMatch(re);
    }
  });
});

describe("S-044 AC1: the agent security-reviewer", () => {
  it("is named, and has no tool to edit the repository's files or reach the web", () => {
    const { front } = document(AGENT);
    expect(front.name).toBe("security-reviewer");
    const tools = String(front.tools ?? "")
      .split(/[,\s]+/)
      .filter(Boolean);
    expect(tools).toContain("Read");
    for (const t of ["Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Agent"])
      expect(tools).not.toContain(t);
  });

  it("takes the rules first, then the range, the threat model's three parts and the rules to check", () => {
    const inputs = section(AGENT, "Inputs");
    const first = inputs.split("\n").find((l) => l.startsWith("- ")) ?? "";
    expect(first).toContain(RULES);
    expect(first).toMatch(/first/);
    expect(inputs).toContain("<from>..<to>");
    expect(inputs).toContain(THREAT_MODEL);
    expect(inputs).toContain(SECURE_CODING);
    for (const [part, re] of PARTS) {
      expect(inputs).toContain(`\`${part}\``);
      expect(inputs, part).toMatch(re);
    }
  });

  it("returns id, severity, whether main is exploitable, and the threat model's changes", () => {
    const output = section(AGENT, "Output");
    const report = /```\n([\s\S]*?)```/.exec(output)?.[1] ?? "";
    expect(report).toMatch(/\bid: /);
    expect(report).toContain("critical|high|medium|low|hardening");
    expect(report).toMatch(/exploitable on main: <yes\|no>/);
    expect(report).toMatch(/^Threat model changes:/m);
  });

  it("commits and files nothing", () => {
    expect(document(AGENT).body).toMatch(
      /Never commit, push, open an issue, a pull request or a comment, or file an advisory/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// AC2: what the skill records, and where
// ---------------------------------------------------------------------------------------------

describe("S-044 AC2: the skill records the findings as ADR 12's Disclosure says", () => {
  it("writes the security_review block with its keys", () => {
    const write = step(/`security_review` block/);
    expect(write).toContain(".sprint/sprints/");
    expect(write).toContain("docs/security/sprint-reviews.md");
    const keys = ["range", "findings", "id", "severity", "status", "exploitable"];
    for (const key of [...keys, "title", "surface", "issue", "fixed_in", "fixed_sprint"])
      expect(write, key).toContain(`\`${key}\``);
    expect(write).toMatch(/`open` or `fixed`/);
  });

  it("gives the findings ids of the form F<sprint>-<n>", () => {
    expect(steps().join("\n")).toContain("`F$0-1`");
  });

  it("keeps what can be exploited on main, and every high and critical, private", () => {
    const sort = step(/by Disclosure/);
    const [privately = "", publicly = ""] = sort.split("**Public:**");
    expect(privately).toMatch(/\*\*Private:\*\* a finding that can be exploited on `main`/);
    expect(privately).toMatch(/of any severity, and every `high` and `critical` one/);
    expect(privately).toMatch(/ask the person to record it in a draft GitHub security advisory/);
    expect(privately).toContain("SECURITY.md");
    expect(privately).toMatch(
      /Until its fix merges it appears in the sprint file only by `id`, `severity`, `status` and `exploitable`/,
    );
    expect(publicly).toMatch(/every other finding/);
    expect(publicly).toMatch(/public issue labelled `security`/);
  });

  it("updates the threat model, then runs the check, where only a person approves carrying", () => {
    const update = steps().findIndex((s) => /Update `docs\/security\/threat-model\.md`/.test(s));
    const check = steps().findIndex((s) => /Run `spl check sprint sprint-\$0`/.test(s));
    expect(update).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(update);
    expect(steps()[check]).toMatch(/Only the person can approve/);
    expect(steps()[check]).toContain("`carried`");
  });

  it("documents the format and no longer calls the skill future work in the threat model", () => {
    const format = readFileSync(join(ROOT, "docs/security/sprint-reviews.md"), "utf8");
    for (const word of ["security_review", "range", "carried", "fixed_sprint", ...SEVERITIES])
      expect(format, word).toContain(`\`${word}\``);
    const model = readFileSync(join(ROOT, THREAT_MODEL), "utf8");
    expect(model).not.toMatch(/S-044 will/);
    expect(model).toContain("sprint-security-review");
  });
});

// ---------------------------------------------------------------------------------------------
// AC3: spl check sprint
// ---------------------------------------------------------------------------------------------

type Entry = Record<string, unknown>;
interface Block {
  range?: unknown;
  findings?: unknown;
  carried?: unknown;
  [key: string]: unknown;
}

const RANGE = "75d1494..ecb6e55";
const PULL = "https://github.com/some-owner/some-repo/pull/41";
const APPROVAL = { by: "Maintainer One", on: "2027-01-08", in: "https://example.org/msg/4711" };

/** An open finding that is public. */
const open = (id: string, severity = "low", more: Entry = {}): Entry => ({
  id,
  severity,
  status: "open",
  exploitable: false,
  ...more,
});
const hidden = (id: string, severity: string): Entry => open(id, severity, { exploitable: true });
const fixed = (id: string, severity: string, sprint: number, more: Entry = {}): Entry => ({
  id,
  severity,
  status: "fixed",
  exploitable: true,
  fixed_in: PULL,
  fixed_sprint: sprint,
  ...more,
});
const DETAILS = { title: "A plain title", surface: "ci", issue: 300 };

function without(entry: Entry, key: string): Entry {
  return Object.fromEntries(Object.entries(entry).filter(([k]) => k !== key));
}

function sprintText(n: number, block?: Block | string): string {
  const id = `sprint-${String(n).padStart(2, "0")}`;
  const head = `id: ${id}\ngoal: A goal\nstories: []\n`;
  const tail =
    typeof block === "string"
      ? block
      : block === undefined
        ? ""
        : stringify({ security_review: block });
  return `---\n${head}${tail}---\n\n## Review\n\nText.\n`;
}

function project(files: Record<string, string>): string {
  const root = temp();
  mkdirSync(join(root, ".sprint", "sprints"), { recursive: true });
  mkdirSync(join(root, ".sprint", "stories"));
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(root, ".sprint", "sprints", name), text);
  return root;
}

type Run = { status: number | null; stdout: string; stderr: string; all: string };

function spl(...args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 20_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}

const checkIn = (root: string, sprint = "sprint-7") =>
  spl("check", "sprint", sprint, "--dir", root);
const check = (block?: Block | string) =>
  checkIn(project({ "sprint-07.md": sprintText(7, block) }));
const review = (...findings: unknown[]): Block => ({ range: RANGE, findings });

/** Exits 1 as a verdict or a message of the command, not as a crash or a usage error. */
function refused(r: Run, naming: RegExp): void {
  expect(r.status, r.all).toBe(1);
  expect(r.all).toMatch(naming);
  expect(r.all).not.toMatch(/\n\s+at .+:\d+:\d+|unknown command/);
}

describe("S-044 AC3: a sprint file that passes", () => {
  it("passes with no finding, and with carried absent or empty", () => {
    expect(check(review()).status).toBe(0);
    expect(check({ ...review(), carried: [] }).status).toBe(0);
  });

  it("prints each finding by id, severity and status", () => {
    const r = check(
      review(
        hidden("F7-1", "medium"),
        open("F7-2", "hardening", DETAILS),
        open("F7-3", "medium", { ...DETAILS, surface: "harness" }),
        fixed("F7-4", "critical", 7, { ...DETAILS, surface: "plugin" }),
        fixed("F7-10", "high", 8),
      ),
    );
    expect(r.status, r.all).toBe(0);
    const expected = [
      ["F7-1", "medium", "open"],
      ["F7-2", "hardening", "open"],
      ["F7-3", "medium", "open"],
      ["F7-4", "critical", "fixed"],
      ["F7-10", "high", "fixed"],
    ];
    for (const [id, severity, status] of expected) {
      const lines = r.stdout.split("\n").filter((l) => new RegExp(`\\b${id}\\b`).test(l));
      expect(lines, id).toHaveLength(1);
      expect(lines[0]).toMatch(new RegExp(`\\b${severity}\\b.*\\b${status}\\b`));
      expect(lines[0]).not.toMatch(status === "open" ? /\bfixed\b/ : /\bopen\b/);
    }
  });

  it.each(["high", "critical"])("passes an open %s that the maintainer approved carrying", (s) => {
    const r = check({ ...review(hidden("F7-1", s)), carried: [{ id: "F7-1", ...APPROVAL }] });
    expect(r.status, r.all).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`F7-1\\b.*${s}.*open`));
  });

  it("keeps an approval in the record after its finding is fixed", () => {
    const block = { ...review(fixed("F7-1", "high", 8)), carried: [{ id: "F7-1", ...APPROVAL }] };
    expect(check(block).status).toBe(0);
  });

  it("ignores zero padding in the sprint's number", () => {
    const root = project({
      "sprint-07.md": sprintText(7, review()),
      "sprint-8.md": sprintText(8, review(hidden("F8-1", "high"))),
    });
    for (const arg of ["sprint-7", "sprint-07", "sprint-007"])
      expect(checkIn(root, arg).status, arg).toBe(0);
    refused(checkIn(root, "sprint-08"), /F8-1/);
  });
});

describe("S-044 AC3: an open high or critical finding needs the maintainer's approval", () => {
  it.each([
    ["high", true],
    ["high", false],
    ["critical", true],
    ["critical", false],
  ])("fails on an open %s (exploitable %s) and names it", (severity, exploitable) => {
    const r = check(review(open("F7-3", "low"), open("F7-4", severity, { exploitable })));
    refused(r, /F7-4/);
    expect(r.all).toMatch(/carried/);
  });

  it("fails when only another finding is carried", () => {
    const findings = [hidden("F7-1", "high"), hidden("F7-2", "critical")];
    const r = check({ ...review(...findings), carried: [{ id: "F7-1", ...APPROVAL }] });
    refused(r, /not carried[^\n]*F7-2/);
    expect(r.all).not.toMatch(/not carried[^\n]*F7-1/);
  });

  const carried: Array<[string, unknown]> = [
    ["no by", without(APPROVAL, "by")],
    ["an empty by", { ...APPROVAL, by: " " }],
    ["a by that names nobody", { ...APPROVAL, by: "-" }],
    ["no on", without(APPROVAL, "on")],
    ["an on that is no date", { ...APPROVAL, on: "yesterday" }],
    ["an on that is no real date", { ...APPROVAL, on: "2027-02-30" }],
    ["no in", without(APPROVAL, "in")],
    ["an http:// link", { ...APPROVAL, in: "http://example.org/msg/4711" }],
    ["an in that is no link", { ...APPROVAL, in: "a card" }],
    ["an unknown key", { ...APPROVAL, note: "why" }],
  ];
  it.each(carried)("fails on an approval with %s", (_what, approval) => {
    const entry = { id: "F7-1", ...(approval as Entry) };
    refused(check({ ...review(hidden("F7-1", "high")), carried: [entry] }), /F7-1|carried/);
  });

  it("fails on carried entries that name no finding, repeat one, or are not a list of mappings", () => {
    const block = review(hidden("F7-1", "high"));
    const entry = { id: "F7-1", ...APPROVAL };
    refused(check({ ...block, carried: [entry, { id: "F7-9", ...APPROVAL }] }), /carried/);
    refused(check({ ...block, carried: [entry, { ...entry }] }), /F7-1.*twice/);
    refused(check({ ...block, carried: [APPROVAL] }), /carried/);
    refused(check({ ...block, carried: ["F7-1"] }), /carried/);
    refused(check({ ...block, carried: entry }), /carried/);
  });
});

describe("S-044 AC3: an open finding that must stay private has no details", () => {
  const cases = [
    hidden("F7-1", "hardening"),
    hidden("F7-1", "low"),
    hidden("F7-1", "medium"),
    open("F7-1", "high"),
    hidden("F7-1", "critical"),
  ];
  for (const finding of cases)
    for (const key of ["title", "surface", "issue"] as const)
      it(`fails on ${finding.severity}, exploitable ${finding.exploitable}, with ${key}`, () => {
        const block = {
          ...review({ ...finding, [key]: DETAILS[key] }),
          carried: [{ id: "F7-1", ...APPROVAL }],
        };
        const r = check(block);
        refused(r, new RegExp(`F7-1.*private.*${key}`));
        expect(r.all).not.toContain(DETAILS.title);
      });
});

describe("S-044 AC3: a block that does not have the format fails", () => {
  it("fails on a file with no block, and names it", () => {
    refused(check(), /security_review/);
  });

  const findings: Array<[string, unknown, RegExp]> = [
    ["an unknown key", open("F7-1", "low", { reproduction: "x" }), /reproduction/],
    ["an unknown key on a fixed one", fixed("F7-1", "low", 7, { reproduction: "x" }), /reprod/],
    ["an unknown severity", open("F7-1", "severe"), /F7-1.*severity/],
    ["a severity in another case", open("F7-1", "Low"), /F7-1.*severity/],
    ["no severity", without(open("F7-1"), "severity"), /F7-1.*severity/],
    ["an unknown status", { ...open("F7-1"), status: "closed" }, /F7-1.*status/],
    ["no status", without(open("F7-1"), "status"), /F7-1.*status/],
    ["no exploitable", without(open("F7-1"), "exploitable"), /F7-1.*exploitable/],
    ["an exploitable that is text", { ...open("F7-1"), exploitable: "no" }, /F7-1.*exploitable/],
    ["no id", without(open("F7-1"), "id"), /id/],
    ["an id of another form", open("P-001"), /id/],
    ["an id of another sprint", open("F6-1"), /id/],
    ["an id numbered 0", open("F7-0"), /id/],
    ["an unknown surface", open("F7-1", "low", { ...DETAILS, surface: "docs" }), /surface/],
    ["an issue that is no number", open("F7-1", "low", { ...DETAILS, issue: "#3" }), /issue/],
    ["a title that is no text", open("F7-1", "low", { ...DETAILS, title: [] }), /title/],
    ["a finding that is text", "F7-1", /Finding 1/],
    ["a fixed one with no fixed_in", without(fixed("F7-1", "low", 7), "fixed_in"), /fixed_in/],
    [
      "a fixed one with an issue's link",
      fixed("F7-1", "low", 7, { fixed_in: PULL.replace("pull", "issues") }),
      /fixed_in/,
    ],
    [
      "a fixed one with another host",
      fixed("F7-1", "low", 7, { fixed_in: PULL.replace("github.com", "example.org") }),
      /fixed_in/,
    ],
    [
      "a fixed one with an http link",
      fixed("F7-1", "low", 7, { fixed_in: PULL.replace("https", "http") }),
      /fixed_in/,
    ],
    [
      "a fixed one with no fixed_sprint",
      without(fixed("F7-1", "low", 7), "fixed_sprint"),
      /fixed_sprint/,
    ],
    [
      "a fixed_sprint that is text",
      { ...fixed("F7-1", "low", 7), fixed_sprint: "sprint-7" },
      /fixed_sprint/,
    ],
    ["a fixed_sprint before the finding's", fixed("F7-1", "low", 6), /fixed_sprint/],
    ["an open one with fixed_in", open("F7-1", "low", { fixed_in: PULL }), /fixed_in/],
    ["an open one with fixed_sprint", open("F7-1", "low", { fixed_sprint: 7 }), /fixed_sprint/],
  ];
  it.each(findings)("fails on %s", (_what, finding, naming) => {
    refused(check(review(finding)), naming);
    // Also when it is not the first one.
    refused(check(review(open("F7-8"), finding)), /./);
  });

  it("fails on an id listed twice", () => {
    refused(check(review(open("F7-1"), open("F7-2"), open("F7-1", "medium"))), /F7-1.*twice/);
  });

  const blocks: Array<[string, Block | string]> = [
    ["no range", { findings: [] }],
    ["a range of branches", { range: "v0.1.0..main", findings: [] }],
    ["a range of one commit", { range: "ecb6e55", findings: [] }],
    ["no findings", { range: RANGE }],
    ["findings that are a mapping", { range: RANGE, findings: open("F7-1") }],
    ["an unknown key", { ...review(), approved: true }],
    ["a carried that is null", { ...review(), carried: null }],
    ["a block that is a list", "security_review: []\n"],
    ["a block that is empty", "security_review:\n"],
    [
      "a comment beside a finding",
      `security_review:\n  range: ${RANGE}\n  findings: [] # a note\n`,
    ],
    [
      "a comment on its own line",
      `security_review:\n  range: ${RANGE}\n  # a note\n  findings: []\n`,
    ],
    ["YAML that does not parse", "security_review: {\n"],
    ["a block written twice", `security_review: { range: ${RANGE}, findings: [] }\n`.repeat(2)],
  ];
  it.each(blocks)("fails on %s", (_what, block) => {
    refused(check(block), /security_review/);
  });
});

describe("S-044 AC3: a sprint file that cannot be trusted or found fails", () => {
  it("fails on an argument that is no sprint id, and on a sprint with no file", () => {
    const root = project({ "sprint-07.md": sprintText(7, review()) });
    for (const arg of ["7", "sprint", "sprint-7.md", "../sprints/sprint-7"])
      refused(checkIn(root, arg), /sprint-7/);
    refused(checkIn(root, "sprint-9"), /sprint-9/);
    refused(checkIn(temp()), /\.sprint/);
  });

  it("fails on two files for one sprint", () => {
    const text = sprintText(7, review());
    refused(checkIn(project({ "sprint-7.md": text, "sprint-07.md": text })), /sprint-07\.md/);
  });

  it("fails on a file with no front matter", () => {
    refused(checkIn(project({ "sprint-07.md": "## Review\n" })), /front matter/);
  });

  it("fails on a link, a hard link, a folder or a FIFO in the file's place, without hanging", () => {
    const root = project({ "other.md": sprintText(7, review()) });
    const folder = join(root, ".sprint", "sprints");
    const file = join(folder, "sprint-07.md");
    symlinkSync("other.md", file);
    refused(checkIn(root), /sprint-07\.md/);
    rmSync(file);
    linkSync(join(folder, "other.md"), file);
    refused(checkIn(root), /sprint-07\.md/);
    rmSync(file);
    mkdirSync(file);
    refused(checkIn(root), /sprint-07\.md/);
    rmSync(file, { recursive: true });
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    refused(checkIn(root), /sprint-07\.md/);
  });

  it("fails when the folder of the sprints is a link", () => {
    const root = project({ "sprint-07.md": sprintText(7, review()) });
    const folder = join(root, ".sprint", "sprints");
    renameSync(folder, join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), folder);
    refused(checkIn(root), /sprints/);
  });
});

describe("S-044 AC3: text from the file is printed through printable", () => {
  it("breaks control characters and workflow commands in an unknown key", () => {
    const r = check(review(open("F7-1", "low", { "x\n::error::y\u001b[2J##[group]z": 1 })));
    refused(r, /F7-1/);
    expect(r.all).toContain("error");
    expect(r.all).not.toMatch(/::|##\[/);
    expect(r.all).not.toContain("\u001b");
  });
});

// ---------------------------------------------------------------------------------------------
// AC4: spl report
// ---------------------------------------------------------------------------------------------

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function committed(files: Record<string, string>): string {
  const root = project(files);
  for (const args of [
    ["init", "-q", "--template=", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "a project"],
  ])
    expect(spawnSync("git", args, { cwd: root, env: GIT_ENV }).status, args[0]).toBe(0);
  return root;
}

const report = (root: string, sprint: string, format = "md") =>
  spl("report", sprint, "--format", format, "--dir", root);

/** The rows of the Security findings table, by severity. */
function table(r: Run): Record<string, string[]> {
  const after = r.stdout.split("\n## Security findings\n");
  expect(after, r.all).toHaveLength(2);
  const lines = (after[1] ?? "").split("\n## ")[0]?.split("\n") ?? [];
  const cells = lines
    .filter((l) => l.startsWith("|"))
    .map((l) => l.slice(1, -1).split("|"))
    .map((row) => row.map((c) => c.trim()));
  return Object.fromEntries(cells.slice(2).map(([severity = "", ...counts]) => [severity, counts]));
}

// Sprint 6 found six, sprint 7 five; sprint 5's file has no block. Per severity, each count differs.
const SPRINTS = {
  "sprint-05.md": sprintText(5),
  "sprint-06.md": sprintText(
    6,
    review(
      fixed("F6-1", "critical", 6),
      fixed("F6-2", "high", 7),
      fixed("F6-3", "high", 7),
      hidden("F6-4", "medium"),
      open("F6-5", "low"),
      fixed("F6-6", "hardening", 8),
    ),
  ),
  "sprint-07.md": sprintText(
    7,
    review(
      hidden("F7-1", "high"),
      fixed("F7-2", "medium", 7),
      hidden("F7-3", "medium"),
      hidden("F7-4", "medium"),
      open("F7-5", "low", { title: "A title of the seventh", surface: "ci", issue: 300 }),
    ),
  ),
};

describe("S-044 AC4: spl report counts the security findings", () => {
  it("shows per severity those recorded at N's review, fixed in N, and still open", () => {
    const r = report(committed(SPRINTS), "sprint-7");
    expect(r.status, r.all).toBe(0);
    expect(table(r)).toEqual({
      critical: ["0", "0", "0"],
      high: ["1", "2", "1"],
      medium: ["3", "1", "3"],
      low: ["1", "0", "2"],
      hardening: ["0", "0", "0"],
    });
    expect(r.stdout).not.toContain("A title of the seventh");
  });

  it("counts for the sprint it is asked about, whichever sprint found them", () => {
    const root = committed({ ...SPRINTS, "sprint-08.md": sprintText(8) });
    const sixth = table(report(root, "sprint-06"));
    expect(sixth.critical).toEqual(["1", "1", "0"]);
    expect(sixth.high).toEqual(["2", "0", "1"]);
    // Sprint 8 has no review yet: no data, which is not zero.
    const eighth = table(report(root, "sprint-08"));
    expect(eighth.hardening).toEqual(["no data", "1", "0"]);
    expect(eighth.high).toEqual(["no data", "0", "1"]);
  });

  it("lists the severities from the worst to the least, and shows the table in text too", () => {
    const root = committed(SPRINTS);
    expect(Object.keys(table(report(root, "sprint-7")))).toEqual(SEVERITIES);
    const text = report(root, "sprint-7", "text").stdout;
    expect(text).toMatch(/^Security findings$/m);
    expect(text).toMatch(/^medium\s+3\s+1\s+3$/m);
  });

  it("shows the table for a review that found nothing", () => {
    const rows = table(report(committed({ "sprint-07.md": sprintText(7, review()) }), "sprint-7"));
    expect(Object.values(rows)).toEqual(SEVERITIES.map(() => ["0", "0", "0"]));
  });

  it("shows no such section when no sprint file has a block", () => {
    const root = committed({ "sprint-05.md": sprintText(5), "sprint-07.md": sprintText(7) });
    for (const format of ["md", "text"]) {
      const r = report(root, "sprint-7", format);
      expect(r.status, r.all).toBe(0);
      expect(r.stdout).toContain("Sprint report: sprint-07");
      expect(r.stdout).not.toMatch(/security/i);
    }
  });

  it("names a sprint file whose block cannot be read, and counts the others", () => {
    const broken = { ...SPRINTS, "sprint-06.md": sprintText(6, review(open("F6-1", "severe"))) };
    const r = report(committed(broken), "sprint-7");
    expect(r.status, r.all).toBe(1);
    expect(r.stderr).toMatch(/sprint-06\.md.*security_review/);
    expect(table(r).medium).toEqual(["3", "1", "2"]);
  });
});
