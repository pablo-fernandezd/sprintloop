// Stronger acceptance tests for S-004, written by the clean-context reviewer of PR #30.
// They add to S-004.validate.test.ts; that file stays as it is.
// Locked oracle: do not edit while S-004 is in progress.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const FIXTURES = "tests/fixtures/locked/S-004";

interface Result {
  code: number | null;
  out: string;
}

function spl(...args: string[]): Result {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** The non-blank lines of the output. */
const lines = (out: string) => out.split(/\r?\n/).filter((line) => line.trim() !== "");

/** Removes every file path (any token ending in .md), so an id or a word cannot come from a path. */
const withoutPaths = (text: string) => text.replace(/\S*\.md\b/g, "");

/** The base names of the Markdown files that the output mentions. */
const filesNamed = (out: string) => [...new Set(out.match(/[\w.-]+\.md\b/g) ?? [])].sort();

/** Words that say what is wrong with a field, without fixing the implementation's wording. */
const PROBLEM =
  /missing|required|absent|undefined|null|expected|must|should|valid|empty|unknown|unrecognized|not (?:set|present|found|given|allowed|a)|allowed|one of|number|integer/i;

/**
 * True when one output line mentions `story` (as an id or in its file path) and, outside any file
 * path, matches every pattern: the file, the field and the problem on the same line.
 */
function hasLine(out: string, story: string, ...patterns: RegExp[]): boolean {
  return lines(out).some(
    (line) => line.includes(story) && patterns.every((p) => p.test(withoutPaths(line))),
  );
}

/** "2 epics" or "epics: 2", but not "12 epics" or "2.5 epics". */
const count = (n: number, noun: string) =>
  new RegExp(`(?<![\\d.])${n} ${noun}\\b|\\b${noun}:? ${n}(?![\\d.])`, "i");

/** Copies a fixture into a temporary directory and rewrites its files, for encoding variants. */
function variant(fixture: string, rewrite: (path: string, text: string) => string): string {
  const root = mkdtempSync(join(tmpdir(), "spl-s004-"));
  cpSync(`${FIXTURES}/${fixture}`, root, { recursive: true });
  for (const entry of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/\.(md|yaml)$/.test(entry)) continue;
    const path = join(root, entry);
    writeFileSync(path, rewrite(entry, readFileSync(path, "utf8")));
  }
  return root;
}

const temporary: string[] = [];
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

describe("S-004 AC1 (strict): a valid .sprint directory", () => {
  it("exits 0 and reports the actual numbers: 2 epics and 3 stories", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/counts`);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(count(2, "epics"));
    expect(r.out).toMatch(count(3, "stories"));
  });

  it("accepts the same project with Windows (CRLF) line endings", () => {
    const dir = variant("counts", (_path, text) => text.replace(/\r?\n/g, "\r\n"));
    temporary.push(dir);
    const r = spl("validate", "--dir", dir);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(count(2, "epics"));
    expect(r.out).toMatch(count(3, "stories"));
  });

  it("accepts files that start with a UTF-8 byte order mark", () => {
    const dir = variant("counts", (path, text) => (path.endsWith(".md") ? `﻿${text}` : text));
    temporary.push(dir);
    const r = spl("validate", "--dir", dir);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(count(2, "epics"));
    expect(r.out).toMatch(count(3, "stories"));
  });
});

describe("S-004 AC2 (strict): stories with missing or invalid fields", () => {
  let r: Result = { code: null, out: "" };
  beforeAll(() => {
    r = spl("validate", "--dir", `${FIXTURES}/broken-fields`);
  });

  it("exits 1", () => {
    expect(r.code).toBe(1);
  });

  it("names S-051, the missing title and the problem on one line", () => {
    expect(hasLine(r.out, "S-051", /\btitle\b/, PROBLEM)).toBe(true);
  });

  it("names S-051, the invalid risk and the problem on one line", () => {
    expect(hasLine(r.out, "S-051", /\brisk\b/, PROBLEM)).toBe(true);
  });

  it("names S-053, a status the workflow does not define and the problem on one line", () => {
    expect(hasLine(r.out, "S-053", /\bstatus\b/, PROBLEM)).toBe(true);
  });

  it("names S-053, a sprint that is not a number and the problem on one line", () => {
    // Not preceded by "." or "/", so a ".sprint/" directory in a printed path does not count.
    expect(hasLine(r.out, "S-053", /(?<![\w./\\-])sprint\b/, PROBLEM)).toBe(true);
  });

  it("does not report the valid S-052, which depends on S-051, or the epic that lists them", () => {
    expect(r.out).not.toContain("S-052");
    expect(filesNamed(r.out)).toEqual(["S-051.md", "S-053.md"]);
  });
});

describe("S-004 AC3 (strict): a dependency on an id that does not exist", () => {
  it("exits 1 and names the missing id on the line of the story that depends on it", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/dangling-dep`);
    expect(r.code).toBe(1);
    expect(hasLine(r.out, "S-041", /S-049/)).toBe(true);
    expect(r.out).not.toContain("S-042");
  });
});

describe("S-004 AC3 (strict): dependency cycles of three and four stories", () => {
  let r: Result = { code: null, out: "" };
  beforeAll(() => {
    r = spl("validate", "--dir", `${FIXTURES}/rings`);
  });

  it("exits 1", () => {
    expect(r.code).toBe(1);
  });

  it.each([
    { name: "three stories", ids: ["S-011", "S-012", "S-013"] },
    { name: "four stories", ids: ["S-021", "S-022", "S-023", "S-024"] },
  ])("names every id of the cycle of $name outside file paths", ({ ids }) => {
    const text = withoutPaths(r.out);
    for (const id of ids) expect(text).toContain(id);
  });

  it("does not report S-032, which is outside every cycle", () => {
    expect(r.out).not.toContain("S-032");
  });
});

describe("S-004 AC3 (strict): a story that depends on itself", () => {
  it("exits 1 and names the story outside its file path", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/self-dep`);
    expect(r.code).toBe(1);
    expect(withoutPaths(r.out)).toContain("S-071");
    expect(r.out).not.toContain("S-072");
  });
});
