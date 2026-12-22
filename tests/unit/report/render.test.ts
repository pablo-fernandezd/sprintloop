import { describe, expect, it } from "vitest";
import type { Report, StoryRow } from "../../../src/report/build.js";
import { escapeMd, renderReport, textTable } from "../../../src/report/render.js";

describe("escapeMd", () => {
  it("escapes table and inline punctuation with a backslash", () => {
    expect(escapeMd("a|b `c` d\\e *f* _g_ <h> [i] ~j")).toBe(
      "a\\|b \\`c\\` d\\\\e \\*f\\* \\_g\\_ \\<h\\> \\[i\\] \\~j",
    );
  });

  it("escapes & so that a character reference is shown as written", () => {
    expect(escapeMd("a & b &amp; &#x202E;c")).toBe("a &amp; b &amp;amp; &amp;#x202E;c");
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
    expect(escapeMd("x\u2028y\u2029z")).toBe("x y z");
  });

  it("keeps the soft hyphen and the zero-width joiners that words and emoji need", () => {
    const text =
      "Dev \u{1f469}\u200d\u{1f4bb} setup, \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645, co\u00adop";
    expect(escapeMd(text)).toBe(text);
    expect(textTable(["A"], [[text]])[1]).toBe(text);
  });

  it("sizes columns for many rows without spreading them into a call", () => {
    const many = Array.from({ length: 300_000 }, (_, i) => [String(i), "x"]);
    const out = textTable(["N", "V"], many);
    expect(out).toHaveLength(300_001);
    expect(out[0]).toBe("N       V");
  });
});

describe("renderReport", () => {
  const row = (i: number): StoryRow => ({
    id: `S-${i}`,
    title: `Story ${i}`,
    status: "done",
    planned: true,
    agents: [],
    exceptions: new Map(),
  });
  const report = (n: number, extra: Partial<Report> = {}): Report => ({
    sprint: "sprint-01",
    rows: Array.from({ length: n }, (_, i) => row(i)),
    unattributed: {
      sessions: new Set(),
      tokens: 0,
      withTokens: 0,
      withoutTokens: 0,
      fromRecords: false,
      models: new Map(),
    },
    sessionsRecorded: true,
    security: [],
    problems: Array.from({ length: n }, (_, i) => `problem ${i}`),
    ...extra,
  });

  it("renders 200,000 stories and problems in both formats without overflowing the stack", () => {
    for (const format of ["text", "md"] as const) {
      const out = renderReport(report(200_000), format);
      expect(out).toContain("Story 199999");
      expect(out).toContain("problem 199999");
    }
  });

  it("shows control and bidi characters in the goal and problems as spaces", () => {
    const out = renderReport(
      report(1, { goal: "g\u202eoal\u001b[2J", problems: ["p\u2028q"] }),
      "text",
    );
    expect(out).toContain("Goal: g oal [2J\n");
    expect(out).toContain("- p q\n");
  });
});
