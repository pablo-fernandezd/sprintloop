import { describe, expect, it } from "vitest";
import { setStatus } from "../../../src/workflow/status.js";

describe("setStatus", () => {
  it("changes only the status value, keeping comments and the body", () => {
    const text =
      "---\nid: S-001\nstatus: refined # note\nrisk: low\n---\n\nstatus: refined in the body\n";
    expect(setStatus(text, "specified")).toBe(
      "---\nid: S-001\nstatus: specified # note\nrisk: low\n---\n\nstatus: refined in the body\n",
    );
  });

  it.each([
    ["a folded block scalar", "status: >-\n  refined\nrisk: low", "status: specified\nrisk: low"],
    [
      "a value on the next line",
      "status:\n  refined\nrisk: low",
      "status:\n  specified\nrisk: low",
    ],
    ["a space before the colon", "status : refined", "status : specified"],
    ["a quoted key", '"status": refined', '"status": specified'],
  ])("handles %s", (_name, before, after) => {
    expect(setStatus(`---\n${before}\n---\nbody`, "specified")).toBe(`---\n${after}\n---\nbody`);
  });

  it("quotes a state id that YAML would read as another type", () => {
    expect(setStatus("---\nstatus: a\n---\n", "true")).toBe('---\nstatus: "true"\n---\n');
  });

  it("ignores a status line in the body when the closing fence has trailing spaces", () => {
    const text = "---\nstatus: refined\n--- \n\nstatus: see the notes\n---\n";
    expect(setStatus(text, "specified")).toBe(text.replace("status: refined", "status: specified"));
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
