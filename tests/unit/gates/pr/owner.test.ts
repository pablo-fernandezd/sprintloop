import { describe, expect, it } from "vitest";
import { ownerOf } from "../../../../src/gates/pr/locked.js";

const FOLDERS = ["tests/acceptance", "sub/tests/fixtures/locked"];

describe("ownerOf", () => {
  it("names the story of a file or a folder under a protected folder", () => {
    expect(ownerOf("tests/acceptance/S-012.name.test.ts", FOLDERS)).toBe("S-012");
    expect(ownerOf("sub/tests/fixtures/locked/S-1234/a/b.txt", FOLDERS)).toBe("S-1234");
  });

  it("names no story for a shared file, a nested story-like name or a path outside", () => {
    expect(ownerOf("tests/acceptance/common.txt", FOLDERS)).toBeUndefined();
    expect(ownerOf("tests/acceptance/shared/S-012.txt", FOLDERS)).toBeUndefined();
    expect(ownerOf("tests/acceptance/S-01.txt", FOLDERS)).toBeUndefined();
    expect(ownerOf("tests/fixtures/locked/S-012/a.txt", FOLDERS)).toBeUndefined();
    expect(ownerOf("tests/acceptanceX/S-012.txt", FOLDERS)).toBeUndefined();
  });
});
