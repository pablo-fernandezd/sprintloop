// Acceptance tests for S-058: a story's acceptance tests are reviewed before its implementation.
// Locked oracle: do not edit while S-058 is in progress.
//
// Every project is written to a temp dir with its own workflow.yaml and git history, and `spl` runs
// from dist/cli.js with git isolated from the machine's settings. The tests rest on exit codes,
// file bytes, the story's status, and on the commit and the command that the output names.
//
// AC1. The move from specified to in_progress, with ledgers that hold the review, that hold only
//      lines that come close to it, and that have a damaged line; with several histories, where
//      the spec commit is the one that `spl check dod` names; and with workflows without the gate.
// AC2. A review that found something: the strict files committed before or after the record.
// AC3. The text of the reviewer agent and of the `start` skill, each checked by a function that
//      also has to report each of a list of wrong versions of that text.
// AC4. This repository's two workflow files, and the move in a project that has them.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const LEDGER = ".sprint/ledger.jsonl";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s058-"));
  dirs.push(dir);
  return dir;
}

const ENV = {
  ...process.env,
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

function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: ENV });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

type Files = Record<string, string>;

function write(dir: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** Commits the files, and nothing else that changed, and returns the full hash. */
function commit(dir: string, subject: string, files: Files): string {
  write(dir, files);
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const storyFile = (id: string) => `.sprint/stories/${id}.md`;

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

/** A workflow with `gates` on the move from specified to in_progress. */
const workflow = (gates: string, folders = ["tests/acceptance", "tests/fixtures/locked"]) =>
  `version: 1
states:
  - { id: refined }
  - { id: specified }
  - { id: in_progress }
  - { id: verified }
  - { id: in_review }
transitions:
  - { from: refined, to: specified, gates: [] }
  - { from: specified, to: in_progress, gates: [${gates}] }
  - { from: in_progress, to: verified, gates: [dod_local] }
  - { from: verified, to: in_review, gates: [] }
  - { from: in_review, to: in_progress, gates: [] }
gates:
  oracle_review: { description: The tests were looked at. }
  dod_local: { description: Done., commands: ["true"] }
oracle: { protected_paths: [${folders.map((f) => `"${f}/**"`).join(", ")}] }
`;

const GATED = workflow("oracle_review");

const projectFiles = (workflowText: string): Files => ({
  ".sprint/workflow.yaml": workflowText,
  ".sprint/epics/E1.md": "---\nid: E1\ntitle: An epic\nstories: []\n---\n",
  [storyFile("S-301")]: storyText("S-301", "specified"),
  [storyFile("S-302")]: storyText("S-302", "specified"),
  [storyFile("S-303")]: storyText("S-303", "in_review"),
  [storyFile("S-304")]: storyText("S-304", "refined"),
});

const testFile = (id: string, name = "work") => `tests/acceptance/${id}.${name}.test.ts`;

/** A git project with one commit, on a branch of its own. */
function start(workflowText = GATED): { dir: string; base: string } {
  const dir = tempDir();
  git(dir, "init", "-q", "-b", "main");
  const base = commit(dir, "chore: base", projectFiles(workflowText));
  git(dir, "checkout", "-q", "-b", "s-301-work");
  return { dir, base };
}

interface Repo {
  dir: string;
  /** Full hashes. `s301` and `s302` are the spec commits of the two stories. */
  at: Record<"base" | "s302" | "plan" | "s301" | "status" | "s303" | "head", string>;
}

/**
 * S-301 and S-302 specified. S-301's spec commit is neither the first nor the last commit under
 * tests/acceptance, nor the first with its story's subject, nor HEAD.
 */
function repo(workflowText = GATED): Repo {
  const { dir, base } = start(workflowText);
  const s302 = commit(dir, "test(S-302): the other thing", {
    [testFile("S-302")]: "// b\n",
    [testFile("S-3010")]: "// a longer id\n",
  });
  const plan = commit(dir, "test(S-301): what to cover", { "docs/plan.md": "A plan.\n" });
  const s301 = commit(dir, "test(S-301): the thing", {
    [testFile("S-301")]: "// a\n",
    "tests/fixtures/locked/S-301/one.txt": "1\n",
  });
  const status = commit(dir, "chore(S-301): status", { "docs/status.md": "Specified.\n" });
  const s303 = commit(dir, "test(S-303): a third thing", { [testFile("S-303")]: "// c\n" });
  const head = commit(dir, "docs: a note", { "docs/note.md": "A note.\n" });
  return { dir, at: { base, s302, plan, s301, status, s303, head } };
}

const lineOf = (commitHash: string, change: Record<string, unknown> = {}) => ({
  kind: "review_round",
  story: "S-301",
  round: 1,
  stage: "oracle",
  reviewer: "clean-context",
  commit: commitHash,
  blocking: 0,
  follow_up: 0,
  at: "2026-12-20T10:00:00.000Z",
  ...change,
});

const ledgerText = (lines: Array<object | string>) =>
  lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join("");

const setLedger = (dir: string, lines: Array<object | string>) =>
  write(dir, { [LEDGER]: ledgerText(lines) });

const statusOf = (dir: string, id: string) =>
  /^status: (\S+)$/m.exec(readFileSync(join(dir, storyFile(id)), "utf8"))?.[1];

/** The move is refused, and the story file stays as it was. */
function refused(dir: string, id = "S-301", ...more: string[]): string {
  const before = readFileSync(join(dir, storyFile(id)));
  const r = spl(dir, "move", id, "in_progress", ...more);
  expect(r.status, r.out).toBe(1);
  expect(readFileSync(join(dir, storyFile(id)))).toEqual(before);
  expect(statusOf(dir, id)).toBe("specified");
  expect(r.out).toContain("oracle_review");
  return r.out;
}

/** The move is refused with a message that names the spec commit and how to record the review. */
function refusedFor(dir: string, spec: string, id = "S-301", ...more: string[]): void {
  const out = refused(dir, id, ...more);
  expect(out).toContain(spec.slice(0, 7));
  expect(out).toMatch(/spl ledger add-review\b[^\n]*--stage oracle\b/);
}

function moved(dir: string, id = "S-301", from = "specified"): void {
  const before = readFileSync(join(dir, storyFile(id)), "utf8");
  const r = spl(dir, "move", id, "in_progress");
  expect(r.status, r.out).toBe(0);
  const after = before.replace(`status: ${from}\n`, "status: in_progress\n");
  expect(after).not.toBe(before);
  expect(readFileSync(join(dir, storyFile(id)), "utf8")).toBe(after);
}

/** The full hash of the spec commit that `spl check dod` names. */
function dodSpec(dir: string, id: string): string {
  const r = spl(dir, "check", "dod", id);
  const short = /the spec commit ([0-9a-f]{7,40})\b/.exec(r.out)?.[1];
  expect(short, r.out).toBeDefined();
  return git(dir, "rev-parse", `${short}^{commit}`);
}

const record = (dir: string, story: string, hash: string, blocking = "0") => {
  const r = spl(
    dir,
    ...["ledger", "add-review", "--stage", "oracle", "--story", story, "--commit", hash],
    ...["--round", "1", "--reviewer", "clean-context", "--blocking", blocking, "--follow-up", "2"],
  );
  expect(r.status, r.out).toBe(0);
};

/* ---------------------------------------------------------------- AC1 */

describe("S-058 AC1: a specified story starts only with a review of its spec commit", () => {
  it("moves each story once spl ledger add-review recorded the review of its own spec commit", () => {
    const { dir, at } = repo();
    refusedFor(dir, at.s301, "S-301");
    refusedFor(dir, at.s302, "S-302");
    record(dir, "S-302", at.s302);
    refusedFor(dir, at.s301, "S-301");
    moved(dir, "S-302");
    record(dir, "S-301", at.s301);
    const ledger = readFileSync(join(dir, LEDGER));
    moved(dir, "S-301");
    expect(readFileSync(join(dir, LEDGER))).toEqual(ledger);
  });

  const near: Array<[string, (at: Repo["at"]) => object]> = [
    ["another story, for this story's commit", (at) => lineOf(at.s301, { story: "S-302" })],
    ["another story, for its own commit", (at) => lineOf(at.s302, { story: "S-302" })],
    ["the pr stage", (at) => lineOf(at.s301, { stage: "pr" })],
    ["another kind of line", (at) => lineOf(at.s301, { kind: "review" })],
    ["HEAD", (at) => lineOf(at.head)],
    ["the commit before the spec commit", (at) => lineOf(at.plan)],
    ["the commit after the spec commit", (at) => lineOf(at.status)],
    ["the first commit under tests/acceptance", (at) => lineOf(at.s302)],
    ["the last commit under tests/acceptance", (at) => lineOf(at.s303)],
    ["the merge base with main", (at) => lineOf(at.base)],
    [
      "a commit that starts like the spec commit",
      (at) => lineOf(at.s301.slice(0, 7).padEnd(40, at.s301[7] === "0" ? "1" : "0")),
    ],
  ];
  it.each(near)("does not count a line for %s", (_, line) => {
    const { dir, at } = repo();
    setLedger(dir, [line(at)]);
    refusedFor(dir, at.s301);
  });

  it("refuses with no ledger, an empty one and all those lines, wherever they stand", () => {
    const { dir, at } = repo();
    expect(existsSync(join(dir, LEDGER))).toBe(false);
    refusedFor(dir, at.s301);
    setLedger(dir, []);
    refusedFor(dir, at.s301);
    const others = near.map(([, line]) => line(at));
    setLedger(dir, others);
    refusedFor(dir, at.s301);
    for (const lines of [
      [lineOf(at.s301), ...others],
      [...others, lineOf(at.s301)],
      [...others.slice(0, 4), lineOf(at.s301, { round: 3, blocking: 2 }), ...others.slice(4)],
    ]) {
      write(dir, { [storyFile("S-301")]: storyText("S-301", "specified") });
      setLedger(dir, lines);
      moved(dir);
    }
  });

  it("is not replaced by --confirm", () => {
    const { dir, at } = repo();
    refusedFor(dir, at.s301, "S-301", "--confirm", "oracle_review");
  });

  it("reads the project that --dir names", () => {
    const { dir, at } = repo();
    const other = repo();
    setLedger(other.dir, [lineOf(at.s301), lineOf(other.at.s301)]);
    refusedFor(other.dir, at.s301, "S-301", "--dir", dir);
    expect(statusOf(dir, "S-301")).toBe("specified");
    setLedger(dir, [lineOf(at.s301)]);
    const r = spl(tmpdir(), "move", "S-301", "in_progress", "--dir", dir);
    expect(r.status, r.out).toBe(0);
    expect(statusOf(dir, "S-301")).toBe("in_progress");
    expect(statusOf(other.dir, "S-301")).toBe("specified");
  });

  /** Histories whose spec commit a rule of thumb misses, with the other commits it could name. */
  const histories: Array<[string, () => { dir: string; spec: string; others: string[] }]> = [
    [
      "only fixtures, with another subject",
      () => {
        const { dir } = start();
        const spec = commit(dir, "chore: data for later", {
          "tests/fixtures/locked/S-301/two.txt": "2\n",
        });
        const later = commit(dir, "test(S-301): the thing", { [testFile("S-301")]: "// a\n" });
        return { dir, spec, others: [later] };
      },
    ],
    [
      "tests under another protected folder",
      () => {
        const { dir } = start(workflow("oracle_review", ["checks/agreed"]));
        const first = commit(dir, "test(S-301): a draft", { [testFile("S-301")]: "// a\n" });
        const spec = commit(dir, "test(S-301): the thing", {
          "checks/agreed/S-301.a.ts": "// a\n",
        });
        const later = commit(dir, "docs: a note", { "docs/note.md": "A note.\n" });
        return { dir, spec, others: [first, later] };
      },
    ],
    [
      "tests that came with a merge",
      () => {
        const { dir } = start();
        git(dir, "checkout", "-q", "-b", "side");
        const spec = commit(dir, "test(S-301): the thing", { [testFile("S-301")]: "// a\n" });
        git(dir, "checkout", "-q", "s-301-work");
        const own = commit(dir, "docs: a note", { "docs/note.md": "A note.\n" });
        git(dir, "merge", "-q", "--no-ff", "-m", "test(S-301): join", "side");
        return { dir, spec, others: [own, git(dir, "rev-parse", "HEAD")] };
      },
    ],
    [
      "a project in a folder of its repository",
      () => {
        const top = tempDir();
        git(top, "init", "-q", "-b", "main");
        commit(top, "chore: base", { "readme.txt": "Two projects.\n" });
        const inside = (files: Files) =>
          Object.fromEntries(Object.entries(files).map(([k, v]) => [`apps/one/${k}`, v]));
        commit(top, "chore: one", inside(projectFiles(GATED)));
        const outer = commit(top, "test(S-301): not this one", { [testFile("S-301")]: "// z\n" });
        const spec = commit(
          top,
          "test(S-301): the thing",
          inside({ [testFile("S-301")]: "// a\n" }),
        );
        return { dir: join(top, "apps/one"), spec, others: [outer] };
      },
    ],
  ];
  it.each(histories)("finds the spec commit that spl check dod names: %s", (_, build) => {
    const { dir, spec, others } = build();
    expect(dodSpec(dir, "S-301")).toBe(spec);
    setLedger(
      dir,
      others.map((o) => lineOf(o)),
    );
    refusedFor(dir, spec);
    setLedger(dir, [lineOf(spec)]);
    moved(dir);
  });

  it("asks for the review again when the branch was rebuilt", () => {
    const { dir, at } = repo();
    setLedger(dir, [lineOf(at.s301)]);
    git(dir, "checkout", "-q", "-B", "s-301-work", at.base);
    commit(dir, "chore: first", { "docs/first.md": "First.\n" });
    git(dir, "cherry-pick", at.s301);
    const spec = git(dir, "rev-parse", "HEAD");
    expect(spec).not.toBe(at.s301);
    refusedFor(dir, spec);
    record(dir, "S-301", spec);
    moved(dir);
  });

  const unread: Array<[string, (spec: string) => string]> = [
    ["a cut line", (spec) => JSON.stringify(lineOf(spec)).slice(0, -1)],
    ["a short hash", (spec) => JSON.stringify(lineOf(spec.slice(0, 7)))],
    ["a hash in capitals", (spec) => JSON.stringify(lineOf(spec.toUpperCase()))],
    ["no commit", (spec) => JSON.stringify(lineOf(spec, { commit: undefined }))],
    ["a ref in place of the commit", () => JSON.stringify(lineOf("HEAD"))],
    ["a round that is a word", (spec) => JSON.stringify(lineOf(spec, { round: "one" }))],
  ];
  it.each(unread)("refuses for a line that is damaged, next to a good one too: %s", (_, line) => {
    const { dir, at } = repo();
    const good = lineOf(at.s301);
    for (const lines of [[line(at.s301)], [good, line(at.s301)], [line(at.s301), good]]) {
      setLedger(dir, lines);
      refusedFor(dir, at.s301);
    }
  });

  it("passes over a wrong line of another kind, and a kind that it does not know", () => {
    const { dir, at } = repo();
    const others = ['{"kind":"run","story":"S-301"}', '{"kind":"later","story":7}'];
    setLedger(dir, others);
    refusedFor(dir, at.s301);
    setLedger(dir, [...others, lineOf(at.s301), ...others]);
    moved(dir);
  });

  it("refuses when git cannot give the spec commit, whatever the ledger holds", () => {
    const { dir, at } = repo();
    const lines = Object.values(at).map((hash) => lineOf(hash));
    const confirmed = ["S-301", "--confirm", "oracle_review"];
    setLedger(dir, lines);

    // A shallow clone, whose only commit seems to add every file.
    const shallow = join(tempDir(), "clone");
    git(dir, "clone", "-q", "--depth", "1", `file://${dir}`, shallow);
    setLedger(shallow, lines);
    refused(shallow, ...confirmed);

    // No repository at all.
    renameSync(join(dir, ".git"), join(dir, "not-git"));
    refused(dir, ...confirmed);

    // A story whose tests were written and not committed.
    const { dir: early, base } = start();
    write(early, { [testFile("S-301")]: "// a\n" });
    setLedger(early, [lineOf(base)]);
    refused(early, ...confirmed);
  });

  it("refuses when the ledger is not a file", () => {
    const { dir, at } = repo();
    mkdirSync(join(dir, LEDGER));
    refusedFor(dir, at.s301);
  });

  it("changes nothing for a workflow whose move has no such gate", () => {
    const dir = tempDir();
    write(dir, projectFiles(workflow("")));
    moved(dir);
    expect(existsSync(join(dir, LEDGER))).toBe(false);
    const plain = repo(workflow("").replace(/^ {2}oracle_review: .*\n/m, "")).dir;
    moved(plain);
  });

  it("asks for nothing on the other moves of a workflow that has it", () => {
    const { dir } = repo();
    moved(dir, "S-303", "in_review");
    for (const [id, to] of [
      ["S-303", "verified"],
      ["S-303", "in_review"],
      ["S-304", "specified"],
    ] as const) {
      const r = spl(dir, "move", id, to);
      expect(r.status, r.out).toBe(0);
    }
  });
});

/* ---------------------------------------------------------------- AC2 */

describe("S-058 AC2: a review that found something", () => {
  const STRICT = "tests/acceptance/S-301.gaps-strict.test.ts";
  const EXTRA = "tests/fixtures/locked/S-301/gaps/data.txt";
  const strengthen = (dir: string) =>
    commit(dir, "test(S-301): strengthen the oracle with reviewer-written acceptance tests", {
      [STRICT]: "// stricter\n",
      [EXTRA]: "3\n",
    });

  it.each([
    ["before", true],
    ["after", false],
  ])("starts with the strict files committed %s the record, and locks them", (_, before) => {
    const { dir, at } = repo();
    let strict = before ? strengthen(dir) : "";
    refusedFor(dir, at.s301);
    record(dir, "S-301", at.s301, "2");
    git(dir, "add", LEDGER);
    git(dir, "commit", "-q", "-m", "chore(S-301): record the review");
    if (!before) strict = strengthen(dir);
    moved(dir);
    git(dir, "commit", "-q", "-a", "-m", "chore(S-301): in_progress");

    const done = spl(dir, "check", "dod", "S-301");
    expect(done.status, done.out).toBe(0);
    expect(done.out).toContain(strict.slice(0, 7));

    for (const file of [STRICT, EXTRA]) {
      write(dir, { [file]: "other\n" });
      const open = spl(dir, "check", "dod", "S-301");
      expect(open.status, open.out).toBe(1);
      expect(open.out).toContain(file);
      git(dir, "checkout", "-q", "--", file);
    }
    git(dir, "rm", "-q", STRICT);
    git(dir, "commit", "-q", "-m", "test(S-301): drop a file");
    const gone = spl(dir, "check", "dod", "S-301");
    expect(gone.status, gone.out).toBe(1);
    expect(gone.out).toContain(STRICT);
  });

  it("does not count a review recorded for the commit of the strict files", () => {
    const { dir, at } = repo();
    const strict = strengthen(dir);
    record(dir, "S-301", strict);
    refusedFor(dir, at.s301);
    record(dir, "S-301", at.s301);
    moved(dir);
  });
});

/* ---------------------------------------------------------------- AC3 */

/** The text on one line, without emphasis or code marks. */
const flat = (text: string) => text.replace(/[*`]/g, "").replace(/\s+/g, " ").trim();

/** Paragraphs and list items outside fences, each on one line. */
function units(markdown: string): string[] {
  const out: string[] = [];
  let open = false;
  let fence = false;
  for (const line of markdown.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    else if (fence) continue;
    else if (line.trim() === "" || /^#+ /.test(line)) open = false;
    else if (open && !/^(?:[-*+]|\d+[.)])\s/.test(line)) out[out.length - 1] += ` ${line}`;
    else {
      out.push(line);
      open = true;
    }
  }
  return out.map(flat);
}

const fences = (markdown: string) =>
  [...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1] ?? "");

/** The part of the reviewer agent about the oracle review: the text below that heading. */
const reviewPart = (agent: string) =>
  /^###? Oracle review\b[^\n]*\n([\s\S]*?)(?=^##? |(?![\s\S]))/im.exec(agent)?.[1] ?? "";

/** What the reviewer agent lacks of AC3; empty when it holds. */
function agentLacks(agent: string): string[] {
  const out: string[] = [];
  const part = units(reviewPart(agent));
  const need = (what: string, ok: boolean) => {
    if (!ok) out.push(what);
  };
  const some = (...patterns: RegExp[]) => part.some((u) => patterns.every((p) => p.test(u)));
  need("the mode", part.length > 0);
  need("its inputs", some(/\binputs are the story\b[^.]*\band its spec commit\b/i));
  need(
    "the wrong implementations",
    some(/\bwrong implementations?\b[^.]*\bthe locked tests let through\b/i, /\bname each one\b/i),
  );
  need(
    "a strict test for each",
    some(/\bwrite a strict(?:er)? test\b[^.:]*\b(?:for each one|for each|kills it)\b/i),
  );
  need("a verdict", some(/\bgive a verdict\b/i, /\bapprove\b/, /\bchanges requested\b/));
  const report = fences(agent).filter((f) => /^Spec commit: </m.test(f));
  need(
    "a report with the verdict and the wrong implementations",
    report.length === 1 &&
      /^Verdict: .*\bapprove\b.*\bchanges requested\b/m.test(report[0] ?? "") &&
      /^Wrong implementations\b[^\n]*:\n- </m.test(report[0] ?? ""),
  );
  return out;
}

/** The numbered steps of the skill's Steps section, each on one line. */
const steps = (skill: string) =>
  units(/^## Steps\n([\s\S]*?)^## /m.exec(skill)?.[1] ?? "").filter((u) => /^\d+\. /.test(u));

/** What the `start` skill lacks of AC3; empty when it holds. */
function skillLacks(skill: string): string[] {
  const out: string[] = [];
  const all = units(skill);
  const need = (what: string, ok: boolean) => {
    if (!ok) out.push(what);
  };
  const list = steps(skill);
  const at = (state: string) =>
    list.flatMap((s, i) => (new RegExp(`spl move \\$0 ${state}\\b`).test(s) ? [i] : []));
  const [specified = [], started = []] = [at("specified"), at("in_progress")];
  const [first = -1, second = -1] = [specified[0], started[0]];
  const one = specified.length === 1 && started.length === 1;
  need("one step for each move, in order", one && first < second);
  // The stop comes after the move, in its step or in one before the next move.
  const move = (list[first] ?? "").split("spl move $0 specified")[1] ?? "";
  const between = [move, ...list.slice(first + 1, second)].join(" ");
  need("the stop after specified", /\bstop\b/i.test(between.replace(/\bnot stop\b/gi, "")));
  need(
    "where it resumes",
    /\bresume\b/i.test(list[second] ?? "") &&
      all.some(
        (u) => /\bspecified\b[^.]*\bresume at step (\d+)\b/i.exec(u)?.[1] === `${second + 1}`,
      ),
  );
  need(
    "who runs the review",
    all.some(
      (u) =>
        /\boracle review\b/i.test(u) &&
        /\bsession that is neither (?:yours|the writer's) nor one (?:that )?(?:you|the writer) started \(ADR 0*8\)/i.test(
          u,
        ),
    ),
  );
  need(
    "no step that starts the reviewer",
    !list
      .flatMap((step) => step.split(/(?<=[.;:]) /))
      .some(
        (c) =>
          /\b(?:use|start|run|ask)\b.*\breviewer\b/i.test(c) && !/\b(?:not|never|nor)\b/i.test(c),
      ),
  );
  need(
    "how it is recorded",
    all.some((u) => /\brecord\b/i.test(u) && /\bspl ledger add-review --stage oracle\b/.test(u)),
  );
  return out;
}

/** The text with one piece changed; the piece must be there. */
function change(text: string, from: string | RegExp, to: string): string {
  const next = text.replace(from, () => to);
  expect(next, `${String(from)} is not in the text`).not.toBe(text);
  return next;
}

describe("S-058 AC3: the reviewer agent and the start skill", () => {
  const AGENT = readFileSync("plugin/agents/reviewer.md", "utf8");
  const SKILL = readFileSync("plugin/skills/start/SKILL.md", "utf8");

  it("gives the reviewer a mode for the oracle review", () => {
    expect(agentLacks(AGENT)).toEqual([]);
  });

  it("makes the start skill stop for the review and resume after it", () => {
    expect(skillLacks(SKILL)).toEqual([]);
  });

  const agents: Array<[string, string | RegExp, string]> = [
    ["the mode", /^(###? Oracle review)\b/im, "### Another review"],
    ["its inputs", /\binputs are the story\b/, "inputs are the diff, the story"],
    ["the wrong implementations", /\bthe locked tests let through\b/, "you can think of"],
    ["a strict test for each", /\b[Ww]rite a strict/, "Think of a strict"],
    ["a verdict", /\bGive a verdict\b/, "Give an opinion"],
    ["a report with the verdict and the wrong implementations", /^Spec commit: </m, "Commit: <"],
  ];
  it.each(agents)("reports an agent without: %s", (what, from, to) => {
    const part = reviewPart(AGENT);
    const target = what === "the mode" || what.startsWith("a report") ? AGENT : part;
    const changed = change(target, from, to);
    expect(agentLacks(target === part ? AGENT.replace(part, () => changed) : changed)).toContain(
      what,
    );
  });

  it("reports the skill as it was, with both moves in one step", () => {
    const step = SKILL.split("\n").find((l) => /^\d+\. .*`spl move \$0 specified/.test(l)) ?? "";
    const next = SKILL.split("\n").find((l) => /^\d+\. .*`spl move \$0 in_progress`/.test(l)) ?? "";
    expect(step).not.toBe("");
    expect(next).not.toBe(step);
    const old = `${/^\d+\. /.exec(step)?.[0]}Run \`spl move $0 specified\`, then \`spl move $0 in_progress\`.`;
    const lacks = skillLacks(change(change(SKILL, step, old), `${next}\n`, ""));
    expect(lacks).toContain("one step for each move, in order");
  });

  const skills: Array<[string, RegExp, string]> = [
    [
      "no step that starts the reviewer",
      /(?=\n\d+\. [^\n]*spl move \$0 in_progress)/,
      " Use the `sprintloop:reviewer` agent to look at them.",
    ],
    ["the stop after specified", /(?<=--confirm oracle_locked`[^\n]*)\bstop\b/, "go on"],
    ["where it resumes", /\bresume at step \d+\b/, "resume at step 1"],
    ["who runs the review", /\bneither (yours|the writer's) nor one\b/, "yours or one"],
    ["how it is recorded", /spl ledger add-review --stage oracle/, "spl ledger add-review"],
  ];
  it.each(skills)("reports a skill without: %s", (what, from, to) => {
    expect(skillLacks(change(SKILL, from, to))).toContain(what);
  });
});

/* ---------------------------------------------------------------- AC4 */

describe("S-058 AC4: this repository's workflow and the template", () => {
  const OWN = readFileSync(".sprint/workflow.yaml", "utf8");

  it("declares the gate on that move alone, the same in both files", () => {
    expect(readFileSync("templates/sprint/workflow.yaml", "utf8")).toBe(OWN);
    const data = parse(OWN) as {
      gates: Record<string, unknown>;
      transitions: Array<{ from: string; to: string; gates: string[] }>;
    };
    expect(data.gates).toHaveProperty("oracle_review");
    const guarded = data.transitions.filter((t) => t.gates.includes("oracle_review"));
    expect(guarded.map((t) => [t.from, t.to])).toEqual([["specified", "in_progress"]]);
  });

  it("refuses the move without the review, and makes it with one", () => {
    const { dir, at } = repo(OWN);
    refusedFor(dir, at.s301, "S-301", "--confirm", "oracle_review");
    record(dir, "S-301", at.s301);
    moved(dir);
  });
});
