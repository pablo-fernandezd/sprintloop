import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pathProblem, validateBenchmark } from "../../../src/bench/validate.js";

describe("pathProblem", () => {
  it("accepts relative paths with plain names", () => {
    for (const p of ["a.js", "given/S-001/a.test.js", "x/.hidden/y"])
      expect(pathProblem(p), p).toBeUndefined();
  });

  it("refuses absolute paths, '..', empty or '.' parts and backslashes", () => {
    expect(pathProblem("/etc/passwd")).toMatch(/absolute/);
    expect(pathProblem("C:/x")).toMatch(/absolute/);
    expect(pathProblem("a/../b")).toMatch(/\.\./);
    expect(pathProblem("a\\..\\b")).toMatch(/\.\./);
    for (const p of ["", "a//b", "./a", "a/", "a\\b"])
      expect(pathProblem(p), p).toMatch(/plain names/);
  });
});

describe("expected test ids", () => {
  const copy = (edit: (text: string) => string) => {
    const root = mkdtempSync(join(tmpdir(), "s026-unit-"));
    cpSync("tests/fixtures/locked/S-026/valid", join(root, "valid"), { recursive: true });
    cpSync("tests/fixtures/locked/S-026/repo.bundle", join(root, "repo.bundle"));
    const file = join(root, "valid/benchmark.yaml");
    writeFileSync(file, edit(readFileSync(file, "utf8")));
    return join(root, "valid");
  };
  const fields = (dir: string) => validateBenchmark(dir).problems.map((p) => p.field);

  it("refuses an id shared by the pinned suite and a holdout, or by two holdouts", () => {
    const dir = copy((t) =>
      t.replace(
        'holdout: ["test::raises to zero", "test::raises to one"]',
        'holdout: ["test::adds", "test::multiplies by zero"]',
      ),
    );
    expect(fields(dir)).toEqual(["expected", "expected"]);
  });

  it("refuses an id listed twice in one story's visible tests, and allows it in two stories", () => {
    const dir = copy((t) =>
      t
        .replace('visible: ["test::raises"]', 'visible: ["test::raises", "test::raises"]')
        .replace('visible: ["test::divides by zero"]', 'visible: ["test::multiplies"]'),
    );
    expect(fields(dir)).toEqual(["expected.stories.S-102"]);
  });
});
