import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import { excludedFromSize, lineBreaks, measure } from "../../../../src/gates/pr/size.js";

describe("excludedFromSize (ADR 0009)", () => {
  it("leaves out tests, docs, root Markdown, .sprint and the root lockfile", () => {
    for (const path of [
      "tests/unit/a.test.ts",
      "tests/fixtures/locked/S-001/x.md",
      "docs/adr/0009.md",
      "README.md",
      "CLAUDE.md",
      ".sprint/stories/S-001.md",
      "package-lock.json",
    ]) {
      expect(excludedFromSize(path), path).toBe(true);
    }
  });

  it("counts everything else", () => {
    for (const path of [
      "src/a.ts",
      "plugin/agents/x.md",
      "templates/sprint/workflow.yaml",
      "src/README.md",
      "package.json",
      ".github/workflows/ci.yml",
      "action/action.yml",
      "tests.ts",
      "docs.md.ts",
      "sub/package-lock.json",
    ]) {
      expect(excludedFromSize(path), path).toBe(false);
    }
  });
});

describe("lineBreaks (S-021)", () => {
  it("counts LF, a lone CR, U+2028 and U+2029, and CRLF once", () => {
    expect(lineBreaks("")).toBe(0);
    expect(lineBreaks("a\nb\n")).toBe(2);
    expect(lineBreaks("a\rb\r")).toBe(2);
    expect(lineBreaks("a\r\nb\r\n")).toBe(2);
    expect(lineBreaks("a b c")).toBe(2);
    expect(lineBreaks("\r\r\n\n")).toBe(3);
  });
});

describe("measure (S-087)", () => {
  it("compares a commit with a tree in another object folder, by the commit's attributes", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-size-"));
    try {
      const vars = { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(dir, "more") };
      const git = (env: NodeJS.ProcessEnv, ...args: string[]) =>
        execFileSync("git", args, { cwd: dir, env: { ...process.env, ...env }, encoding: "utf8" });
      const add = (files: Record<string, string>, env: NodeJS.ProcessEnv = {}) => {
        for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
        git(env, "add", ...Object.keys(files));
        return git(env, "write-tree").trim();
      };
      git({}, "init", "-q");
      mkdirSync(join(dir, "more"));
      const base = add({ ".gitattributes": "one.ts -diff\n", "two.ts": "a\nb\n" });
      const head = add(
        { ".gitattributes": "*.ts -diff\n", "one.ts": "1\n2\n3\n", "two.ts": "a\nc\rd\n" },
        { GIT_OBJECT_DIRECTORY: join(dir, "more"), GIT_ALTERNATE_OBJECT_DIRECTORIES: "" },
      );
      // Two lines of .gitattributes, one for the marked file, one out and two in for the other.
      expect(measure(new Git(dir, undefined, vars), base, head).code).toBe(6);
      expect(() => measure(new Git(dir), base, head)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
