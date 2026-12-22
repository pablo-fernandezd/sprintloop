import { afterEach, describe, expect, it, vi } from "vitest";
import { detail, say, warn, warnWithIds } from "../../../src/security/common.js";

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

  it("detail indents a line, and shows a tab as a space", () => {
    expect(printed("log", () => say(detail("\tx_test.go:12:\u001b[1m a::b")))).toEqual([
      "     x_test.go:12:?[1m a:\u2060:b",
    ]);
  });
});

describe("warnWithIds (S-088)", () => {
  it("keeps the :: of the test ids it is given, and of no other text", () => {
    const show = warnWithIds(["a.js::one"]);
    const lines = printed("error", () => show("x::y a.js::one b.js::two"));
    expect(lines).toEqual(["x:\u2060:y a.js::one b.js:\u2060:two"]);
  });

  it("keeps an id that holds another one, whatever their order", () => {
    for (const ids of [
      ["a::b", "a::b::c"],
      ["a::b::c", "a::b"],
    ])
      expect(printed("error", () => warnWithIds(ids)("a::b::c, a::b"))).toEqual(["a::b::c, a::b"]);
  });

  it("shows the rest of an id by the rule, and `$` as it is", () => {
    const id = "$&::a\u202e##[b";
    expect(printed("error", () => warnWithIds([id])(`${id} ${id}`))).toEqual([
      "$&::a?#\u2060#[b $&::a?#\u2060#[b",
    ]);
  });

  it("prints 3,000 lines that name one of 3,000 ids each in under 5 seconds", () => {
    const ids = Array.from({ length: 3000 }, (_, i) => `tests/S-101.a.test.js::case number ${i}`);
    const start = performance.now();
    const lines = printed("error", () => {
      const show = warnWithIds([...ids, ...ids]);
      for (const id of ids) show(`benchmark.yaml: the test id ${id} is listed twice`);
    });
    expect(performance.now() - start).toBeLessThan(5000);
    expect(lines).toEqual(ids.map((id) => `benchmark.yaml: the test id ${id} is listed twice`));
  });
});
