import { describe, expect, it } from "vitest";
import type { SprintProject } from "../../../src/model/load.js";
import type { Epic, Story } from "../../../src/model/schema.js";
import { crossCheck, findCycles } from "../../../src/model/validate.js";

const story = (id: string, depends_on: string[] = [], epic = "E1"): Story => ({
  id,
  title: id,
  epic,
  status: "backlog",
  risk: "low",
  sprint: 0,
  depends_on,
  scope: { include: [] },
  file: `${id}.md`,
  body: "",
});

const project = (stories: Story[], epicStories: string[] = []): SprintProject => {
  const epic: Epic = { id: "E1", title: "Epic", stories: epicStories, file: "E1.md", body: "" };
  return {
    root: ".",
    states: ["backlog"],
    epics: [epic],
    stories,
    exceptions: [],
    brokenIds: new Set(),
    problems: [],
  };
};

describe("findCycles", () => {
  it("returns nothing for an acyclic graph", () => {
    const graph = new Map([
      ["S-001", []],
      ["S-002", ["S-001"]],
      ["S-003", ["S-001", "S-002"]],
    ]);
    expect(findCycles(graph)).toEqual([]);
  });

  it("reports each cycle once, including self-dependencies", () => {
    const graph = new Map([
      ["S-001", ["S-002"]],
      ["S-002", ["S-001"]],
      ["S-003", ["S-003"]],
    ]);
    expect(findCycles(graph)).toEqual([["S-001", "S-002"], ["S-003"]]);
  });
});

describe("crossCheck", () => {
  it("accepts a consistent project", () => {
    const p = project([story("S-001"), story("S-002", ["S-001"])], ["S-001", "S-002"]);
    expect(crossCheck(p)).toEqual([]);
  });

  it("flags duplicate ids, unknown epics, unknown dependencies and unknown epic stories", () => {
    const dup = { ...story("S-001"), file: "copy.md" };
    const p = project([story("S-001"), dup, story("S-002", ["S-404"], "E9")], ["S-777"]);
    const messages = crossCheck(p).map((x) => x.message);
    expect(messages).toEqual([
      "S-001 is also used by S-001.md",
      "S-002 refers to unknown epic E9",
      "S-002 depends on unknown story S-404",
      "E1 lists unknown story S-777",
    ]);
  });

  it("names every id of a longer cycle, in order", () => {
    const p = project([
      story("S-001", ["S-002"]),
      story("S-002", ["S-003"]),
      story("S-003", ["S-001"]),
    ]);
    expect(crossCheck(p).map((x) => x.message)).toEqual([
      "dependency cycle: S-001 -> S-002 -> S-003 -> S-001",
    ]);
  });

  it("does not call a story unknown when its file exists but is broken", () => {
    const p = {
      ...project([story("S-002", ["S-001"])], ["S-001", "S-002"]),
      brokenIds: new Set(["S-001"]),
    };
    expect(crossCheck(p)).toEqual([]);
  });

  it("builds the dependency graph from the first story with a duplicated id", () => {
    const dup = { ...story("S-001", ["S-001"]), file: "copy.md" };
    const messages = crossCheck(project([story("S-001"), dup])).map((x) => x.message);
    expect(messages).toEqual(["S-001 is also used by S-001.md"]);
  });

  it("names every id in a cycle", () => {
    const p = project([story("S-001", ["S-002"]), story("S-002", ["S-001"])]);
    expect(crossCheck(p).map((x) => x.message)).toEqual([
      "dependency cycle: S-001 -> S-002 -> S-001",
    ]);
  });

  it("flags an approved exception for an unknown story, and accepts a broken one's id", () => {
    const record = (id: string, story: string) => ({
      id,
      story,
      rule: "status_transition" as const,
      case: { from: "backlog", to: "refined" },
      approved_by: "A person",
      approved_on: "2026-01-02",
      approved_in: "https://example.invalid/1",
      file: `${id}.md`,
      body: "",
    });
    const p = {
      ...project([story("S-001")]),
      brokenIds: new Set(["S-002"]),
      exceptions: [record("X-001", "S-001"), record("X-002", "S-002"), record("X-003", "S-009")],
    };
    expect(crossCheck(p)).toEqual([
      { file: "X-003.md", field: "story", message: "X-003 names unknown story S-009" },
    ]);
  });
});
