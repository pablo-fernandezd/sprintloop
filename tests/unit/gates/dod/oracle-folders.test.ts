import { describe, expect, it } from "vitest";
import { oracleFolders, regularFile } from "../../../../src/gates/dod/oracle.js";

// The regex that S-021 replaced, kept here to show the new check accepts the same patterns.
const OLD = /^(?:\.\/)?((?:[^*?[{}\]]+\/)*?[^*?[{}\]/]+)\/\*\*$/;
const old = (p: string) => OLD.exec(p.trim())?.[1];
const now = (p: string) => {
  try {
    return oracleFolders([p])[0];
  } catch {
    return undefined;
  }
};

describe("oracleFolders", () => {
  it("accepts and refuses what the old regex did, for short patterns", () => {
    const cases = [
      "tests/acceptance/**",
      " tests/fixtures/locked/** ",
      "./tests/**",
      "././a/**",
      "./**",
      "././**",
      ".//**",
      "//a/**",
      "/a/**",
      "a//b/**",
      "a/b/",
      "a/b/*",
      "a/*/**",
      "a/b?/**",
      "a/[x]/**",
      "a/{b}/**",
      "a/b]/**",
      "/**",
      "**",
      "./**",
      "././**",
      ".//**",
      "a/ /**",
      "a/b/**x",
      "a b/**",
    ];
    for (const p of cases) expect(now(p), JSON.stringify(p)).toBe(old(p));
  });

  it("adds the prefix", () => {
    expect(oracleFolders(["tests/acceptance/**"], "sub/")).toEqual(["sub/tests/acceptance"]);
  });

  it("decides long adversarial patterns quickly and caps the length at 4,096", () => {
    const start = Date.now();
    expect(now(`${"a/".repeat(2000)}*/**`)).toBeUndefined();
    expect(now(`${"a/".repeat(2000)}b?/**`)).toBeUndefined();
    expect(now(`${"a/".repeat(2040)}b`)).toBeUndefined();
    expect(now(`${"a/".repeat(2040)}b/**`)).toBe(`${"a/".repeat(2040)}b`);
    expect(now(`${"a".repeat(4093)}/**`)).toBe("a".repeat(4093));
    expect(now(`${"a".repeat(4094)}/**`)).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("shortens a long pattern in its error", () => {
    expect(() => oracleFolders([`${"a/".repeat(100)}*`])).toThrow(/…/);
  });
});

describe("regularFile", () => {
  it("is true only for 100644 and 100755 entries", () => {
    expect(regularFile("100644 abc")).toBe(true);
    expect(regularFile("100755 abc")).toBe(true);
    for (const e of ["120000 abc", "160000 abc", "conflict", "not a regular file", undefined]) {
      expect(regularFile(e)).toBe(false);
    }
  });
});
