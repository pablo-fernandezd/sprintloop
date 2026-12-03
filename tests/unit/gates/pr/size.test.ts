import { describe, expect, it } from "vitest";
import { excludedFromSize, lineBreaks } from "../../../../src/gates/pr/size.js";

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
