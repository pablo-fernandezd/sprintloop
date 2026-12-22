import { describe, expect, it } from "vitest";
import { oneLine } from "../../../src/cli/check.js";
import { printable } from "../../../src/security/common.js";

describe("printable (S-069)", () => {
  it("gives the same text when a line passes through it twice", () => {
    for (const text of [
      "a::b:::c",
      "a##[b###[c",
      "a\u202Eb\u2028c",
      "x\u200Dy\u200D1",
      ":\u200B:",
    ]) {
      const once = printable(text);
      expect(printable(once)).toBe(once);
    }
  });

  it("keeps ordinary text, combining marks and emoji", () => {
    const text = "ma\u00F1ana e\u0301 \u{1F600} \u0928\u092E\u0938\u094D\u0924\u0947 a:b #[c] ##";
    expect(printable(text)).toBe(text);
  });
});

describe("oneLine (S-069)", () => {
  it("escapes both halves of a character above U+FFFF and keeps ::", () => {
    expect(oneLine("a\u{E0001}::b\u2060")).toBe("a\\udb40\\udc01::b\\u2060");
  });

  it("breaks ##[ after escaping", () => {
    expect(oneLine("###[x #\u200B#[")).toBe("##\u2060#[x #\\u200b#[");
  });
});
