import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_BYTES, readSprintFile, sprintFiles } from "../../../../src/gates/sprint/file.js";

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-sprint-file-"));
  folder = join(root, ".sprint", "sprints");
  mkdirSync(folder, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("sprintFiles", () => {
  it("lists the sprint files by number and leaves other names out", () => {
    for (const name of [
      "sprint-10.md",
      "sprint-9.md",
      "README.md",
      "sprint-1.md.bak",
      "xsprint-2.md",
    ])
      writeFileSync(join(folder, name), "");
    expect(sprintFiles(folder).map((f) => f.name)).toEqual(["sprint-9.md", "sprint-10.md"]);
  });
});

describe("readSprintFile", () => {
  it("reads a file of exactly 1 MB and refuses a larger one", () => {
    const file = join(folder, "sprint-07.md");
    writeFileSync(file, "x".repeat(MAX_BYTES));
    expect(readSprintFile(root, "sprint-7")).toMatchObject({ name: "sprint-07.md", number: 7 });
    writeFileSync(file, "x".repeat(MAX_BYTES + 1));
    expect(() => readSprintFile(root, "sprint-7")).toThrow(/over 1 MB/);
  });
});
