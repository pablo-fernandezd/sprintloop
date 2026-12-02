import { describe, expect, it } from "vitest";
import {
  globToRegExp,
  isProtectedFile,
  mayAffect,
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
});

describe("staticPrefix", () => {
  it("stops at the first segment with a wildcard", () => {
    expect(staticPrefix("tests/acceptance/**")).toEqual(["tests", "acceptance"]);
    expect(staticPrefix("spec/*.feature")).toEqual(["spec"]);
    expect(staticPrefix("**/x")).toEqual([]);
  });
});

describe("isProtectedFile", () => {
  it("normalizes ./ and repeated slashes", () => {
    expect(isProtectedFile("./tests//acceptance/a.ts", "tests/acceptance/**")).toBe(true);
  });
});

describe("mayAffect", () => {
  const p = "tests/acceptance/**";
  it("covers files, the protected directory and its parents", () => {
    expect(mayAffect("tests/acceptance/a.ts", p)).toBe(true);
    expect(mayAffect("tests/acceptance", p)).toBe(true);
    expect(mayAffect("tests", p)).toBe(true);
    expect(mayAffect("", p)).toBe(true);
  });

  it("covers shell wildcards that can expand into protected paths", () => {
    expect(mayAffect("tests/*/a.ts", p)).toBe(true);
    expect(mayAffect("tests/acc*", p)).toBe(true);
    expect(mayAffect("**/a.ts", p)).toBe(true);
    expect(mayAffect("*.ts", p)).toBe(false);
    expect(mayAffect("src/*", p)).toBe(false);
  });

  it("ignores siblings and look-alikes", () => {
    expect(mayAffect("tests/unit/a.ts", p)).toBe(false);
    expect(mayAffect("tests/acceptance-old", p)).toBe(false);
    expect(mayAffect("spec/login.md", "spec/*.feature")).toBe(false);
    expect(mayAffect("spec/login.feature", "spec/*.feature")).toBe(true);
  });
});

describe("brackets and braces", () => {
  const p = "tests/acceptance/**";
  it("treat [...] as a class and {a,b} as alternatives", () => {
    expect(mayAffect("tests/acceptanc[e]/a.ts", p)).toBe(true);
    expect(mayAffect("t[e]sts", p)).toBe(true);
    expect(mayAffect("tests/{acceptance,unit}", p)).toBe(true);
    expect(mayAffect("tests/{unit,e2e}", p)).toBe(false);
    expect(mayAffect("tests/acceptanc[!e]/a.ts", p)).toBe(false);
    expect(isProtectedFile("spec/a.yml", "spec/*.{yml,yaml}")).toBe(true);
    expect(isProtectedFile("spec/a.json", "spec/*.{yml,yaml}")).toBe(false);
  });

  it("ignores case", () => {
    expect(isProtectedFile("Tests/Acceptance/a.ts", p)).toBe(true);
    expect(mayAffect("TESTS", p)).toBe(true);
  });
});
