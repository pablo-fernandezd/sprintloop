import { describe, expect, it, vi } from "vitest";
import { addIssueNumber } from "../../../src/sync/github/writeback.js";

describe("addIssueNumber", () => {
  it("prints nothing of the yaml library's about an unresolved tag", () => {
    const warnings = [
      vi.spyOn(process, "emitWarning").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(process.stderr, "write").mockImplementation(() => true),
    ];
    try {
      expect(addIssueNumber("---\nowner: !own a\n---\n", 7)).toBe(
        "---\nowner: !own a\nissue: 7\n---\n",
      );
      for (const spy of warnings) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of warnings) spy.mockRestore();
    }
  });

  it("adds one line at the end of the front matter and keeps every other byte", () => {
    const text =
      "---\nid: S-001\ntitle: 'A'  # note\ndepends_on: []\n---\n\nissue: 9 in the body\n---\n";
    expect(addIssueNumber(text, 12)).toBe(
      "---\nid: S-001\ntitle: 'A'  # note\ndepends_on: []\nissue: 12\n---\n\nissue: 9 in the body\n---\n",
    );
  });

  it("keeps CRLF line endings", () => {
    expect(addIssueNumber("---\r\nid: E1\r\n---\r\nbody\r\n", 3)).toBe(
      "---\r\nid: E1\r\nissue: 3\r\n---\r\nbody\r\n",
    );
  });

  it("uses the front matter's own line ending, not the body's", () => {
    expect(addIssueNumber("---\nid: E1\n---\r\nbody\r\n", 3)).toBe(
      "---\nid: E1\nissue: 3\n---\r\nbody\r\n",
    );
  });

  it("works after a nested list and a trailing comment", () => {
    const text = "---\nscope:\n  include:\n    - a # x\n# end\n---\n";
    expect(addIssueNumber(text, 4)).toBe(
      "---\nscope:\n  include:\n    - a # x\n# end\nissue: 4\n---\n",
    );
  });

  it("ends a block scalar without changing its value", () => {
    expect(addIssueNumber("---\nnote: |\n  text\n---\n", 6)).toBe(
      "---\nnote: |\n  text\nissue: 6\n---\n",
    );
  });

  it.each([
    ["no front matter", "id: S-001\n"],
    ["an issue field already", "---\nid: S-001\nissue: 2\n---\n"],
    ["a front matter that is not a mapping", "---\n- a\n---\n"],
  ])("refuses %s", (_name, text) => {
    expect(() => addIssueNumber(text, 5)).toThrow();
  });
});
