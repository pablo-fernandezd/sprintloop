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
  gates: { dor: { requires: ["a criterion"] } },
};

describe("parseWorkflow", () => {
  it("defaults gates on transitions and the gate table", () => {
    const wf = parseWorkflow(definition);
    expect(wf.transitions[1]?.gates).toEqual([]);
    expect(parseWorkflow({ ...definition, transitions: [], gates: undefined }).gates).toEqual({});
  });

  it("rejects a transition to an undeclared state", () => {
    const bad = { ...definition, transitions: [{ from: "backlog", to: "shipped" }] };
    expect(() => parseWorkflow(bad)).toThrow(/unknown state shipped/);
  });

  it("rejects a transition declared twice, which could shadow its gates", () => {
    const twice = {
      ...definition,
      transitions: [...definition.transitions, { from: "backlog", to: "refined", gates: [] }],
    };
    expect(() => parseWorkflow(twice)).toThrow(/backlog -> refined is declared twice/);
  });

  it("rejects a gate that is not declared, so a typo cannot become a manual gate", () => {
    const typo = {
      ...definition,
      transitions: [{ from: "backlog", to: "refined", gates: ["dro"] }],
    };
    expect(() => parseWorkflow(typo)).toThrow(/gate dro, which is not declared/);
  });

  it("rejects a state declared twice", () => {
    const twice = { ...definition, states: [...definition.states, { id: "refined" }] };
    expect(() => parseWorkflow(twice)).toThrow(/state refined is declared twice/);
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

describe("parseWorkflow human_checks", () => {
  it("keeps the rule, and names its key when a value is unknown", () => {
    const rule = { required_for: { risk: ["high"], touches: ["usage"] } };
    expect(parseWorkflow({ ...definition, human_checks: rule }).human_checks).toEqual(rule);
    expect(parseWorkflow(definition).human_checks).toBeUndefined();
    const bad = { required_for: { ...rule.required_for, risk: ["urgent"] } };
    expect(() => parseWorkflow({ ...definition, human_checks: bad })).toThrow(
      /human_checks\.required_for\.risk\.0: must be one of/,
    );
  });
});
