// Acceptance tests for S-056: a blocking rule for the clean-context review and a cap on its rounds.
// Locked oracle: do not edit while S-056 is in progress.
//
// Every project is written to a temp dir with its own workflow.yaml, and `spl` runs from
// dist/cli.js with git isolated from the machine's settings. The tests rest on exit codes, file
// bytes, the story's status and which keys, numbers, ids and options the output names. Wording is
// pinned only where a criterion fixes it: the reviewer's lists and classes, "a person decides",
// ADR 10, `review.max_rounds`.
//
// AC1. The text of plugin/agents/reviewer.md, checked by a function that also has to report each
//      of a list of wrong versions of that text.
// AC2. The rework move, with caps that are not this repository's. The cap is compared with the
//      round's number: neither how many lines there are nor their order counts.
// AC3. The line that `spl ledger add-review` appends, and what it refuses.
// AC4. This repository's two workflow files and the verify skill.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const SHA = "3f2a9c41d07be5586a1c9e02f4d7b8830e6c5a19";
const SHA_2 = "b81d4e0f92c7a3650fe1d2c4958b7a6c3d0e1f24";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: ENV });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

function write(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const storyText = (id: string, status: string) =>
  [
    "---",
    `id: ${id}`,
    'title: "A thing"',
    "epic: E1",
    `status: ${status}`,
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    'scope: { include: ["src/**"] }',
    "---",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a, When b, Then c.",
    "",
  ].join("\n");

/** A workflow whose rework move has the gate, with `review` as the text of its review key. */
const workflow = (review?: string) =>
  `version: 1
states: [{ id: backlog }, { id: in_progress }, { id: verified }, { id: in_review }, { id: merged }]
transitions:
  - { from: backlog, to: in_progress, gates: [dor] }
  - { from: in_progress, to: verified, gates: [] }
  - { from: verified, to: in_review, gates: [] }
  - { from: in_review, to: in_progress, gates: [review_cap] }
  - { from: in_review, to: merged, gates: [] }
gates:
  dor: { description: Ready. }
  review_cap: { description: The cap. }
${review === undefined ? "" : `review: ${review}\n`}`;

const capped = (n: number) => workflow(`{ max_rounds: ${n} }`);

const LEDGER = ".sprint/ledger.jsonl";

interface Round {
  story?: string;
  round: number;
  blocking: number;
  followUp?: number;
  stage?: "pr" | "oracle";
  reviewer?: string;
}

const roundLine = (r: Round) =>
  JSON.stringify({
    kind: "review_round",
    story: r.story ?? "S-201",
    round: r.round,
    stage: r.stage ?? "pr",
    reviewer: r.reviewer ?? "clean-context",
    commit: SHA,
    blocking: r.blocking,
    follow_up: r.followUp ?? 0,
    at: "2026-12-20T10:00:00.000Z",
  });

/** S-201 in_review, S-202 in_review, S-203 in_progress and S-204 in backlog. */
function project(workflowText: string, rounds?: Round[]): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s056-"));
  dirs.push(dir);
  write(dir, {
    ".sprint/workflow.yaml": workflowText,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: An epic\nstories: []\n---\n",
    ".sprint/stories/S-201.md": storyText("S-201", "in_review"),
    ".sprint/stories/S-202.md": storyText("S-202", "in_review"),
    ".sprint/stories/S-203.md": storyText("S-203", "in_progress"),
    ".sprint/stories/S-204.md": storyText("S-204", "backlog"),
  });
  if (rounds) write(dir, { [LEDGER]: rounds.map((r) => `${roundLine(r)}\n`).join("") });
  return dir;
}

const statusOf = (dir: string, id: string) =>
  /^status: (\S+)$/m.exec(readFileSync(join(dir, ".sprint/stories", `${id}.md`), "utf8"))?.[1];

function expectRefused(dir: string, cap: number, id = "S-201"): void {
  const r = spl(dir, "move", id, "in_progress");
  expect(r.status, r.out).toBe(1);
  expect(statusOf(dir, id)).toBe("in_review");
  expect(r.out).toContain("review_cap");
  expect(r.out).toMatch(new RegExp(`cap\\D*\\b${cap}\\b`));
  expect(r.out).toMatch(/person decides/i);
  expect(r.out).toMatch(/ADR 0*10\b/);
}

function expectMoved(dir: string, id = "S-201"): string {
  const r = spl(dir, "move", id, "in_progress");
  expect(r.status, r.out).toBe(0);
  expect(statusOf(dir, id)).toBe("in_progress");
  return r.out;
}

/* ---------------------------------------------------------------- AC1 */

interface Section {
  heading: string;
  prose: string[];
  fenced: string[];
}

function sections(markdown: string): Section[] {
  const out: Section[] = [{ heading: "", prose: [], fenced: [] }];
  let fence = false;
  for (const line of markdown.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n")) {
    if (/^\s*```/.test(line)) {
      fence = !fence;
      continue;
    }
    const heading = fence ? undefined : /^## (.+?)\s*$/.exec(line)?.[1];
    if (heading !== undefined) out.push({ heading, prose: [], fenced: [] });
    else out.at(-1)?.[fence ? "fenced" : "prose"].push(line);
  }
  return out;
}

/** The items under `label` in the output format, up to the next line that is not an item. */
function items(fenced: string[], label: string): string[] | undefined {
  const at = fenced.indexOf(label);
  if (at < 0) return undefined;
  const rest = fenced.slice(at + 1);
  const end = rest.findIndex((l) => !l.startsWith("- "));
  return end < 0 ? rest : rest.slice(0, end);
}

/** What the reviewer's definition lacks of AC1; empty when it holds. */
function missing(markdown: string): string[] {
  const out: string[] = [];
  const all = sections(markdown);
  const main = all.map((s) => s.heading).filter((h) => /^(Inputs|Output|Stop when)$/.test(h));
  if (main.join() !== "Inputs,Output,Stop when") out.push("sections");

  const prose = all.flatMap((s) => s.prose);
  const classItem = (name: string) => prose.find((l) => l.startsWith(`- \`${name}\``)) ?? "";
  if (!prose.some((l) => /\bblocking only (when|if)\b/i.test(l))) out.push("only");
  if (!/acceptance criterion/i.test(classItem("AC<n>"))) out.push("criterion");
  if (!/mutant.*surviv|surviv.*mutant/i.test(classItem("AC<n>"))) out.push("mutant");
  if (!/security boundary.*\bstory\b.*\bADR 0*12\b/i.test(classItem("boundary")))
    out.push("boundary");
  if (!classItem("rule").includes("`.sprint/workflow.yaml`")) out.push("rule");
  if (!prose.some((l) => /\bevery other finding\b[^.]*\bfollow-up\b/i.test(l))) out.push("other");

  const fenced = all.find((s) => s.heading === "Output")?.fenced ?? [];
  const blocking = items(fenced, "Blocking:") ?? [];
  const named = (l: string) => ["AC<n>", "boundary", "rule"].every((c) => l.includes(c));
  if (blocking.length === 0 || !blocking.every(named)) out.push("Blocking:");
  if ((items(fenced, "Follow-up:") ?? []).length === 0) out.push("Follow-up:");
  if (fenced.some((l) => /^non-blocking/i.test(l))) out.push("a third list");
  return out;
}

describe("S-056 AC1: the reviewer blocks only on a criterion, a boundary or a rule", () => {
  const text = readFileSync("plugin/agents/reviewer.md", "utf8");
  const line = (start: string) => text.split("\n").find((l) => l.startsWith(start)) ?? "(none)";

  it("finds nothing missing in plugin/agents/reviewer.md", () => {
    expect(missing(text)).toEqual([]);
  });

  const wrong: Array<[string, string, string]> = [
    ["criterion", line("- `AC<n>`"), ""],
    ["boundary", line("- `boundary`"), "- `boundary`: any security concern."],
    ["rule", line("- `rule`"), "- `rule`: a rule of good code."],
    ["other", line("Every other finding"), "Use your judgement for every other finding."],
    ["Blocking:", line("- <AC<n>"), "- <file>:<line> <problem>"],
    ["Follow-up:", "\nFollow-up:\n", "\nNotes:\n"],
    ["sections", "## Stop when", "## When to stop"],
  ];
  it.each(wrong)("reports a version whose %s is wrong", (what, from, to) => {
    expect(text).toContain(from);
    expect(missing(text.replace(from, to))).toContain(what);
  });
});

/* ---------------------------------------------------------------- AC2 */

describe("S-056 AC2: the rework move at the cap", () => {
  const atCap: Array<[string, number, Round[]]> = [
    ["the round at the cap blocks", 2, [{ round: 2, blocking: 1 }]],
    ["a later round blocks", 4, [{ round: 7, blocking: 3 }]],
    ["the first round blocks and the cap is 1", 1, [{ round: 1, blocking: 1 }]],
    [
      "one of the round's reviewers blocks, written first",
      2,
      [
        { round: 2, blocking: 1, reviewer: "security" },
        { round: 2, blocking: 0, followUp: 2 },
      ],
    ],
    [
      "one of the round's reviewers blocks, written last",
      2,
      [
        { round: 2, blocking: 0, followUp: 2 },
        { round: 2, blocking: 1, reviewer: "security" },
      ],
    ],
    [
      "the round at the cap blocked and a later one did not",
      5,
      [
        { round: 5, blocking: 2 },
        { round: 6, blocking: 0 },
      ],
    ],
    ["the numbers have two digits", 10, [{ round: 11, blocking: 1 }]],
  ];
  it.each(atCap)("is refused when %s", (_, cap, rounds) => {
    expectRefused(project(capped(cap), rounds), cap);
  });

  const below: Array<[string, string, Round[] | undefined]> = [
    ["there is no ledger", capped(1), undefined],
    ["no round was recorded", capped(1), []],
    [
      "every round is below the cap, however many lines there are",
      capped(3),
      [1, 1, 1, 2, 2, 2].map((round) => ({ round, blocking: 4 })),
    ],
    ["round 9 blocks and the cap is 10", capped(10), [{ round: 9, blocking: 1 }]],
    [
      "the round at the cap has follow-ups only",
      capped(2),
      [
        { round: 1, blocking: 3 },
        { round: 2, blocking: 0, followUp: 6 },
      ],
    ],
    ["another story reached it", capped(2), [{ story: "S-202", round: 2, blocking: 1 }]],
    ["the round is of the oracle stage", capped(2), [{ round: 5, blocking: 1, stage: "oracle" }]],
    ["there is no review key", workflow(), [{ round: 50, blocking: 9 }]],
  ];
  it.each(below)("passes when %s", (_, text, rounds) => {
    expectMoved(project(text, rounds));
  });

  it("keeps the stories apart and leaves every other move alone", () => {
    const dir = project(capped(2), [
      { story: "S-202", round: 2, blocking: 1 },
      { story: "S-203", round: 2, blocking: 1 },
    ]);
    expectRefused(dir, 2, "S-202");
    expectMoved(dir, "S-201");
    for (const [id, to] of [
      ["S-202", "merged"],
      ["S-203", "verified"],
      ["S-203", "in_review"],
    ] as const) {
      const r = spl(dir, "move", id, to);
      expect(r.status, r.out).toBe(0);
    }
  });

  it("refuses after the rounds that spl ledger add-review recorded", () => {
    const dir = project(capped(2));
    const add = (round: number, stage: string) =>
      expect(
        spl(
          dir,
          ...["ledger", "add-review", "--story", "S-201", "--reviewer", "security"],
          ...["--round", String(round), "--commit", SHA, "--blocking", "1", "--follow-up", "0"],
          ...["--stage", stage],
        ).status,
      ).toBe(0);
    add(1, "pr");
    add(2, "oracle");
    const story = readFileSync(join(dir, ".sprint/stories/S-201.md"));
    expectMoved(dir);
    writeFileSync(join(dir, ".sprint/stories/S-201.md"), story);
    add(2, "pr");
    expectRefused(dir, 2);
  });

  const record = (id: string, story: string, from: string, to: string) => ({
    [`.sprint/exceptions/${id}.md`]: [
      "---",
      `id: ${id}`,
      `story: ${story}`,
      "rule: status_transition",
      `case: { from: ${from}, to: ${to} }`,
      "approved_by: Rowan Vale",
      "approved_on: 2026-12-20",
      `approved_in: https://example.invalid/cards/${id}`,
      "---",
      "",
      "One more round is worth it here.",
      "",
    ].join("\n"),
  });

  /** A git project at the cap: `onMain` committed on main, `onBranch` on the story's branch. */
  function repo(onMain: Record<string, string>, onBranch: Record<string, string> = {}): string {
    const dir = project(capped(2), [{ round: 2, blocking: 1 }]);
    write(dir, onMain);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: base");
    git(dir, "checkout", "-q", "-b", "s-201-work");
    write(dir, onBranch);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", "chore: work");
    return dir;
  }

  it("passes with an approved exception on the default branch, and names it", () => {
    const dir = repo(record("X-041", "S-201", "in_review", "in_progress"));
    const out = expectMoved(dir);
    expect(out).toContain("X-041");
    expect(out).toContain("Rowan Vale");
  });

  it("is refused when the exception is not on the default branch or is for another case", () => {
    expectRefused(repo({}, record("X-042", "S-201", "in_review", "in_progress")), 2);
    expectRefused(repo(record("X-043", "S-202", "in_review", "in_progress")), 2);
    expectRefused(repo(record("X-044", "S-201", "in_review", "merged")), 2);
  });

  const invalid = [
    "{ max_rounds: 0 }",
    "{ max_rounds: -2 }",
    "{ max_rounds: 2.5 }",
    '{ max_rounds: "3" }',
    "{ max_rounds: three }",
    "{ max_rounds: true }",
    "{ max_rounds: null }",
    "{ max_rounds: [3] }",
    "{}",
  ];
  it.each(invalid)(
    "exits 1 and names the key with review: %s, and only that move does",
    (value) => {
      const dir = project(workflow(value), [{ round: 1, blocking: 0 }]);
      const good = project(capped(3), [{ round: 1, blocking: 0 }]);
      for (const args of [
        ["validate"],
        ["check", "dor", "S-204"],
        ["ledger", "check"],
        ["move", "S-202", "merged"],
        ["move", "S-203", "verified"],
        ["move", "S-204", "in_progress"],
      ]) {
        const [a, b] = [spl(dir, ...args), spl(good, ...args)];
        expect(a, args.join(" ")).toEqual(b);
        expect(a.status, a.out).toBe(0);
      }

      const r = spl(dir, "move", "S-201", "in_progress");
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain("review.max_rounds");
      expect(statusOf(dir, "S-201")).toBe("in_review");
    },
  );
});

/* ---------------------------------------------------------------- AC3 */

const ajv = Ajv2020 as unknown as { default?: typeof Ajv2020 };
const validate = new (ajv.default ?? Ajv2020)({ allowUnionTypes: true }).compile(
  JSON.parse(readFileSync("src/ledger/ledger.schema.json", "utf8")) as object,
);

type Options = Record<string, string | undefined>;

const GOOD: Options = {
  story: "S-201",
  round: "2",
  reviewer: "security",
  commit: SHA,
  blocking: "1",
  "follow-up": "4",
};

const addReview = (dir: string, options: Options) =>
  spl(
    dir,
    "ledger",
    "add-review",
    ...Object.entries(options).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v])),
  );

describe("S-056 AC3: spl ledger add-review", () => {
  const EARLIER = `${roundLine({ round: 1, blocking: 1 })}\n`;

  it("appends one line with the fields, the time and the pr stage by default", () => {
    const dir = project(capped(3));
    write(dir, { [LEDGER]: EARLIER });
    const before = Date.now();
    const first = addReview(dir, GOOD);
    expect(first.status, first.out).toBe(0);
    const second = addReview(dir, {
      story: "S-203",
      round: "11",
      reviewer: "clean-context",
      commit: SHA_2,
      blocking: "0",
      "follow-up": "0",
      stage: "oracle",
    });
    expect(second.status, second.out).toBe(0);
    const text = readFileSync(join(dir, LEDGER), "utf8");
    expect(text.startsWith(EARLIER)).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
    const added = text.slice(EARLIER.length).trimEnd().split("\n");
    const lines = added.map((l) => JSON.parse(l) as Record<string, unknown>);
    for (const line of lines) {
      const at = Date.parse(String(line.at));
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
      expect(validate(line), JSON.stringify(validate.errors)).toBe(true);
    }
    expect(lines).toEqual([
      {
        kind: "review_round",
        story: "S-201",
        round: 2,
        stage: "pr",
        reviewer: "security",
        commit: SHA,
        blocking: 1,
        follow_up: 4,
        at: lines[0]?.at,
      },
      {
        kind: "review_round",
        story: "S-203",
        round: 11,
        stage: "oracle",
        reviewer: "clean-context",
        commit: SHA_2,
        blocking: 0,
        follow_up: 0,
        at: lines[1]?.at,
      },
    ]);
    const check = spl(dir, "ledger", "check");
    expect(check.status, check.out).toBe(0);
    expect(check.out).toMatch(/\b3\b/);
  });

  it("takes --stage pr and --dir, and starts a ledger that is not there", () => {
    const dir = project(capped(3));
    const r = addReview(tmpdir(), { ...GOOD, stage: "pr", dir });
    expect(r.status, r.out).toBe(0);
    const text = readFileSync(join(dir, LEDGER), "utf8");
    expect(text.split("\n")).toHaveLength(2);
    expect(JSON.parse(text)).toMatchObject({ kind: "review_round", stage: "pr" });
  });

  const refused: Array<[string, Options]> = [
    ["an unknown story", { story: "S-999" }],
    ["something that is not a story id", { story: "201" }],
    ["round 0", { round: "0" }],
    ["a negative round", { round: "-1" }],
    ["a round with a fraction", { round: "1.5" }],
    ["a round that is a word", { round: "two" }],
    ["an empty round", { round: "" }],
    ["a short commit", { commit: SHA.slice(0, 7) }],
    ["a commit one character short", { commit: SHA.slice(1) }],
    ["a commit one character long", { commit: `${SHA}a` }],
    ["a commit that is not hexadecimal", { commit: `g${SHA.slice(1)}` }],
    ["a ref in place of a commit", { commit: "HEAD" }],
    ["an unknown stage", { stage: "merge" }],
    ["an empty stage", { stage: "" }],
    ["a negative blocking count", { blocking: "-1" }],
    ["a blocking count with a fraction", { blocking: "0.5" }],
    ["a blocking count that is a word", { blocking: "none" }],
    ["an empty blocking count", { blocking: "" }],
    ["a negative follow-up count", { "follow-up": "-3" }],
    ["a follow-up count with a fraction", { "follow-up": "2.1" }],
    ["a follow-up count with a unit", { "follow-up": "2x" }],
    ["a finding's text as the reviewer", { reviewer: "The cap is off by one in the gate" }],
    ...Object.keys(GOOD).map((k): [string, Options] => [`no --${k}`, { [k]: undefined }]),
  ];
  it.each(refused)("exits 1 for %s and writes nothing", (_, change) => {
    const dir = project(capped(3));
    const none = addReview(dir, { ...GOOD, ...change });
    expect(none.status, none.out).toBe(1);
    expect(existsSync(join(dir, LEDGER))).toBe(false);
    write(dir, { [LEDGER]: EARLIER });
    expect(addReview(dir, { ...GOOD, ...change }).status).toBe(1);
    expect(readFileSync(join(dir, LEDGER), "utf8")).toBe(EARLIER);
  });

  it("has a schema and a check that refuse a line of the kind with a wrong field", () => {
    const good = JSON.parse(EARLIER) as Record<string, unknown>;
    const dir = project(capped(3));
    for (const change of [
      { story: "S-1" },
      { round: 0 },
      { stage: "merge" },
      { commit: SHA.slice(1) },
      { blocking: -1 },
      { follow_up: "2" },
      { at: "today" },
      ...Object.keys(good)
        .filter((k) => k !== "kind")
        .map((k) => ({ [k]: undefined })),
    ]) {
      const line = JSON.parse(JSON.stringify({ ...good, ...change })) as object;
      expect(validate(line), JSON.stringify(line)).toBe(false);
      write(dir, { [LEDGER]: `${EARLIER}${JSON.stringify(line)}\n` });
      const r = spl(dir, "ledger", "check");
      expect(r.status, JSON.stringify(line)).toBe(1);
      expect(r.out).toContain("line 2");
    }
  });
});

/* ---------------------------------------------------------------- AC4 */

describe("S-056 AC4: this repository's workflow and the verify skill", () => {
  const own = readFileSync(".sprint/workflow.yaml", "utf8");

  it("holds the cap and the gate, the same in both files", () => {
    expect(readFileSync("templates/sprint/workflow.yaml", "utf8")).toBe(own);
    const data = parse(own) as {
      review: { max_rounds: number };
      gates: Record<string, unknown>;
      transitions: Array<{ from: string; to: string; gates: string[] }>;
    };
    expect(Number.isInteger(data.review.max_rounds)).toBe(true);
    expect(data.review.max_rounds).toBeGreaterThanOrEqual(1);
    expect(data.gates).toHaveProperty("review_cap");
    const guarded = data.transitions.filter((t) => t.gates.includes("review_cap"));
    expect(guarded.map((t) => [t.from, t.to])).toEqual([["in_review", "in_progress"]]);

    const max = data.review.max_rounds;
    expectRefused(project(own, [{ round: max, blocking: 1 }]), max);
    expectMoved(project(own, [{ round: max, blocking: 0 }]));
  });

  it("tells the writer to stop at the cap and that a person decides, as an exception", () => {
    const skill = readFileSync("plugin/skills/verify/SKILL.md", "utf8");
    const about = skill.split(/\n{2,}/).filter((p) => p.includes("review.max_rounds"));
    expect(about).toHaveLength(1);
    const [text = ""] = about;
    expect(text).toMatch(/`spl move \$0 in_progress`/);
    expect(text).toMatch(/\brefuses\b/);
    expect(text).toMatch(/\bstop\b/i);
    expect(text).toMatch(/person decides/i);
    expect(text).toMatch(/exception[^.]*\bADR 0*10\b/i);
  });
});
