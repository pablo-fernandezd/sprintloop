import { describe, expect, it } from "vitest";
import { setStatus } from "../../../src/workflow/status.js";

describe("setStatus", () => {
  it("changes only the status line of the front matter", () => {
    const text =
      "---\nid: S-001\nstatus: refined # note\nrisk: low\n---\n\nstatus: refined in the body\n";
    expect(setStatus(text, "specified")).toBe(
      "---\nid: S-001\nstatus: specified\nrisk: low\n---\n\nstatus: refined in the body\n",
    );
  });

  it("keeps Windows line endings", () => {
    expect(setStatus("---\r\nstatus: a\r\n---\r\nbody", "b")).toBe(
      "---\r\nstatus: b\r\n---\r\nbody",
    );
  });

  it("refuses files without front matter or without a status", () => {
    expect(() => setStatus("no front matter", "b")).toThrow(/front matter/);
    expect(() => setStatus("---\nid: S-001\n---\n", "b")).toThrow(/status/);
  });
});
