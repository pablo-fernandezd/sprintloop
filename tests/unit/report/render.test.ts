import { describe, expect, it } from "vitest";
import { escapeMd, textTable } from "../../../src/report/render.js";

describe("escapeMd", () => {
  it("escapes table and inline punctuation with a backslash", () => {
    expect(escapeMd("a|b `c` d\\e *f* _g_ <h> [i] ~j")).toBe(
      "a\\|b \\`c\\` d\\\\e \\*f\\* \\_g\\_ \\<h\\> \\[i\\] \\~j",
    );
  });

  it("turns line breaks into spaces", () => {
    expect(escapeMd("a\nb\r\nc\rd")).toBe("a b c d");
  });

  it("shows control characters as spaces", () => {
    expect(escapeMd("a\u001b[31mb\u0007c\u009bd")).toBe("a \\[31mb c d");
  });
});

describe("textTable", () => {
  it("shows control and format characters as spaces", () => {
    const rows = textTable(["A", "B"], [["x\ny\u001b[2J", "a\u202eb\u0007"]]);
    expect(rows).toEqual(["A        B", "x y [2J  a b"]);
    expect(escapeMd("a\u202eb\u200bc")).toBe("a b c");
  });

  it("sizes columns for many rows without spreading them into a call", () => {
    const many = Array.from({ length: 300_000 }, (_, i) => [String(i), "x"]);
    const out = textTable(["N", "V"], many);
    expect(out).toHaveLength(300_001);
    expect(out[0]).toBe("N       V");
  });
});
