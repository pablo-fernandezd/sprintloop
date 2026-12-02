import { describe, expect, it } from "vitest";
import { findTransition, nextStates, parseWorkflow } from "../../../src/workflow/workflow.js";

const definition = {
  version: 1,
  states: [{ id: "backlog" }, { id: "refined" }, { id: "specified" }],
  transitions: [
    { from: "backlog", to: "refined", gates: ["dor"] },
    { from: "refined", to: "specified" },
    { from: "refined", to: "backlog" },
  ],
};

describe("parseWorkflow", () => {
  it("defaults gates on transitions and the gate table", () => {
    const wf = parseWorkflow(definition);
    expect(wf.transitions[1]?.gates).toEqual([]);
    expect(wf.gates).toEqual({});
  });

  it("rejects a transition to an undeclared state", () => {
    const bad = { ...definition, transitions: [{ from: "backlog", to: "shipped" }] };
    expect(() => parseWorkflow(bad)).toThrow(/unknown state shipped/);
  });

  it("rejects an unsupported version", () => {
    expect(() => parseWorkflow({ ...definition, version: 2 })).toThrow(/version/);
  });
});

describe("transitions", () => {
  const wf = parseWorkflow(definition);

  it("lists next states in declaration order", () => {
    expect(nextStates(wf, "refined")).toEqual(["specified", "backlog"]);
    expect(nextStates(wf, "specified")).toEqual([]);
  });

  it("finds only declared transitions", () => {
    expect(findTransition(wf, "backlog", "refined")?.gates).toEqual(["dor"]);
    expect(findTransition(wf, "backlog", "specified")).toBeUndefined();
  });
});
