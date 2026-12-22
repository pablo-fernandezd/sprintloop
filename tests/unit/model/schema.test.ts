import { describe, expect, it } from "vitest";
import { isHumanCheck, storySchema, workflowSchema } from "../../../src/model/schema.js";

const schema = storySchema(["backlog", "done"]);
const base = {
  id: "S-001",
  title: "A story",
  epic: "E1",
  status: "backlog",
  risk: "low",
  sprint: 0,
  scope: { include: ["src/**"] },
};

describe("storySchema", () => {
  it("accepts a valid story and defaults depends_on to an empty list", () => {
    const result = schema.parse(base);
    expect(result.depends_on).toEqual([]);
  });

  it("rejects a status the workflow does not define", () => {
    const result = schema.safeParse({ ...base, status: "doing" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("must be one of: backlog, done");
  });

  it("rejects malformed ids in depends_on", () => {
    const result = schema.safeParse({ ...base, depends_on: ["story-2"] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["depends_on", 0]);
  });
});

describe("the human validation fields", () => {
  const issues = (fields: object) =>
    (schema.safeParse({ ...base, ...fields }).error?.issues ?? []).map((i) => i.path.join("."));

  it("stay undefined in a story that has none of them", () => {
    const { human_checks, evidence, touches } = schema.parse(base);
    expect([human_checks, evidence, touches]).toEqual([undefined, undefined, undefined]);
  });

  it("report every bad check at its own index", () => {
    expect(issues({ human_checks: ["", "A b", " A  b ", "C"] })).toContain("human_checks.0");
    expect(issues({ human_checks: ["D", "A b", " A  b ", "C"] })).toEqual(["human_checks.2"]);
  });

  it("need a check when evidence is required", () => {
    expect(issues({ evidence: "required" })).toEqual(["evidence"]);
    expect(issues({ evidence: "required", human_checks: ["A b"] })).toEqual([]);
  });

  it.each(["", " \n", "\u200b", "...", 7, null])("do not take %j as a check", (value) => {
    expect(isHumanCheck(value)).toBe(false);
  });
});

describe("workflowSchema human_checks", () => {
  const parse = (human_checks: unknown) =>
    workflowSchema.safeParse({ version: 1, states: [{ id: "backlog" }], human_checks }).success;

  it("needs both lists, with known names only", () => {
    expect(parse(undefined)).toBe(true);
    expect(parse({ required_for: { risk: ["high"], touches: ["legal"] } })).toBe(true);
    expect(parse({ required_for: { risk: ["high"] } })).toBe(false);
    expect(parse({ required_for: { risk: ["urgent"], touches: [] } })).toBe(false);
    expect(parse({ required_for: { risk: [], touches: ["design"] } })).toBe(false);
  });
});
