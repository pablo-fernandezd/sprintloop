// Acceptance tests for S-042: a pull request carries its story's human checks, `spl check pr` asks
// for a person's ticks, links and label, and the ledger and the sprint report count the checks.
// Locked oracle: do not edit after the spec commit.
//
// AC1. The `pr` skill is rendered by the pinned CLI as S-013's tests do: in a copy of a fixture
//      repository, with the API pointed at a local stub that ends the CLI at its first request.
//      This repository's template is read, and also filled in and judged by the gate.
// AC2, AC3. `spl check pr` runs from dist/cli.js on small repositories, with an event file. `main`
//      reaches it as the clone's `refs/remotes/origin/main`, or as the event's `base.sha` alone.
//      The tests rest on the exit code, on the gate's mark, and on which items its lines name: a
//      check by its words, the label, `Validated in:`, the section, or a story file's path.
// AC4. `spl ledger add-human-check`, `spl ledger check`, the published schema (with ajv) and
//      `spl report` in both formats, on small projects.
// AC5 has no test here: the earlier stories' locked files are the test.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A speed limit is no part of the oracle: some tests start the CLI a dozen times.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const TEMPLATE = join(ROOT, ".github", "pull_request_template.md");
const TITLE = "## Human validation";

const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s042-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let made = 0;
/** A new empty folder. */
function temp(): string {
  const dir = join(base, `t${made++}`);
  mkdirSync(dir);
  return dir;
}

const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: base,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Files by path: text, a link's target, or null to delete. */
type Files = Record<string, string | { link: string } | null>;
function write(dir: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { recursive: true, force: true });
    if (content === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "string") writeFileSync(full, content);
    else symlinkSync(content.link, full);
  }
}
function commit(dir: string, subject: string, files: Files): string {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

/** A story file; JSON values are YAML values. */
function story(id: string, fields: Record<string, unknown> = {}): string {
  const front = {
    id,
    title: `Fixture ${id}`,
    epic: "E1",
    status: "in_progress",
    risk: "low",
    sprint: 4,
    scope: { include: ["src/**"] },
    ...fields,
  };
  const lines = Object.entries(front).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---\n\n- **AC1.** Given a, When b, Then c.\n`;
}
const at = (id: string) => `.sprint/stories/${id}.md`;

// ---------------------------------------------------------------------------------------------
// AC2 and AC3: the gate
// ---------------------------------------------------------------------------------------------

const ALPHA = "The list shows the newest entry first";
const BETA = "`spl check` names the missing file, in red";
const GAMMA = "The page opens on a small screen";
const DELTA = "The sound stops when the window closes";
const LINK = "https://chat.example.invalid/m/1";
const PROOF = "https://files.example.invalid/shot.png";
const DONE = "human-validated";
const WAITS = "needs-human-validation";

/** What the gate's lines can name, and how. */
const ITEMS = {
  section: "Human validation",
  label: DONE,
  link: "Validated in:",
  alpha: ALPHA,
  beta: BETA,
  gamma: GAMMA,
  delta: DELTA,
} as const;
type Item = keyof typeof ITEMS;

const WORKFLOW = `${JSON.stringify({
  version: 1,
  states: [{ id: "in_progress" }],
  transitions: [],
  oracle: { protected_paths: ["tests/acceptance/**"] },
  limits: { max_pr_changed_lines: 600 },
})}\n`;
const STORIES: Files = {
  [at("S-901")]: story("S-901", { human_checks: [ALPHA, BETA], evidence: "optional" }),
  [at("S-902")]: story("S-902", { human_checks: [GAMMA], evidence: "required" }),
  [at("S-903")]: story("S-903"),
  [at("S-904")]: story("S-904", { human_checks: [ALPHA, DELTA], evidence: "required" }),
  [at("S-905")]: story("S-905", { human_checks: [DELTA], evidence: "none" }),
  [at("S-906")]: story("S-906", { human_checks: [], evidence: "optional" }),
  [at("S-907")]: story("S-907", { human_checks: [DELTA] }),
};

/** `main` with the stories and `files`, all below `prefix`; `topic` is checked out, one commit on. */
function repo(files: Files = {}, prefix = ""): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const all = { ".sprint/workflow.yaml": WORKFLOW, "src/a.ts": "1;\n", ...STORIES, ...files };
  const placed = Object.entries(all).map(([path, content]) => [`${prefix}${path}`, content]);
  commit(dir, "chore: base", Object.fromEntries(placed));
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, "feat: code", { [`${prefix}src/a.ts`]: "2;\n" });
  return dir;
}

interface Event {
  title?: string;
  body?: string | null;
  labels?: string[];
  /** The event's `base.sha`: a revision, `main` when it is not given. */
  baseSha?: string;
  /** Whether the clone has `refs/remotes/origin/main`, at `main`. */
  ref?: boolean;
  prefix?: string;
}
function check(dir: string, event: Event = {}) {
  const { title = "feat: change", body = "", labels = [], ref = true, prefix = "" } = event;
  if (ref) git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const file = join(temp(), "event.json");
  const pull_request = {
    number: 7,
    title,
    body,
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: git(dir, "rev-parse", event.baseSha ?? "main") },
    head: { ref: "topic", sha: git(dir, "rev-parse", "topic") },
  };
  writeFileSync(file, JSON.stringify({ action: "edited", number: 7, pull_request }));
  const args = [CLI, "check", "pr", "--dir", join(dir, prefix), "--event", file];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const gates = new Map<string, { mark: string; text: string }>();
  let gate: { mark: string; text: string } | undefined;
  for (const line of r.stdout.split("\n")) {
    const start = /^([✓✗!]) ([a-z]+): /.exec(line);
    if (start) {
      gate = { mark: start[1] as string, text: line };
      gates.set(start[2] as string, gate);
    } else if (gate) gate.text += `\n${line}`;
  }
  return { code: r.status, out: `${r.stdout}${r.stderr}`, gates, human: gates.get("human") };
}
type Result = ReturnType<typeof check>;

/** Expects the gate to pass, with a line of its own, and the check with it. */
function complete(r: Result): void {
  expect(r.human?.mark, r.out).toBe("✓");
  expect(r.code, r.out).toBe(0);
}
/** Expects the gate to fail and to name exactly these items as missing. */
function lacks(r: Result, ...items: Item[]): void {
  expect(r.human?.mark, r.out).toBe("✗");
  expect(r.code).toBe(1);
  const text = r.human?.text ?? "";
  const named = (Object.keys(ITEMS) as Item[]).filter((item) => text.includes(ITEMS[item]));
  expect(named, text).toEqual((Object.keys(ITEMS) as Item[]).filter((i) => items.includes(i)));
  expect(text).toMatch(/\bperson\b/);
  expect(text).toMatch(/\bnot the pull request's writer\b/);
}
/** Expects no line of the gate, and no failure. */
function silent(r: Result): void {
  expect(r.human, r.out).toBeUndefined();
  expect(r.code, r.out).toBe(0);
}

const box = (words: string, mark = "x") => `- [${mark}] ${words}`;
const VALIDATED = `Validated in: ${LINK}`;
const BOTH = [box(ALPHA), box(BETA)];
/** A body for the story `id`, with these lines under the section's heading. */
const bodyFor = (id: string, ...lines: string[]) =>
  ["## Story", "", `Story: ${id}`, "", TITLE, "", ...lines].join("\n");
const body = (...lines: string[]) => bodyFor("S-901", ...lines);

describe("S-042 AC2: the gate asks for the section, the boxes, the link and the label", () => {
  let dir = "";
  beforeAll(() => {
    dir = repo();
  });

  it("names everything that is missing from a pull request with none of it", () => {
    for (const none of ["Story: S-901", "Story: S-901\n\n## Notes\n\nText.\n"]) {
      const r = check(dir, { body: none });
      lacks(r, "section", "label", "link", "alpha", "beta");
    }
    // The other label is no answer, and neither are boxes that nobody ticked.
    const waits = body(box(ALPHA, " "), box(BETA, " "), "", "Validated in:", "");
    lacks(check(dir, { body: waits, labels: [WAITS] }), "label", "link", "alpha", "beta");
  });

  it("passes once all of it is there, and names the one thing that is not", () => {
    const whole = body(...BOTH, "", VALIDATED, "", "## Cost", "", "n/a", "");
    complete(check(dir, { body: whole, labels: [DONE] }));
    complete(check(dir, { body: whole, labels: ["type:story", WAITS, DONE] }));
    lacks(check(dir, { body: whole, labels: [WAITS] }), "label");
    lacks(check(dir, { body: whole, labels: [`not-${DONE}`] }), "label");
    const without = (part: string, by = "") =>
      check(dir, { body: whole.replace(part, by), labels: [DONE] });
    lacks(without(TITLE), "section", "link", "alpha", "beta");
    lacks(without(box(ALPHA)), "alpha");
    lacks(without(box(BETA)), "beta");
    lacks(without(box(ALPHA), box(ALPHA, " ")), "alpha");
    lacks(without(box(BETA), box(BETA, " ")), "beta");
    lacks(without(VALIDATED), "link");
    lacks(without(LINK), "link");
  });

  const fence = (mark: string, ...lines: string[]) => [mark, ...lines, mark.replace(/\w/g, "")];
  const NOTES = ["", "## Notes", "", "Text."];
  /** An open copy of a check, which would hold the pull request back inside the section. */
  const NOTE = box(ALPHA, " ");

  it.each<[string, string]>([
    ["CRLF line ends", body(...BOTH, "", VALIDATED, ...NOTES).replaceAll("\n", "\r\n")],
    [
      "CRLF line ends, a code block, a comment and an underlined heading",
      body(
        ...fence("```", "a"),
        "<!-- a",
        "-->",
        ...BOTH,
        VALIDATED,
        "",
        "Notes",
        "---",
        NOTE,
      ).replaceAll("\n", "\r\n"),
    ],
    ["a capital X", body(box(ALPHA, "X"), box(BETA), "", VALIDATED)],
    ["three spaces before each line", body(...[...BOTH, VALIDATED].map((l) => `   ${l}`))],
    ["the section last, with no line end", body(VALIDATED, "", ...BOTH)],
    ["a heading of level 3 between them", body(box(ALPHA), "", "### More", box(BETA), VALIDATED)],
    [
      "other runs of white space",
      body(box(`  ${ALPHA.replaceAll(" ", "  ")} \t`), box(BETA.replace(" ", "\t")), VALIDATED),
    ],
    ["a box that is there twice, ticked", body(...BOTH, box(ALPHA, "X"), VALIDATED)],
    ["boxes with other words", body(...BOTH, box("Something else", " "), "- [ ]", VALIDATED)],
    ["a second line that starts the same way", body(...BOTH, "Validated in:", VALIDATED)],
    ["a link in Markdown", body(...BOTH, `Validated in: [the message](${LINK}), today`)],
    ["comments around the boxes", body("<!-- one", "two -->", ...BOTH, "<!-- x -->", VALIDATED)],
    ["a comment after the words", body(`${box(ALPHA)} <!-- seen -->`, box(BETA), VALIDATED)],
    ["an open copy in a comment", body(...BOTH, "<!--", box(ALPHA, " "), "-->", VALIDATED)],
    ["an open copy in a code block", body(...BOTH, ...fence("```", box(BETA, " ")), VALIDATED)],
    ["a heading in a comment", body(box(ALPHA), "<!--", TITLE, "-->", box(BETA), VALIDATED)],
    [
      "a heading in a code block",
      body(box(ALPHA), "", ...fence("~~~sh", "# x", TITLE), box(BETA), VALIDATED),
    ],
    ["a comment that never ends, after them", body(...BOTH, VALIDATED, "<!--", box(ALPHA, " "))],
    ["a code block that never ends, after them", body(...BOTH, VALIDATED, "```", "## Notes")],
  ])("passes with %s", (_, text) => {
    complete(check(dir, { body: text, labels: [DONE] }));
  });

  it.each<[string, string, Item[]]>([
    // Where a box is.
    ["a box before the section", `${box(ALPHA)}\n\n${body(box(BETA), VALIDATED)}`, ["alpha"]],
    ["a box after `##`", body(box(BETA), VALIDATED, "", "## Notes", "", box(ALPHA)), ["alpha"]],
    ["a box after `#`", body(box(ALPHA), VALIDATED, "", "# Notes", "", box(BETA)), ["beta"]],
    [
      "a box after an underlined heading",
      body(box(ALPHA), VALIDATED, "", "Notes", "-----", "", box(BETA)),
      ["beta"],
    ],
    ["the link after the section", body(...BOTH, "", "## Notes", "", VALIDATED), ["link"]],
    // The section.
    [
      "two sections",
      `${body(...BOTH, VALIDATED)}\n\n${TITLE}\n\n${[...BOTH, VALIDATED].join("\n")}`,
      ["section"],
    ],
    [
      "a heading of level 3 instead",
      body(...BOTH, VALIDATED).replace(TITLE, `#${TITLE}`),
      ["section", "link", "alpha", "beta"],
    ],
    [
      "a heading of level 1 instead",
      body(...BOTH, VALIDATED).replace(TITLE, TITLE.slice(1)),
      ["section", "link", "alpha", "beta"],
    ],
    // What a box is.
    ["an open copy before the ticked one", body(box(ALPHA, " "), ...BOTH, VALIDATED), ["alpha"]],
    ["an open copy after the ticked one", body(...BOTH, box(BETA, " "), VALIDATED), ["beta"]],
    ["four spaces before a box", body(`    ${box(ALPHA)}`, box(BETA), VALIDATED), ["alpha"]],
    ["a tab before a box", body(box(ALPHA), `\t${box(BETA)}`, VALIDATED), ["beta"]],
    ["another list mark", body(box(ALPHA).replace("-", "*"), box(BETA), VALIDATED), ["alpha"]],
    ["another mark in the box", body(box(ALPHA, "v"), box(BETA), VALIDATED), ["alpha"]],
    ["a box in a sentence", body(`See ${box(ALPHA)}`, box(BETA), VALIDATED), ["alpha"]],
    ["a box in a quote", body(`> ${box(ALPHA)}`, box(BETA), VALIDATED), ["alpha"]],
    // Its words.
    ["fewer words", body(box(ALPHA.slice(0, -6)), box(BETA), VALIDATED), ["alpha"]],
    ["more words", body(box(`${ALPHA}: no`), box(BETA), VALIDATED), ["alpha"]],
    ["other capitals", body(box(ALPHA.toLowerCase()), box(BETA), VALIDATED), ["alpha"]],
    [
      "the words as GitHub shows them",
      body(box(ALPHA), box(BETA.replaceAll("`", "")), VALIDATED),
      ["beta"],
    ],
    // Comments and code blocks.
    ["a box in a comment", body(`<!-- ${box(ALPHA)} -->`, box(BETA), VALIDATED), ["alpha"]],
    [
      "a box in a comment of some lines",
      body("<!--", box(ALPHA), "-->", box(BETA), VALIDATED),
      ["alpha"],
    ],
    [
      "a comment that never ends",
      body(box(ALPHA), "<!-- a note", box(BETA), VALIDATED),
      ["link", "beta"],
    ],
    ["a box in a code block", body(...fence("```", box(ALPHA)), box(BETA), VALIDATED), ["alpha"]],
    [
      "a box in a code block of `~`",
      body(...fence("~~~", "```", box(BETA)), box(ALPHA), VALIDATED),
      ["beta"],
    ],
    [
      "a box in a code block with a language",
      body(...fence("````md", "```", box(BETA), "```"), box(ALPHA), VALIDATED),
      ["beta"],
    ],
    [
      "a code block that never ends",
      body(box(ALPHA), "```", box(BETA), VALIDATED),
      ["link", "beta"],
    ],
    [
      "the section in a comment",
      `<!--\n${body(...BOTH, VALIDATED)}\n-->\nStory: S-901`,
      ["section", "link", "alpha", "beta"],
    ],
    // The link.
    ["an http:// link", body(...BOTH, "Validated in: http://chat.example.invalid/1"), ["link"]],
    ["no address in it", body(...BOTH, "Validated in: https://"), ["link"]],
    ["the link on the next line", body(...BOTH, "Validated in:", LINK), ["link"]],
    ["the link in a comment", body(...BOTH, `Validated in: <!-- ${LINK} -->`), ["link"]],
    ["the link in a code block", body(...BOTH, ...fence("```", VALIDATED)), ["link"]],
    ["words before it", body(...BOTH, `It was ${VALIDATED}`), ["link"]],
    ["four spaces before it", body(...BOTH, "", `    ${VALIDATED}`), ["link"]],
  ])("fails with %s", (_, text, items) => {
    lacks(check(dir, { body: text, labels: [DONE] }), ...items);
  });

  const proof = (...lines: string[]) => bodyFor("S-902", ...lines);
  it.each<[string, string]>([
    ["a page", proof(box(GAMMA), `  See ${PROOF}`, "", VALIDATED)],
    ["an image", proof(box(GAMMA), "", `![shot](${PROOF})`, VALIDATED)],
    ["an image as HTML", proof(box(GAMMA), `<img width="9" src="${PROOF}">`, VALIDATED)],
    ["a link further down", proof(VALIDATED, "", box(GAMMA), "", "### Shots", "", "a", PROOF)],
    ["CRLF line ends", proof(box(GAMMA), PROOF, "", VALIDATED).replaceAll("\n", "\r\n")],
  ])("evidence that is required: passes with %s", (_, text) => {
    complete(check(dir, { body: text, labels: [DONE] }));
  });

  it.each<[string, string]>([
    ["no link", proof(box(GAMMA), "Seen.", "", VALIDATED)],
    ["the link of the last line alone", proof(box(GAMMA), VALIDATED)],
    ["a link after the last line", proof(box(GAMMA), VALIDATED, PROOF)],
    ["a link above the box", proof(PROOF, box(GAMMA), VALIDATED)],
    ["a link under the next box", proof(box(GAMMA), box("Else"), PROOF, VALIDATED)],
    ["a link after the section", proof(VALIDATED, box(GAMMA), "", "# Shots", PROOF)],
    ["an http:// link", proof(box(GAMMA), "http://files.example.invalid/1", VALIDATED)],
    ["a link in a comment", proof(box(GAMMA), `<!-- ${PROOF} -->`, VALIDATED)],
    ["a link in a code block", proof(box(GAMMA), "  ```", `  ${PROOF}`, "  ```", VALIDATED)],
  ])("evidence that is required: fails with %s", (_, text) => {
    const r = check(dir, { body: text, labels: [DONE] });
    lacks(r, "gamma");
    expect(r.human?.text).toMatch(/evidence/);
  });

  it("asks for no evidence when it is optional, none or not given", () => {
    for (const id of ["S-905", "S-907"])
      complete(check(dir, { body: bodyFor(id, box(DELTA), VALIDATED), labels: [DONE] }));
  });

  it("judges every story that the title and the body name", () => {
    const two = { title: "feat(S-901): change", labels: [DONE] };
    const boxes = [...BOTH, box(GAMMA), PROOF];
    complete(check(dir, { ...two, body: bodyFor("S-902, S-903", ...boxes, VALIDATED) }));
    lacks(check(dir, { ...two, body: bodyFor("S-902", ...BOTH, VALIDATED) }), "gamma");
    lacks(
      check(dir, { ...two, body: bodyFor("S-902", box(GAMMA), PROOF, VALIDATED) }),
      "alpha",
      "beta",
    );
    // A story that the title alone names.
    const alone = [TITLE, ...BOTH, VALIDATED].join("\n");
    complete(check(dir, { ...two, body: alone }));
    lacks(
      check(dir, { ...two, body: null, labels: [] }),
      "section",
      "label",
      "link",
      "alpha",
      "beta",
    );
  });

  it.each(["S-901, S-904", "S-904, S-901"])(
    "lets two stories share the box of an equal check, and asks for the evidence of either (%s)",
    (ids) => {
      const both = (...lines: string[]) =>
        check(dir, { body: bodyFor(ids, ...lines, VALIDATED), labels: [DONE] });
      complete(both(box(BETA), box(ALPHA), PROOF, box(DELTA), PROOF));
      lacks(both(box(BETA), box(ALPHA), box(DELTA), PROOF), "alpha");
      lacks(both(box(BETA), box(ALPHA), PROOF, box(DELTA)), "delta");
      lacks(both(box(BETA), PROOF, box(ALPHA, " "), PROOF, box(DELTA), PROOF), "alpha");
    },
  );

  it("finds the box of a check whose words run over two lines in the story", () => {
    const folded = story("S-901").replace(
      "\nscope:",
      `\nhuman_checks:\n  - |\n    The list shows\n      the newest   entry first\n\nscope:`,
    );
    const other = repo({ [at("S-901")]: folded });
    complete(check(other, { body: body(box(ALPHA), VALIDATED), labels: [DONE] }));
    const r = check(other, { body: body(VALIDATED), labels: [DONE] });
    lacks(r, "alpha");
  });
});

describe("S-042 AC2: the checks are those of the base branch's current commit", () => {
  const ticked = { body: body(...BOTH, VALIDATED), labels: [DONE] };
  const open = { body: body(VALIDATED), labels: [DONE] };

  it("whatever the head and the work tree say", () => {
    const dir = repo();
    // The head drops one check and rewords the other, asks for evidence, and adds one to S-903.
    commit(dir, "docs: stories", {
      [at("S-901")]: story("S-901", { human_checks: [GAMMA], evidence: "required" }),
      [at("S-903")]: story("S-903", { human_checks: [DELTA] }),
    });
    lacks(check(dir, open), "alpha", "beta");
    complete(check(dir, ticked));
    silent(check(dir, { body: "Story: S-903" }));
    // Nor does a file that nobody committed.
    write(dir, { [at("S-901")]: story("S-901"), [at("S-903")]: "no story\n" });
    lacks(check(dir, open), "alpha", "beta");
    silent(check(dir, { body: "Story: S-903" }));
  });

  it("in a project below the top of the repository", () => {
    const dir = repo({}, "apps/one/");
    lacks(check(dir, { ...open, prefix: "apps/one" }), "alpha", "beta");
    complete(check(dir, { ...ticked, prefix: "apps/one" }));
  });

  it.each([
    ["the clone's ref, newer than the event", true],
    ["the event's base.sha, in a clone without the ref", false],
  ])("that is %s", (_, ref) => {
    /** `main` as it was when the branch was made, then with other stories. */
    const moved = (then: Files) => {
      const dir = repo();
      const old = git(dir, "rev-parse", "main");
      git(dir, "checkout", "-q", "main");
      commit(dir, "docs: stories", then);
      git(dir, "checkout", "-q", "topic");
      return (event: Event) => check(dir, { ...event, ref, baseSha: ref ? old : "main" });
    };
    const more = moved({
      [at("S-901")]: story("S-901", { human_checks: [ALPHA, BETA, DELTA] }),
      [at("S-903")]: story("S-903", { human_checks: [GAMMA] }),
    });
    lacks(more(ticked), "delta");
    lacks(more({ ...open, body: bodyFor("S-903", VALIDATED) }), "gamma");
    const fewer = moved({ [at("S-901")]: story("S-901", { human_checks: [BETA] }) });
    lacks(fewer(open), "beta");
    const none = moved({ [at("S-901")]: story("S-901") });
    silent(none({ body: "Story: S-901" }));
  });

  const twice = [ALPHA, ALPHA.replace(" ", "  ")];
  it.each<[string, Files]>([
    ["a link to another story", { [at("S-901")]: { link: "S-903.md" } }],
    ["a link whose target reads like a story", { [at("S-901")]: { link: story("S-901") } }],
    ["a folder", { [`${at("S-901")}/x`]: "x\n" }],
    ["no front matter", { [at("S-901")]: "# S-901\n" }],
    ["front matter that does not parse", { [at("S-901")]: "---\nid: [\n---\n" }],
    ["checks that are no list", { [at("S-901")]: story("S-901", { human_checks: ALPHA }) }],
    ["an empty check", { [at("S-901")]: story("S-901", { human_checks: [ALPHA, " "] }) }],
    ["a check that is no text", { [at("S-901")]: story("S-901", { human_checks: [7] }) }],
    ["a check given twice", { [at("S-901")]: story("S-901", { human_checks: twice }) }],
    ["an unknown evidence", { [at("S-901")]: story("S-901", { evidence: "maybe" }) }],
    ["evidence of no check", { [at("S-901")]: story("S-901", { evidence: "required" }) }],
  ])("fails with the path of a story file that is or has %s", (_, files) => {
    const dir = repo({ [at("S-901")]: null, ...files });
    // The head has a good one, and the body all that could be asked for.
    commit(dir, "docs: story", { [at("S-901")]: null });
    commit(dir, "docs: story again", { [at("S-901")]: story("S-901") });
    const r = check(dir, { body: body(...BOTH, PROOF, VALIDATED), labels: [DONE] });
    expect(r.human?.mark, r.out).toBe("✗");
    expect(r.code).toBe(1);
    expect(r.human?.text).toContain(at("S-901"));
    // A pull request of another story is not judged by it.
    silent(check(dir, { body: "Story: S-903" }));
  });

  it("reads the two fields of a story whose other fields are not valid", () => {
    const dir = repo({
      [at("S-901")]: story("S-901", { human_checks: [ALPHA], risk: "huge", epic: 1 }),
    });
    lacks(check(dir, open), "alpha");
    complete(check(dir, ticked));
  });
});

describe("S-042 AC3: a pull request that the gate has nothing to say about", () => {
  let dir = "";
  beforeAll(() => {
    dir = repo();
    // A story that the base branch does not hold yet.
    commit(dir, "docs: a new story", { [at("S-908")]: story("S-908", { human_checks: [GAMMA] }) });
  });

  it("prints the four gates alone when the stories have no human check there", () => {
    for (const ids of ["S-903", "S-906", "S-908", "S-903, S-906, S-908"]) {
      const r = check(dir, { body: `Story: ${ids}` });
      silent(r);
      expect([...r.gates.keys()], r.out).toEqual(["oracle", "size", "story", "workflow"]);
    }
    silent(check(dir, { title: "docs: notes", labels: ["no-story"] }));
    // Without the label, another gate fails it.
    expect(check(dir, { title: "docs: notes" }).human).toBeUndefined();
  });

  it("only names the title's stories that have checks when the label is no-story", () => {
    const title = "chore: record S-901, S-902, S-903 and S-908";
    const r = check(dir, { title, labels: ["no-story"], body: `${TITLE}\n\nnone\n` });
    expect(r.code, r.out).toBe(0);
    expect(r.human?.mark, r.out).toBe("!");
    for (const word of ["S-901", "S-902", "no-story"]) expect(r.human?.text).toContain(word);
    for (const word of ["S-903", "S-908"]) expect(r.human?.text).not.toContain(word);
    expect(r.human?.text).toMatch(/\bnot judged\b/);
    silent(check(dir, { title: "chore: record S-903 and S-908", labels: ["no-story"] }));
  });

  it("judges them all the same when the body has a Story line with a story", () => {
    const title = "chore: record S-901";
    for (const id of ["S-901", "S-903"]) {
      const r = check(dir, { title, labels: ["no-story", DONE], body: bodyFor(id, VALIDATED) });
      lacks(r, "alpha", "beta");
    }
    const r = check(dir, { title, labels: ["no-story"], body: "Story: none\n" });
    expect(r.human?.mark, r.out).toBe("!");
  });
});

// ---------------------------------------------------------------------------------------------
// AC1: the skill and the template
// ---------------------------------------------------------------------------------------------

/** The lines of the template's section. */
function templateSection(text: string): string[] {
  const parts = text.split(/^(?=##? )/m).filter((part) => part.startsWith(`${TITLE}\n`));
  expect(parts).toHaveLength(1);
  return (parts[0] as string).split("\n");
}

describe("S-042 AC1: the pull request template", () => {
  const text = readFileSync(TEMPLATE, "utf8");

  it("has the section, with a Validated in line that holds no link", () => {
    const lines = templateSection(text).filter((line) => line.startsWith("Validated in:"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/https?:/);
    expect(templateSection(text).some((line) => /^\s*- \[[xX]\]/.test(line))).toBe(false);
  });

  it("filled in, waits for a person, and passes when the person has done their part", () => {
    const dir = repo();
    const at901 = text.replaceAll("S-NNN", "S-901");
    lacks(check(dir, { body: at901, labels: [WAITS] }), "label", "link", "alpha", "beta");
    const open = `${box(ALPHA, " ")}\n${box(BETA, " ")}\n\nValidated in:`;
    const filled = at901.replace(/^Validated in:/m, open);
    lacks(check(dir, { body: filled, labels: [WAITS] }), "label", "link", "alpha", "beta");
    const ticked = filled
      .replace(box(ALPHA, " "), box(ALPHA))
      .replace(box(BETA, " "), box(BETA))
      .replace(/^Validated in:/m, VALIDATED);
    lacks(check(dir, { body: ticked, labels: [WAITS] }), "label");
    complete(check(dir, { body: ticked, labels: [WAITS, DONE] }));
  });
});

const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-013");
const TIMEOUT = 120_000;

const cliEnv = (home: string, api = "http://127.0.0.1:9") => ({
  PATH: `${BIN_DIR}${delimiter}${process.env.PATH ?? ""}`,
  HOME: home,
  USERPROFILE: home,
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  ANTHROPIC_API_KEY: "sk-ant-not-a-key",
  ANTHROPIC_BASE_URL: api,
});

/** Installs a copy of the plugin in a new HOME, and returns that HOME. */
function install(): string {
  const market = temp();
  for (const name of [".claude-plugin", "plugin"])
    cpSync(join(ROOT, name), join(market, name), { recursive: true });
  const home = temp();
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "install", "sprintloop@sprintloop"],
  ]) {
    const options = { cwd: home, env: cliEnv(home), encoding: "utf8", timeout: TIMEOUT } as const;
    const r = spawnSync(CLAUDE, args, options);
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }
  return home;
}

/** The skill's text in the first request of `claude -p <prompt>`, which a local stub receives. */
function render(home: string, cwd: string, prompt: string): Promise<string> {
  return new Promise((done, fail) => {
    let request = "";
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk: Buffer) => {
        data += chunk.toString();
      });
      req.on("end", () => {
        request ||= data;
        child?.kill("SIGKILL");
        res.destroy();
      });
    });
    let child: ReturnType<typeof spawn> | undefined;
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      const env = cliEnv(home, `http://127.0.0.1:${address.port}`);
      child = spawn(CLAUDE, args, { cwd, env, stdio: "ignore" });
      const timer = setTimeout(() => child?.kill("SIGKILL"), TIMEOUT);
      child.on("exit", () => {
        clearTimeout(timer);
        server.close();
        const messages = (request ? JSON.parse(request).messages : []) as { content: unknown }[];
        const texts = messages
          .flatMap((m) => (Array.isArray(m.content) ? m.content : [{ text: m.content }]))
          .map((part: { text?: unknown }) => String(part.text ?? ""));
        const skill = texts.find((text) => text.startsWith("Base directory for this skill:"));
        done(skill ?? "");
      });
    });
  });
}

describe("S-042 AC1: the pr skill", () => {
  it.each([
    ["alpha", "S-303"],
    ["beta", "S-401"],
  ])(
    "tells the model what to write for a person, and what is the person's part (%s)",
    async (fixture, id) => {
      const cwd = temp();
      cpSync(join(FIXTURES, fixture), cwd, { recursive: true });
      const prompt = await render(install(), cwd, `/sprintloop:pr ${id}`);
      const template = readFileSync(join(cwd, ".github", "pull_request_template.md"), "utf8");
      expect(prompt).toContain(template.trim());
      const own = prompt.replace(template.trim(), "");
      // The instructions of the steps, one sentence or list item each.
      const steps = own.slice(own.indexOf("\n## Steps\n"), own.indexOf("\n## Stop when\n"));
      const sentences = steps
        .split(/\n\s*(?:-|\d+\.) |(?<=[.:])\s+/)
        .map((s) => s.replace(/\s+/g, " ").trim());
      const says = (...parts: RegExp[]) =>
        expect(
          sentences.filter((s) => parts.every((part) => part.test(s))),
          `${parts.join(" and ")} in:\n${sentences.join("\n")}`,
        ).not.toEqual([]);

      expect(steps).toContain(TITLE);
      says(/`human_checks`/, /`evidence`/, new RegExp(`\\.sprint/stories/${id}\\.md`));
      says(/\bunticked box\b/, /- \[ \] /, /\bone line\b/, /\bstory's words\b/);
      says(/\bno such section\b/, /\badd\b/);
      says(/`evidence` is `required`/, /\bevidence is required\b/);
      says(/\bleave\b/i, /`Validated in:`/, /\bperson\b/);
      says(/\bwith human checks\b/, /\badd the label `needs-human-validation`/);
      says(/\bno human check\b/, /"none"/);
      says(/\bnone\b/, /\bno such label\b/);
      says(/\bnever\b/i, /\btick\b/, /\bboxes\b/);
      says(/\bnever set the label `human-validated`/);
      says(/\ba person does that\b/);
      // Nothing else in the skill gives the model that label.
      for (const s of own.split("\n").filter((line) => line.includes(DONE)))
        expect(s).toMatch(/\bnever set the label `human-validated`/);
    },
    TIMEOUT * 4,
  );
});

// ---------------------------------------------------------------------------------------------
// AC4: the ledger and the report
// ---------------------------------------------------------------------------------------------

const LEDGER = ".sprint/ledger.jsonl";

/** A project with S-301 and S-302 in sprint-04, and S-303 in sprint-05, and a ledger of `lines`. */
function project(lines: object[] = []): string {
  const dir = temp();
  const sprint = (n: string, ids: string) =>
    `---\nid: sprint-${n}\ngoal: Fixture\nstories: [${ids}]\n---\n`;
  write(dir, {
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
    ".sprint/sprints/sprint-04.md": sprint("04", "S-301, S-302"),
    ".sprint/sprints/sprint-05.md": sprint("05", "S-303"),
    [at("S-301")]: story("S-301"),
    [at("S-302")]: story("S-302"),
    [at("S-303")]: story("S-303", { sprint: 5 }),
    ...(lines.length ? { [LEDGER]: lines.map((l) => `${JSON.stringify(l)}\n`).join("") } : {}),
  });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
  return dir;
}
function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env: ENV, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
}
const add = (dir: string, ...args: string[]) => spl(dir, "ledger", "add-human-check", ...args);
const ledgerOf = (dir: string) => {
  const file = join(dir, LEDGER);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
};

/** The verdict of the published schema, by a validator that is not the code's. */
function published(line: unknown): boolean {
  const file = join(ROOT, "src", "ledger", "ledger.schema.json");
  const mod = Ajv2020 as unknown as { default?: typeof Ajv2020 };
  const ajv = new (mod.default ?? Ajv2020)({ allowUnionTypes: true });
  return ajv.compile(JSON.parse(readFileSync(file, "utf8")))(line) === true;
}

describe("S-042 AC4: spl ledger add-human-check", () => {
  it("appends one line with the fields that were given, which the schema accepts", () => {
    const dir = project([{ kind: "review", any: 1 }]);
    const before = ledgerOf(dir) as string;
    const given: [string[], object][] = [
      [["--story", "S-301", "--checks", "3"], { story: "S-301", checks: 3 }],
      [
        ["--story", "S-302", "--checks", "2", "--minutes", "15", "--findings", "1"],
        { story: "S-302", checks: 2, minutes: 15, findings: 1 },
      ],
      [
        ["--findings", "0", "--minutes", "0", "--checks", "0", "--story", "S-303"],
        { story: "S-303", checks: 0, minutes: 0, findings: 0 },
      ],
      [["--story", "S-301", "--checks", "1", "--findings", "4"], { checks: 1, findings: 4 }],
    ];
    for (const [i, [args, fields]] of given.entries()) {
      const start = Date.now();
      const r = add(dir, ...args);
      expect(r.code, r.out).toBe(0);
      const text = ledgerOf(dir) as string;
      expect(text.startsWith(before)).toBe(true);
      const lines = text.slice(before.length).split("\n");
      expect(lines).toHaveLength(i + 2);
      expect(lines.at(-1)).toBe("");
      const line = JSON.parse(lines[i] as string);
      const { at: time, ...rest } = line;
      expect(rest).toEqual({ kind: "human_check", story: "S-301", ...fields });
      expect(new Date(time).toISOString()).toBe(time);
      expect(Date.parse(time)).toBeGreaterThanOrEqual(start);
      expect(Date.parse(time)).toBeLessThanOrEqual(Date.now());
      expect(published(line)).toBe(true);
    }
    const checked = spl(dir, "ledger", "check");
    expect(checked.code, checked.out).toBe(0);
  });

  it("--dir names the project", () => {
    const dir = project();
    const r = spl(temp(), "ledger", "add-human-check", "--story=S-301", "--checks=1", "-d", dir);
    expect(r.code, r.out).toBe(0);
    expect(ledgerOf(dir)).toMatch(/^\{.*"checks":1.*\}\n$/);
  });

  it("exits 1 and appends nothing for an unknown story or a value that is no whole number", () => {
    const line = { kind: "review", any: 1 };
    const dir = project([line]);
    const empty = project();
    const whole = (name: string, value: string) => [
      ...["--story", "S-301"],
      ...(name === "--checks" ? [] : ["--checks", "1"]),
      `${name}=${value}`,
    ];
    const bad = ["-1", "1.5", "1.0", "x", "", " ", "1e3", "0x10", "+1", "3 4", "9007199254740993"];
    const calls = [
      ["--story", "S-999", "--checks", "1"],
      ["--story", "S-3", "--checks", "1"],
      ["--story", "../S-301", "--checks", "1"],
      ["--checks", "1"],
      ["--story", "S-301"],
      ["--story", "S-301", "--minutes", "1"],
      ["--story", "S-301", "--checks", "-1"],
      ...["--checks", "--minutes", "--findings"].flatMap((n) => bad.map((v) => whole(n, v))),
    ];
    for (const [i, args] of calls.entries()) {
      // Some of them on a project with no ledger.
      const one = i % 9 === 0 ? empty : dir;
      const r = add(one, ...args);
      expect(r.code, `${args.join(" ")}: ${r.out}`).toBe(1);
      expect(r.out).not.toBe("");
    }
    expect(ledgerOf(dir)).toBe(`${JSON.stringify(line)}\n`);
    expect(ledgerOf(empty)).toBeUndefined();
  });

  it("spl ledger check and the schema refuse a line of this kind that is not right", () => {
    const good = { kind: "human_check", story: "S-301", at: "2026-01-08T10:00:00.000Z", checks: 1 };
    const { story: _s, ...noStory } = good;
    const { checks: _c, ...noChecks } = good;
    const { at: _a, ...noTime } = good;
    const wrong = [
      noStory,
      noChecks,
      noTime,
      { ...good, story: "301" },
      { ...good, at: "today" },
      { ...good, checks: -1 },
      { ...good, checks: "1" },
      { ...good, minutes: 1.5 },
      { ...good, minutes: null },
      { ...good, findings: -1 },
    ];
    expect(published(good)).toBe(true);
    for (const line of wrong) expect(published(line), JSON.stringify(line)).toBe(false);
    const r = spl(project([good, ...wrong]), "ledger", "check");
    expect(r.code).toBe(1);
    const named = [...r.out.matchAll(/\bline (\d+):/g)].map((m) => Number(m[1]));
    expect(named).toEqual(wrong.map((_, i) => i + 2));
  });
});

describe("S-042 AC4: spl report counts the human checks", () => {
  const FORMATS = ["text", "md"];
  const report = (dir: string, sprint: string, format: string) => {
    const r = spl(dir, "report", sprint, "--format", format);
    expect(r.code, r.out).toBe(0);
    return r.stdout;
  };
  /** The rows of the table under the line `title`, its header first; undefined without that line. */
  function table(text: string, title: string): string[][] | undefined {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => line.replace(/^#+ /, "") === title);
    if (start < 0) return undefined;
    const rest = lines.slice(start + 1);
    const first = rest.findIndex((line) => line !== "");
    const rows = rest.slice(first, rest.indexOf("", first));
    return rows
      .filter((row) => !/^\|( --- \|)+$/.test(row))
      .map((row) =>
        row.startsWith("|") ? row.slice(2, -2).split(" | ") : row.split(/ {2,}/).filter(Boolean),
      );
  }
  const did = (id: string, checks: number, more: object = {}) => ({
    kind: "human_check",
    story: id,
    at: "2026-01-08T10:00:00.000Z",
    checks,
    ...more,
  });

  it.each(FORMATS)("adds up the lines of each story (%s)", (format) => {
    const dir = project([
      did("S-302", 1),
      did("S-301", 2, { minutes: 10, findings: 1 }),
      did("S-303", 40, { minutes: 50 }),
      did("S-301", 3, { minutes: 25 }),
      did("S-302", 4),
      did("S-301", 0, { findings: 2 }),
      did("S-302", 0, { findings: 0 }),
    ]);
    const [header = [], ...rows] = table(report(dir, "sprint-04", format), "Human checks") ?? [];
    expect(header).toHaveLength(4);
    for (const [i, word] of [/story/i, /checks/i, /minutes/i, /findings/i].entries())
      expect(header[i]).toMatch(word);
    expect(rows).toEqual([
      ["S-301", "5", "35", "3"],
      ["S-302", "5", "no data", "0"],
    ]);
    const other = table(report(dir, "sprint-05", format), "Human checks");
    expect(other?.slice(1)).toEqual([["S-303", "40", "50", "no data"]]);
  });

  it.each(FORMATS)("shows what the command recorded, and rows for those stories only (%s)", (f) => {
    const dir = project();
    expect(report(dir, "sprint-04", f)).not.toMatch(/human checks/i);
    expect(add(dir, "--story", "S-302", "--checks", "2", "--minutes", "0").code).toBe(0);
    const rows = table(report(dir, "sprint-04", f), "Human checks")?.slice(1);
    expect(rows).toEqual([["S-302", "2", "0", "no data"]]);
    // Of another sprint's stories: no section.
    expect(report(dir, "sprint-05", f)).not.toMatch(/human checks/i);
  });

  it.each(FORMATS)("changes nothing else in the report (%s)", (format) => {
    const plain = report(project(), "sprint-04", format);
    const lines = report(project([did("S-301", 2, { minutes: 1 })]), "sprint-04", format);
    const [before = "", after = ""] = lines.split(/^(?:## )?Human checks\n/m);
    expect(plain.startsWith(before)).toBe(true);
    expect(after.endsWith(plain.slice(before.length))).toBe(true);
  });
});
