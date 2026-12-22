import { afterEach, describe, expect, it, vi } from "vitest";
import { say, warn } from "../../../src/security/common.js";

afterEach(() => vi.restoreAllMocks());

/** What `print` gives to `console[stream]`, one text for each call. */
function printed(stream: "log" | "error", print: () => void): string[] {
  const lines: string[] = [];
  vi.spyOn(console, stream).mockImplementation((text: string) => void lines.push(text));
  print();
  return lines;
}

describe("say and warn (S-088)", () => {
  it("print one line in the rule of every message, on their own stream", () => {
    const [text, shown] = ["a\nb\u001b[1m ::c ##[d", "a?b?[1m :\u2060:c #\u2060#[d"];
    expect(printed("log", () => say(text))).toEqual([shown]);
    expect(printed("error", () => warn(text))).toEqual([shown]);
  });

  it("print an empty line without a text", () => {
    expect(printed("log", () => say())).toEqual([""]);
    expect(printed("error", () => warn())).toEqual([""]);
  });

  it("warn keeps the :: of the test ids it is given, and of no other text", () => {
    const lines = printed("error", () => warn("x::y a.js::one b.js::two", ["a.js::one"]));
    expect(lines).toEqual(["x:\u2060:y a.js::one b.js:\u2060:two"]);
  });

  it("warn keeps an id that holds another one, whatever their order", () => {
    for (const ids of [
      ["a::b", "a::b::c"],
      ["a::b::c", "a::b"],
    ])
      expect(printed("error", () => warn("a::b::c, a::b", ids))).toEqual(["a::b::c, a::b"]);
  });

  it("warn shows the rest of an id by the rule, and `$` as it is", () => {
    const id = "$&::a\u202e##[b";
    expect(printed("error", () => warn(`${id} ${id}`, [id]))).toEqual([
      "$&::a?#\u2060#[b $&::a?#\u2060#[b",
    ]);
  });
});
