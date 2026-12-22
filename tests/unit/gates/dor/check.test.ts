import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkDor,
  checkStoryDor,
  type DependencyLookup,
  projectLookup,
} from "../../../../src/gates/dor/check.js";
import type { SprintProject } from "../../../../src/model/load.js";

const BODY = "## Acceptance criteria\n\n- Given a, When b, Then c.";
const READY = { risk: "low", scope: { include: ["src/**"] }, depends_on: [] as unknown[] };

const statuses: Record<string, string> = { "S-002": "merged", "S-003": "done", "S-004": "refined" };
const lookup: DependencyLookup = (id) => {
  if (id === "S-009") return { problem: "invalid" };
  const status = statuses[id];
  return status ? { status } : { problem: "unknown" };
};

describe("checkDor", () => {
  it("returns nothing for a ready story", () => {
    expect(
      checkDor({ data: { ...READY, depends_on: ["S-002", "S-003"] }, body: BODY }, lookup),
    ).toEqual([]);
  });

  it("lists every missing item, one per line", () => {
    const missing = checkDor(
      { data: { depends_on: ["S-004", "S-005", "S-009"] }, body: "" },
      lookup,
    );
    expect(missing).toHaveLength(6);
    expect(missing[0]).toMatch(/Given\/When\/Then/);
    expect(missing[1]).toMatch(/^risk is not set/);
    expect(missing[2]).toMatch(/^scope\.include is not set/);
    expect(missing[3]).toMatch(/S-004, which is refined/);
    expect(missing[4]).toMatch(/S-005, which does not exist/);
    expect(missing[5]).toMatch(/S-009, whose file is invalid/);
  });

  it.each([
    [{ ...READY, risk: "urgent" }, /^risk "urgent" is not one of/],
    [{ ...READY, scope: { include: [] } }, /^scope\.include is empty/],
    [{ ...READY, scope: { include: "src" } }, /^scope\.include is not a list/],
    [{ ...READY, depends_on: "S-002" }, /^depends_on "S-002" is not a list/],
    [{ ...READY, depends_on: [7] }, /^depends_on entry 7 is not a story id/],
  ])("reports a malformed field: %o", (data, expected) => {
    const missing = checkDor({ data, body: BODY }, lookup);
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatch(expected);
  });

  it("treats front matter that is not a mapping as empty", () => {
    expect(checkDor({ data: null, body: BODY }, lookup)).toHaveLength(2);
  });
});

describe("checkDor dependencies", () => {
  it("reports a dependency listed twice once", () => {
    const missing = checkDor(
      { data: { ...READY, depends_on: ["S-004", "S-004"] }, body: BODY },
      lookup,
    );
    expect(missing).toHaveLength(1);
  });
});

describe("checkDor with a human_checks rule", () => {
  const rule = { required_for: { risk: ["high" as const], touches: ["legal" as const] } };
  const check = (fields: object) =>
    checkDor({ data: { ...READY, ...fields }, body: BODY }, lookup, rule);

  it("names every risk and kind that asks for a check, on one line", () => {
    const missing = check({ risk: "high", touches: ["usage", "legal", "legal"] });
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatch(/ADR 11 point 2 .*\(risk high, touches legal\)$/);
  });

  it("asks for nothing when the story has a check, or when the rule does not name it", () => {
    expect(check({ risk: "high", human_checks: ["The page opens"] })).toEqual([]);
    expect(check({ risk: "medium", touches: ["usage"] })).toEqual([]);
  });

  it.each([null, "legal", ["legal", "x"]])(
    "reports touches %j, which it cannot read",
    (touches) => {
      expect(check({ touches })).toEqual([expect.stringMatching(/^touches .* is not a list of/)]);
    },
  );
});

describe("projectLookup", () => {
  const project = {
    stories: [{ id: "S-001", status: "merged" }],
    brokenIds: new Set(["S-002"]),
  } as unknown as SprintProject; // only the fields projectLookup reads
  const find = projectLookup(project);

  it("returns the status of a loaded story", () => {
    expect(find("S-001")).toEqual({ status: "merged" });
  });

  it("marks a story whose file failed validation as invalid, never resolved", () => {
    expect(find("S-002")).toEqual({ problem: "invalid" });
  });

  it("marks a missing story as unknown", () => {
    expect(find("S-003")).toEqual({ problem: "unknown" });
  });
});

describe("checkStoryDor", () => {
  it("says .sprint/ is missing instead of calling the story unknown", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-dor-unit-"));
    try {
      const report = checkStoryDor(dir, "S-001");
      expect(report.kind).toBe("error");
      expect(report.kind === "error" && report.message).toMatch(/\.sprint: directory not found/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each<[string, (file: string) => void]>([
    ["does not parse", (file) => writeFileSync(file, "states: [")],
    ["is a link to nothing", (file) => symlinkSync("nowhere.yaml", file)],
  ])("is an error when workflow.yaml %s", (_, write) => {
    const dir = mkdtempSync(join(tmpdir(), "spl-dor-unit-"));
    try {
      mkdirSync(join(dir, ".sprint"));
      write(join(dir, ".sprint", "workflow.yaml"));
      expect(checkStoryDor(dir, "S-001")).toMatchObject({
        kind: "error",
        message: expect.not.stringMatching(/Unknown story/),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an argument that is not a story id", () => {
    expect(checkStoryDor(".", "../x").kind).toBe("error");
  });
});
