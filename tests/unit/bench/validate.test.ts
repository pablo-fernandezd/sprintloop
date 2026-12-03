import { describe, expect, it } from "vitest";
import { pathProblem } from "../../../src/bench/validate.js";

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
