// Acceptance tests for S-041: the checks a person must do on a story, as data in its front matter.
// Locked oracle: do not edit while S-041 is in progress.
//
// Every project is written to a temp dir, and `spl` runs from dist/cli.js. The tests rest on exit
// codes, file bytes, and which story, field, key, risk or kind an output line names, never on the
// wording of a message, except where a criterion fixes it ("ADR 11 point 2").
//
// AC1. `spl validate` accepts `human_checks`, `evidence` and `touches`, alone and together, and
//      refuses each bad value with one line that names the story's file and the field.
// AC2. The rule is read from the project's own workflow.yaml: two different rules give different
//      answers for the same stories, so an answer fixed in the code fails.
// AC3. A rule that cannot be understood stops `spl check dor` and `spl move`, on a story that
//      would be ready under any rule.
// AC4. This repository's two workflow files and the sample story, and a project from `spl init`.
// AC5. The text of the refine skill and of the refiner agent.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const KINDS = ["usage", "security", "legal", "release"];
const RISKS = ["low", "medium", "high"];
const CHECK = "The list shows the newest entry first";
const OTHER = "The page opens on a phone";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s041-"));
  dirs.push(dir);
  return dir;
}

type Fields = Record<string, unknown>;

function storyText(id: string, fields: Fields): string {
  const front: Fields = {
    id,
    title: "A thing",
    epic: "E1",
    status: "backlog",
    risk: "low",
    sprint: 1,
    depends_on: [],
    scope: { include: ["src/**"] },
    ...fields,
  };
  // JSON values are YAML values, so any value can be written on one line.
  const lines = Object.entries(front)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n`;
}

const WORKFLOW = `version: 1
states: [{ id: backlog }, { id: refined }, { id: specified }]
transitions:
  - { from: backlog, to: refined, gates: [dor] }
  - { from: refined, to: specified, gates: [] }
gates:
  dor: { description: Ready. }
`;

/** A project with one epic, the given stories, and WORKFLOW plus `rule` as its human_checks key. */
function project(stories: Record<string, Fields>, rule?: unknown): string {
  const dir = tempDir();
  const sprint = join(dir, ".sprint");
  mkdirSync(join(sprint, "stories"), { recursive: true });
  mkdirSync(join(sprint, "epics"));
  writeFileSync(join(sprint, "epics", "E1.md"), "---\nid: E1\ntitle: An epic\nstories: []\n---\n");
  const key = rule === undefined ? "" : `human_checks: ${JSON.stringify(rule)}\n`;
  writeFileSync(join(sprint, "workflow.yaml"), WORKFLOW + key);
  for (const [id, fields] of Object.entries(stories)) {
    writeFileSync(join(sprint, "stories", `${id}.md`), storyText(id, fields));
  }
  return dir;
}

const storyFile = (dir: string, id: string) =>
  readFileSync(join(dir, ".sprint", "stories", `${id}.md`), "utf8");

/** Runs spl on `dir`; the temp dir's name is masked, so that it cannot hold an expected word. */
function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args, "--dir", dir], {
    encoding: "utf8",
  });
  const out = `${r.stdout}${r.stderr}`.split(basename(dir)).join("<dir>");
  const lines = out.split(/\r?\n/).map((line) => line.trim());
  return { code: r.status, out, lines };
}

const word = (text: string) => new RegExp(`(?<![\\w-])${text}(?![\\w-])`);

describe("S-041 AC1: spl validate reads the three fields", () => {
  it.each<[string, Fields]>([
    ["none of the fields", {}],
    ["one check alone", { human_checks: [CHECK] }],
    ["two checks", { human_checks: [CHECK, OTHER] }],
    ["a check that is not in English", { human_checks: ["La página abre en un móvil"] }],
    ["empty lists", { human_checks: [], touches: [], evidence: "none" }],
    ["optional evidence with no check", { evidence: "optional" }],
    ["required evidence with a check", { evidence: "required", human_checks: [CHECK] }],
    ["no evidence with a check", { evidence: "none", human_checks: [CHECK] }],
    ["optional evidence with a check", { evidence: "optional", human_checks: [CHECK] }],
    ...KINDS.map((kind): [string, Fields] => [`the kind ${kind}`, { touches: [kind] }]),
    ["every kind", { touches: KINDS }],
  ])("accepts %s", (_, fields) => {
    const r = spl(project({ "S-201": fields }), "validate");
    expect(r.code, r.out).toBe(0);
  });

  it.each<[string, string, Fields]>([
    ["an empty check", "human_checks", { human_checks: [""] }],
    ["an empty check after a good one", "human_checks", { human_checks: [CHECK, ""] }],
    ["a check of spaces", "human_checks", { human_checks: ["   ", CHECK] }],
    ["a check of a tab and a line break", "human_checks", { human_checks: ["\t\n"] }],
    ["a check given twice", "human_checks", { human_checks: [CHECK, CHECK] }],
    ["a check given twice, apart", "human_checks", { human_checks: [CHECK, OTHER, CHECK] }],
    ["a check given twice, spaced", "human_checks", { human_checks: [CHECK, ` ${CHECK} `] }],
    ["checks that are not a list", "human_checks", { human_checks: CHECK }],
    ["a check that is not text", "human_checks", { human_checks: [7] }],
    ["unknown evidence", "evidence", { evidence: "always", human_checks: [CHECK] }],
    ["evidence in capitals", "evidence", { evidence: "Required", human_checks: [CHECK] }],
    ["evidence that is not text", "evidence", { evidence: true, human_checks: [CHECK] }],
    ["an unknown kind", "touches", { touches: ["design"] }],
    ["an unknown kind after a good one", "touches", { touches: ["legal", "design"] }],
    ["kinds that are not a list", "touches", { touches: "legal" }],
    ["required evidence and no checks field", "evidence", { evidence: "required" }],
    ["required evidence and no check", "evidence", { evidence: "required", human_checks: [] }],
  ])("refuses %s, and names the story and %s", (_, field, fields) => {
    const dir = project({ "S-201": { human_checks: [OTHER] }, "S-202": fields, "S-203": {} });
    const r = spl(dir, "validate");
    expect(r.code, r.out).toBe(1);
    expect(r.lines.filter((l) => word("S-202").test(l) && word(field).test(l))).toHaveLength(1);
    expect(r.out).not.toMatch(/S-201|S-203/);
  });

  it("still refuses a field that does not exist", () => {
    const r = spl(project({ "S-201": { human_check: [CHECK] } }), "validate");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/human_check\b/);
  });
});

const ALL = { required_for: { risk: ["high"], touches: KINDS } };
const FEW = { required_for: { risk: ["low", "medium"], touches: ["legal"] } };
const NONE = { required_for: { risk: [], touches: [] } };

/** The lines that name the rule, without the `✗` or `✓` head line. */
const ruleLines = (lines: string[]) => lines.filter((l) => /ADR 11 point 2/.test(l));

describe("S-041 AC2: the Definition of Ready asks for a human check", () => {
  it.each<[string, unknown, Fields, string[]]>([
    ["risk high", ALL, { risk: "high" }, ["high"]],
    ["risk high and an empty list", ALL, { risk: "high", human_checks: [], touches: [] }, ["high"]],
    ...KINDS.map((k): [string, unknown, Fields, string[]] => [k, ALL, { touches: [k] }, [k]]),
    ["risk medium by another rule", FEW, { risk: "medium" }, ["medium"]],
    ["risk low by another rule", FEW, { risk: "low" }, ["low"]],
    ["a kind among others", FEW, { risk: "high", touches: ["usage", "legal"] }, ["legal"]],
    ["a risk and a kind", ALL, { risk: "high", touches: ["release"] }, ["high", "release"]],
  ])("refuses a story with no check: %s", (_, rule, fields, named) => {
    const dir = project({ "S-201": fields }, rule);
    const before = storyFile(dir, "S-201");
    const runs = [
      spl(dir, "check", "dor", "S-201"),
      spl(dir, "move", "S-201", "refined"),
      spl(dir, "move", "S-201", "refined", "--confirm", "dor"),
    ];
    for (const r of runs) {
      expect(r.code, r.out).toBe(1);
      const text = ruleLines(r.lines).join("\n");
      expect(text, r.out).not.toBe("");
      // What triggered the rule is named, and no other risk or kind is.
      expect([...RISKS, ...KINDS].filter((name) => word(name).test(text)).sort()).toEqual(
        [...named].sort(),
      );
    }
    expect(storyFile(dir, "S-201")).toBe(before);
  });

  it.each<[string, unknown, Fields]>([
    ["risk high with a check", ALL, { risk: "high", human_checks: [CHECK] }],
    ["every kind with a check", ALL, { touches: KINDS, human_checks: [CHECK, OTHER] }],
    ["risk medium outside the rule", ALL, { risk: "medium" }],
    ["risk low outside the rule", ALL, { risk: "low", touches: [], evidence: "optional" }],
    ["risk high outside another rule", FEW, { risk: "high" }],
    ["kinds outside another rule", FEW, { risk: "high", touches: ["usage", "security"] }],
    ["a rule that asks for nothing", NONE, { risk: "high", touches: KINDS }],
    ["no rule", undefined, { risk: "high", touches: KINDS }],
    ["no rule and none of the fields", undefined, { risk: "high" }],
  ])("accepts %s", (_, rule, fields) => {
    const dir = project({ "S-201": fields }, rule);
    const dor = spl(dir, "check", "dor", "S-201");
    expect(dor.code, dor.out).toBe(0);
    const moved = spl(dir, "move", "S-201", "refined");
    expect(moved.code, moved.out).toBe(0);
    expect(storyFile(dir, "S-201")).toMatch(/^status: "?refined"?$/m);
  });

  it("accepts a story in a project with no workflow.yaml, as before", () => {
    const dir = project({ "S-201": { risk: "high", touches: KINDS } });
    rmSync(join(dir, ".sprint", "workflow.yaml"));
    const r = spl(dir, "check", "dor", "S-201");
    expect(r.code, r.out).toBe(0);
  });

  it("lists the missing check next to the other missing items", () => {
    const dir = project({ "S-201": { risk: "high", scope: { include: [] } } }, ALL);
    const r = spl(dir, "check", "dor", "S-201");
    expect(r.code, r.out).toBe(1);
    expect(ruleLines(r.lines)).toHaveLength(1);
    expect(r.lines.some((l) => /scope\.include/.test(l) && !/ADR 11/.test(l))).toBe(true);
  });

  it.each<[string, Fields]>([
    ["a blank check", { human_checks: [" "] }],
    ["checks that are not a list", { human_checks: CHECK }],
  ])("does not count %s in a story that spl validate refuses", (_, fields) => {
    const dir = project({ "S-201": { risk: "high", ...fields } }, ALL);
    const r = spl(dir, "check", "dor", "S-201");
    expect(r.code, r.out).toBe(1);
    expect(ruleLines(r.lines)).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ["not a list", "legal"],
    ["an unknown kind", ["Legal"]],
  ])("is not ready while touches is %s, since its kinds are unknown", (_, touches) => {
    const dir = project({ "S-201": { touches } }, ALL);
    const r = spl(dir, "check", "dor", "S-201");
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/\btouches\b/);
  });
});

describe("S-041 AC3: a rule that cannot be understood", () => {
  const good = { risk: ["high"], touches: ["usage"] };
  it.each<[string, unknown, RegExp]>([
    ["an unknown risk", { required_for: { ...good, risk: ["urgent"] } }, /risk/],
    ["an unknown risk after a good one", { required_for: { ...good, risk: ["low", "x"] } }, /risk/],
    ["a risk that is not a list", { required_for: { ...good, risk: "high" } }, /risk/],
    ["a risk list with no value", { required_for: { ...good, risk: null } }, /risk/],
    ["no risk list", { required_for: { touches: ["usage"] } }, /risk/],
    ["an unknown kind", { required_for: { ...good, touches: ["design"] } }, /touches/],
    [
      "an unknown kind after a good one",
      { required_for: { ...good, touches: ["usage", "x"] } },
      /touches/,
    ],
    [
      "kinds that are not a list",
      { required_for: { ...good, touches: { usage: true } } },
      /touches/,
    ],
    ["no list of kinds", { required_for: { risk: ["high"] } }, /touches/],
    ["a list that does not exist", { required_for: { ...good, kinds: [] } }, /kinds/],
    ["no lists at all", { required_for: null }, /required_for/],
    ["a list in the place of the two", { required_for: ["high"] }, /required_for/],
    ["a misspelled required_for", { require_for: good }, /required_for/],
  ])("stops spl check dor and spl move on %s", (_, rule, key) => {
    // Ready under any rule: low risk, no kind, and a check.
    const dir = project({ "S-201": { human_checks: [CHECK], touches: [] } }, rule);
    const before = storyFile(dir, "S-201");
    for (const args of [
      ["check", "dor", "S-201"],
      ["move", "S-201", "refined"],
    ]) {
      const r = spl(dir, ...args);
      expect(r.code, r.out).toBe(1);
      const named = r.lines.filter((l) => /\bhuman_checks\b/.test(l) && key.test(l));
      expect(named, r.out).not.toEqual([]);
    }
    expect(storyFile(dir, "S-201")).toBe(before);
  });
});

describe("S-041 AC4: this repository and new projects have the rule", () => {
  const OURS = ".sprint/workflow.yaml";
  const TEMPLATE = "templates/sprint/workflow.yaml";
  const SAMPLE = "templates/sprint/stories/S-001.md";
  const front = (text: string) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";

  it("holds the rule in both workflow files, which are the same bytes", () => {
    expect(readFileSync(TEMPLATE).equals(readFileSync(OURS))).toBe(true);
    const { human_checks: rule } = parse(readFileSync(OURS, "utf8")) as { human_checks?: unknown };
    expect(rule).toEqual(ALL);
  });

  it("shows the three fields in the sample story, with a comment on how to write a check", () => {
    const text = front(readFileSync(SAMPLE, "utf8"));
    const data = parse(text) as Fields;
    expect(Object.keys(data)).toEqual(
      expect.arrayContaining(["human_checks", "evidence", "touches"]),
    );
    const comments = text
      .split("\n")
      .filter((l) => /#.*\bcheck\b.*\bsentence\b.*\btick\b/i.test(l));
    expect(comments).toHaveLength(1);
  });

  it("gives a new project the fields and the rule, and the project is valid", () => {
    const dir = tempDir();
    const init = spl(dir, "init");
    expect(init.code, init.out).toBe(0);
    const valid = spl(dir, "validate");
    expect(valid.code, valid.out).toBe(0);
    const file = join(dir, ".sprint", "stories", "S-001.md");
    const text = readFileSync(file, "utf8");
    expect(Object.keys(parse(front(text)) as Fields)).toContain("human_checks");
    const risky = text.replace(/^risk: .*$/m, "risk: high");
    expect(risky).not.toBe(text);
    writeFileSync(file, risky);
    const dor = spl(dir, "check", "dor", "S-001");
    expect(dor.code, dor.out).toBe(1);
    expect(ruleLines(dor.lines).join("\n")).toMatch(word("high"));
  });
});

describe("S-041 AC5: refinement sets the fields", () => {
  it.each(["plugin/skills/refine/SKILL.md", "plugin/agents/refiner.md"])("%s", (file) => {
    const text = readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
    const lines = text.split("\n");
    /** Some line holds every pattern, so that the words belong to one instruction. */
    const together = (...patterns: RegExp[]) =>
      expect(lines.filter((l) => patterns.every((p) => p.test(l)))).not.toEqual([]);
    expect(text).toMatch(/ADR 11 point 2/);
    together(/\bset\b.*`touches`/i, ...KINDS.map((kind) => new RegExp(`\`${kind}\``)));
    together(
      /`human_checks\.required_for`/,
      /workflow\.yaml/,
      /\bat least one human check\b/,
      /\bobservable sentence\b/,
      /\btick\b/,
    );
    together(/\bset\b.*`evidence`/i, /`none`/, /`optional`/, /`required`/);
  });
});
