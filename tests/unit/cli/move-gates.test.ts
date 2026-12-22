import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../../../src/cli/move.js";
import type { Story } from "../../../src/model/schema.js";
import { type GateContext, runGate } from "../../../src/workflow/gates.js";
import { parseWorkflow } from "../../../src/workflow/workflow.js";

describe("gates that the module of spl move registers", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "spl-move-gates-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A story in a folder that has no project, so that a check in code fails. */
  const context = (): GateContext => ({
    root,
    story: { id: "S-001" } as Story,
    workflow: parseWorkflow({
      version: 1,
      states: [{ id: "a" }],
      gates: { dor: {}, dod_local: { commands: ['node -e "process.exit(0)"'] } },
    }),
    confirmed: new Set(["dor"]),
  });

  it("are the oracle check of dod_local", async () => {
    const r = await runGate("dod_local", context());
    expect(r.ok).toBe(false);
    expect(r.details.join("\n")).toContain("oracle check failed");
  });

  it("and the Definition of Ready, which --confirm does not replace", async () => {
    const r = await runGate("dor", context());
    expect(r).toMatchObject({ ok: false, kind: "automated" });
    expect(r.details.join("\n")).toContain(".sprint: directory not found");
  });
});
