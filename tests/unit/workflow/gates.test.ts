import { describe, expect, it } from "vitest";
import type { Story } from "../../../src/model/schema.js";
import { type GateContext, registerGate, runGate, runGates } from "../../../src/workflow/gates.js";
import { parseWorkflow } from "../../../src/workflow/workflow.js";

const story: Story = {
  id: "S-001",
  title: "Story",
  epic: "E1",
  status: "backlog",
  risk: "low",
  sprint: 0,
  depends_on: [],
  scope: { include: [] },
  file: "S-001.md",
  body: "",
};

const workflow = parseWorkflow({
  version: 1,
  states: [{ id: "backlog" }],
  gates: {
    green: { commands: ['node -e "process.exit(0)"'] },
    red: { commands: ['node -e "console.log(42); process.exit(4)"', "never-runs"] },
    coded: { commands: ['node -e "process.exit(0)"'] },
    partial: { commands: ['node -e "process.exit(0)"'], also: ["oracle unchanged"] },
    human_approval: {},
  },
});

const context = (confirmed: string[] = []): GateContext => ({
  root: ".",
  story,
  workflow,
  confirmed: new Set(confirmed),
});

describe("command gates", () => {
  it("passes when every command exits 0", () => {
    expect(runGate("green", context())).toMatchObject({ ok: true, kind: "automated" });
  });

  it("stops at the first failing command and keeps its output", () => {
    const r = runGate("red", context());
    expect(r.ok).toBe(false);
    expect(r.details[0]).toMatch(/exit 4/);
    expect(r.details).toContain("42");
    expect(r.details.join("\n")).not.toContain("never-runs");
  });

  it("cannot be overridden with --confirm", () => {
    expect(runGate("red", context(["red"])).ok).toBe(false);
  });
});

describe("declared conditions without code", () => {
  it("are reported as not checked yet", () => {
    expect(runGate("partial", context())).toMatchObject({
      ok: true,
      unchecked: ["oracle unchanged"],
    });
  });
});

describe("undeclared gates", () => {
  it("fail even when confirmed", () => {
    expect(runGate("nonexistent", context(["nonexistent"]))).toMatchObject({ ok: false });
  });
});

describe("manual gates with declared conditions", () => {
  it("list the conditions the person attests", () => {
    const wf = parseWorkflow({
      version: 1,
      states: [{ id: "backlog" }],
      gates: { dor: { requires: ["a criterion", "a risk"] } },
    });
    const r = runGate("dor", { ...context(["dor"]), workflow: wf });
    expect(r.details).toEqual([
      "attested with --confirm",
      "attests: a criterion",
      "attests: a risk",
    ]);
  });
});

describe("manual gates", () => {
  it("fail until a person confirms them", () => {
    expect(runGate("human_approval", context())).toMatchObject({ ok: false, kind: "manual" });
    expect(runGate("human_approval", context(["human_approval"])).ok).toBe(true);
  });
});

describe("code gates", () => {
  it("run after the gate's commands", () => {
    registerGate("coded", (ctx) => ({ ok: false, details: [`${ctx.story.id} is not ready`] }));
    expect(runGate("coded", context())).toMatchObject({
      ok: false,
      details: ["S-001 is not ready"],
    });
  });

  it("are all reported, not only the first failure", () => {
    const results = runGates(["red", "green", "human_approval"], context());
    expect(results.map((r) => [r.gate, r.ok])).toEqual([
      ["red", false],
      ["green", true],
      ["human_approval", false],
    ]);
  });
});
