import { describe, expect, it } from "vitest";
import { escapeMd } from "../../../src/report/render.js";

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
