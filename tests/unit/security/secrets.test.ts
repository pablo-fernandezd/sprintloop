import { describe, expect, it } from "vitest";
import { scanDiff } from "../../../src/security/secrets.js";

const token = `${"gh"}o_${"a1B2".repeat(9)}`;
const diff = (...lines: string[]) => `${lines.join("\n")}\n`;

describe("scanDiff", () => {
  it("counts lines across hunks and skips 'no newline' markers", () => {
    const text = diff(
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "\\ No newline at end of file",
      "@@ -9,0 +10,1 @@",
      `+${token}`,
    );
    expect(scanDiff(text)).toEqual([{ file: "x", line: 10, kind: "GitHub token" }]);
  });
  it("keeps git's quoted path form", () => {
    const text = diff(
      'diff --git "a/\\303\\251" "b/\\303\\251"',
      '--- "a/\\303\\251"',
      '+++ "b/\\303\\251"',
      "@@ -0,0 +1 @@",
      `+${token}`,
    );
    expect(scanDiff(text)[0]?.file).toBe('"\\303\\251"');
  });
  it("fails a hunk whose counts do not match its lines", () => {
    expect(() =>
      scanDiff(diff("diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,2 +1,2 @@", " a")),
    ).toThrow();
    expect(() =>
      scanDiff(diff("diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1 +1 @@", "+a", "+b")),
    ).toThrow();
  });
  it("passes a diff with only mode and rename headers", () => {
    const text = diff(
      "diff --git a/x b/y",
      "old mode 100644",
      "new mode 100755",
      "similarity index 100%",
      "rename from x",
      "rename to y",
    );
    expect(scanDiff(text)).toEqual([]);
  });
});
