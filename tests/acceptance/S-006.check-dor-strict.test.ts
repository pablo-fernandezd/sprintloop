// Stronger acceptance tests for S-006, written by the clean-context reviewer of PR #35.
// They add to S-006.check-dor.test.ts; that file stays as it is.
// Locked oracle: do not edit while S-006 is in progress.
//
// Same conventions as S-006.check-dor.test.ts: the checks rest on outcomes (exit codes, file
// bytes, which items and ids appear, and on which lines), never on the wording of a message. A
// missing item is recognised by a key: the criterion item names "Given/When/Then", the risk item
// names "risk", the scope item names "scope.include", an unresolved dependency names its id.
//
// Each case builds its own project in a temp dir whose name is masked: the `strict` fixture
// (workflow.yaml with the dor gate on backlog -> refined, epic E1) plus the story files the case
// writes. Every story has a valid risk and a non-empty scope.include, so only the criteria or the
// dependencies decide whether it is ready.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const STRICT = "tests/fixtures/locked/S-006/strict";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A story file: valid front matter, a Story section, then `criteria` under the criteria heading. */
function story(id: string, criteria: string, extra: { status?: string; deps?: string[] } = {}) {
  return [
    "---",
    `id: ${id}`,
    `title: "Strict fixture ${id}"`,
    "epic: E1",
    `status: ${extra.status ?? "backlog"}`,
    "risk: low",
    "sprint: 1",
    `depends_on: [${(extra.deps ?? []).join(", ")}]`,
    "scope:",
    "  include:",
    '    - "src/**"',
    "---",
    "",
    "## Story",
    "",
    "As a maintainer, I want a fixture, so that the check is exercised.",
    "",
    "## Acceptance criteria",
    "",
    criteria,
    "",
  ].join("\n");
}

/** Copies the strict fixture and writes `files` (story id -> text) under .sprint/stories/. */
function project(files: Record<string, string>, eol: "\n" | "\r\n" = "\n"): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s006-strict-"));
  dirs.push(dir);
  cpSync(STRICT, dir, { recursive: true });
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  for (const [id, text] of Object.entries(files)) {
    writeFileSync(join(dir, ".sprint", "stories", `${id}.md`), text.replace(/\r?\n/g, eol));
  }
  return dir;
}

/** Runs spl on `dir`. Lines are trimmed, blank ones dropped and the temp dir name masked. */
function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args, "--dir", dir], {
    encoding: "utf8",
  });
  const out = `${r.stdout}${r.stderr}`.split(basename(dir)).join("<dir>");
  const lines = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return { code: r.status, out, lines };
}

/** Every file under `.sprint/`, byte for byte (latin1 keeps one character per byte). */
function snapshot(root: string): Record<string, string> {
  const base = join(root, ".sprint");
  const files: Record<string, string> = {};
  for (const name of readdirSync(base, { recursive: true, encoding: "utf8" })) {
    const full = join(base, name);
    if (statSync(full).isFile()) files[name] = readFileSync(full).toString("latin1");
  }
  return files;
}

function status(root: string, id: string): unknown {
  const text = readFileSync(join(root, ".sprint", "stories", `${id}.md`), "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return (parse(match?.[1] ?? "") as { status?: unknown } | null)?.status;
}

const word = (name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`);

const ITEMS = {
  criterion: /Given\/When\/Then/,
  risk: /\brisk\b/i,
  scope: /\bscope\.include\b/,
} as const;
type Item = keyof typeof ITEMS;

/** A check that names `missing` items and `unresolved` ids, each on its own line, and nothing else. */
function expectMissing(lines: string[], missing: Item[], unresolved: string[], resolved: string[]) {
  const keys: RegExp[] = [...Object.values(ITEMS), ...unresolved.map(word)];
  const named = (key: RegExp) => lines.filter((line) => key.test(line));
  for (const item of Object.keys(ITEMS) as Item[]) {
    const hits = named(ITEMS[item]);
    if (missing.includes(item)) {
      expect(hits, `${item} is missing and must be listed`).not.toEqual([]);
    } else {
      expect(hits, `${item} is set and must not be listed`).toEqual([]);
    }
  }
  for (const id of unresolved) {
    expect(named(word(id)), `${id} is unresolved and must be listed`).not.toEqual([]);
  }
  for (const id of resolved) expect(named(word(id)), `${id} is resolved`).toEqual([]);
  for (const line of lines) {
    expect(keys.filter((key) => key.test(line)).length, line).toBeLessThanOrEqual(1);
  }
}

/** spl check dor exits 0, then spl move takes the story to refined and touches only its file. */
function expectReady(dir: string, id: string) {
  const before = snapshot(dir);
  const check = spl(dir, "check", "dor", id);
  expect(check.code, check.out).toBe(0);
  expect(snapshot(dir)).toEqual(before);
  const moved = spl(dir, "move", id, "refined");
  expect(moved.code, moved.out).toBe(0);
  expect(status(dir, id)).toBe("refined");
  const file = join("stories", `${id}.md`);
  expect({ ...snapshot(dir), [file]: "" }).toEqual({ ...before, [file]: "" });
}

/** spl check dor exits 1 and lists only the criterion item; spl move refuses and lists it too. */
function expectNoCriterion(dir: string, id: string) {
  const before = snapshot(dir);
  const check = spl(dir, "check", "dor", id);
  expect(check.code, check.out).toBe(1);
  expectMissing(check.lines, ["criterion"], [], []);
  expect(snapshot(dir)).toEqual(before);
  const moved = spl(dir, "move", id, "refined");
  expect(moved.code, moved.out).toBe(1);
  expect(snapshot(dir)).toEqual(before);
  expectMissing(moved.lines, ["criterion"], [], []);
  const itemLines = check.lines.filter((line) => ITEMS.criterion.test(line));
  for (const line of itemLines) expect(moved.lines).toContain(line);
}

describe("S-006 AC2 (strict): a criterion that only names the format is not Given/When/Then", () => {
  it.each([
    { why: "a TODO", criteria: "- **AC1.** TODO: write this as Given/When/Then." },
    { why: "a TBD with spaces", criteria: "- **AC1.** TBD (Given / When / Then)" },
    {
      why: "an HTML comment",
      criteria: "<!-- Write each as: Given <context>, When <action>, Then <outcome>. -->",
    },
    { why: "the format's name", criteria: "- **AC1.** Given-When-Then is a format." },
  ])("$why: spl check dor exits 1 and spl move refuses", ({ criteria }) => {
    const dir = project({ "S-151": story("S-151", criteria) });
    expectNoCriterion(dir, "S-151");
  });

  it("template steps with ellipses or brackets: spl check dor exits 1 and spl move refuses", () => {
    const dir = project({
      "S-171": story("S-171", "- **AC1.** Given ..., When ..., Then ..."),
      "S-172": story("S-172", "- **AC1.** Given …, When …, Then …"),
      "S-173": story("S-173", "- **AC1.** Given [context], When [action], Then [outcome]."),
    });
    for (const id of ["S-171", "S-172", "S-173"]) expectNoCriterion(dir, id);
  });
});

describe("S-006 AC1/AC2 (strict): criteria under deeper sub-headings", () => {
  it("are not merged across a sub-heading: neither half is Given/When/Then", () => {
    const criteria = [
      "### AC1",
      "Given a story, Then it is known.",
      "### AC2",
      "When I run it, Then it passes.",
    ].join("\n");
    const dir = project({ "S-152": story("S-152", criteria) });
    expectNoCriterion(dir, "S-152");
  });

  it("still count when each one is complete", () => {
    const criteria = [
      "### AC1",
      "Given a story, When I run it, Then it passes.",
      "### AC2",
      "Given a second story, When I run it, Then it passes too.",
    ].join("\n");
    const dir = project({ "S-153": story("S-153", criteria) });
    expectReady(dir, "S-153");
  });
});

describe("S-006 AC1/AC2 (strict): Given, When and Then in that order, in any case", () => {
  it("is not ready when they come as Then ... When ... Given", () => {
    const criteria = "- **AC1.** Then it passes, When I run it, Given a story.";
    const dir = project({ "S-154": story("S-154", criteria) });
    expectNoCriterion(dir, "S-154");
  });

  it.each([
    { why: "lower case", criteria: "- **AC1.** given a story, when I run it, then it passes." },
    { why: "upper case", criteria: "- **AC1.** GIVEN a story, WHEN I run it, THEN it passes." },
  ])("is ready in $why", ({ criteria }) => {
    const dir = project({ "S-155": story("S-155", criteria) });
    expectReady(dir, "S-155");
  });
});

describe("S-006 AC1/AC2 (strict): list items and keyword styles", () => {
  const halves = [
    "- **AC1.** Given a user, Then they see the page.",
    "- **AC2.** When they log in, Then they are welcomed.",
  ];
  it.each([
    { why: "nested under a group item", criteria: ["- Login", ...halves.map((h) => `  ${h}`)] },
    { why: "in a list indented by two spaces", criteria: halves.map((h) => `  ${h}`) },
  ])("separate criteria $why are not merged: neither is Given/When/Then", ({ criteria }) => {
    const dir = project({ "S-158": story("S-158", criteria.join("\n")) });
    expectNoCriterion(dir, "S-158");
  });

  it.each([
    ["bold keywords", "- **Given** a story, **When** I run it, **Then** it passes."],
    ["a colon after each keyword", "- Given: a story. When: I run it. Then: it passes."],
    ["an option after When", "- Given a CLI, When -v is passed, Then it prints the version."],
  ])("is ready with %s", (_why, criteria) => {
    const dir = project({ "S-159": story("S-159", criteria) });
    expectReady(dir, "S-159");
  });
});

describe("S-006 AC1/AC2 (strict): a story with Windows (CRLF) line endings", () => {
  it("is ready with a Given/When/Then criterion split across lines", () => {
    const criteria = [
      "- **AC1.** Given a story with Windows line endings,",
      "  When I run it,",
      "  Then it passes.",
    ].join("\n");
    const dir = project({ "S-156": story("S-156", criteria) }, "\r\n");
    expect(readFileSync(join(dir, ".sprint", "stories", "S-156.md"), "utf8")).toContain("\r\n");
    expectReady(dir, "S-156");
  });

  it("is not ready when Given/When/Then appears only outside the criteria section", () => {
    const criteria = [
      "- **AC1.** Given a story, Then it is known.",
      "",
      "## Notes",
      "",
      "Given a note, When it is read, Then it is still not a criterion.",
    ].join("\n");
    const dir = project({ "S-157": story("S-157", criteria) }, "\r\n");
    expectNoCriterion(dir, "S-157");
  });
});

describe("S-006 AC2 (strict): a dependency whose story file is invalid", () => {
  // The project fails `spl validate`, so spl move refuses it before any gate runs; only
  // spl check dor can show how the dependency is judged.
  it("is not resolved, even when its file says merged or done", () => {
    const dir = project({
      "S-161": story("S-161", "- **AC1.** Given a story, When I run it, Then it passes.", {
        deps: ["S-162", "S-163", "S-165"],
      }),
      // Invalid against the schema (sprint is not a number), status merged.
      "S-162": story("S-162", "- **AC1.** Given a, When b, Then c.", {
        status: "merged",
      }).replace("sprint: 1", "sprint: soon"),
      // Not YAML at all (unclosed quote), status done.
      "S-163": '---\nid: S-163\nstatus: done\ntitle: "Unclosed\n---\n\n## Story\n\nBroken.\n',
      "S-165": story("S-165", "- **AC1.** Given a, When b, Then c.", { status: "merged" }),
    });
    expect(spl(dir, "validate").code, "the project must fail spl validate").not.toBe(0);
    const before = snapshot(dir);
    const r = spl(dir, "check", "dor", "S-161");
    expect(r.code, r.out).toBe(1);
    expectMissing(r.lines, [], ["S-162", "S-163"], ["S-165"]);
    expect(snapshot(dir)).toEqual(before);
  });
});
