import { describe, expect, it } from "vitest";
import { withStatus } from "../../../src/bench/run.js";

describe("withStatus", () => {
  it("sets only the value of status, keeping comments and the body", () => {
    const text = "---\nid: S-001\nstatus: backlog  # same in every story\n---\n\nstatus: body\n";
    expect(withStatus(text, "done")).toBe(
      "---\nid: S-001\nstatus: done  # same in every story\n---\n\nstatus: body\n",
    );
  });

  it("refuses a file without front matter", () => {
    expect(() => withStatus("status: x\n", "done")).toThrow("front matter");
  });
});
