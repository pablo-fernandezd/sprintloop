import { describe, expect, it } from "vitest";
import { storySchema } from "../../../src/model/schema.js";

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
