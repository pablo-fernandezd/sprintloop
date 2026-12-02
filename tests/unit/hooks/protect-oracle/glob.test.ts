import { describe, expect, it } from "vitest";
import {
  globToRegExp,
  mayAffect,
  normalizePattern,
  staticPrefix,
} from "../../../../src/hooks/protect-oracle/glob.js";

describe("globToRegExp", () => {
  it("lets ** cross directories and * stay in one segment", () => {
    expect(globToRegExp("a/**").test("a/b/c.ts")).toBe(true);
    expect(globToRegExp("a/**").test("a")).toBe(true);
    expect(globToRegExp("a/**").test("ab/c")).toBe(false);
    expect(globToRegExp("a/*.ts").test("a/b.ts")).toBe(true);
    expect(globToRegExp("a/*.ts").test("a/b/c.ts")).toBe(false);
    expect(globToRegExp("**/*.snap").test("x/y/z.snap")).toBe(true);
    expect(globToRegExp("**/*.snap").test("z.snap")).toBe(true);
    expect(globToRegExp("a/?.ts").test("a/bb.ts")).toBe(false);
  });

  it("escapes regular expression characters", () => {
    expect(globToRegExp("a.b/(c)+").test("a.b/(c)+")).toBe(true);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
  });

  it("treats [...] as a class and {a,b} as alternatives, also nested", () => {
    expect(globToRegExp("spec/*.{yml,yaml}").test("spec/a.yml")).toBe(true);
    expect(globToRegExp("spec/*.{yml,yaml}").test("spec/a.json")).toBe(false);
    expect(globToRegExp("{a,b/{c,d}}/x").test("b/d/x")).toBe(true);
    expect(globToRegExp("t[!a]st").test("test")).toBe(true);
    expect(globToRegExp("t[!e]st").test("test")).toBe(false);
  });
});

describe("normalizePattern and staticPrefix", () => {
  it("strips ./ and /, and covers everything below a pattern without wildcards", () => {
    expect(normalizePattern(" ./tests/acceptance ")).toBe("tests/acceptance/**");
    expect(normalizePattern("/locked/")).toBe("locked/**");
    expect(normalizePattern("spec/*.feature")).toBe("spec/*.feature");
    expect(normalizePattern("")).toBe("**");
  });

  it("stops the prefix at the first segment with a wildcard", () => {
    expect(staticPrefix("tests/acceptance/**")).toEqual(["tests", "acceptance"]);
    expect(staticPrefix("spec/*.feature")).toEqual(["spec"]);
    expect(staticPrefix("**/x")).toEqual([]);
  });
});

describe("mayAffect", () => {
  const p = "tests/acceptance/**";
  it("covers files and the protected directory, and parents only as a tree", () => {
    expect(mayAffect("tests/acceptance/a.ts", p)).toBe(true);
    expect(mayAffect("./tests//acceptance/a.ts", p)).toBe(true);
    expect(mayAffect("tests/acceptance", p)).toBe(true);
    expect(mayAffect("tests", p)).toBe(false);
    expect(mayAffect("tests", p, true)).toBe(true);
    expect(mayAffect("", p, true)).toBe(true);
  });

  it("ignores siblings and look-alikes, and ignores case", () => {
    expect(mayAffect("tests/unit/a.ts", p, true)).toBe(false);
    expect(mayAffect("tests/acceptance-old", p, true)).toBe(false);
    expect(mayAffect("spec/login.md", "spec/*.feature")).toBe(false);
    expect(mayAffect("spec/login.feature", "spec/*.feature")).toBe(true);
    expect(mayAffect("Tests/Acceptance/a.ts", p)).toBe(true);
    expect(mayAffect("TESTS", p, true)).toBe(true);
  });
});
