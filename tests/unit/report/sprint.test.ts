import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSprint, ReportError } from "../../../src/report/sprint.js";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function project(files: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), "spl-report-"));
  mkdirSync(join(root, ".sprint", "sprints"), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(root, ".sprint", "sprints", name), text);
  }
  return root;
}

describe("loadSprint", () => {
  it("reads the id, goal and stories, ignoring zero padding", () => {
    const dir = project({ "sprint-07.md": "---\nid: sprint-07\ngoal: G\nstories: [S-001]\n---\n" });
    expect(loadSprint(dir, "sprint-7")).toEqual({
      id: "sprint-07",
      number: 7,
      goal: "G",
      stories: ["S-001"],
    });
  });

  it("refuses an id that does not match its file and a goal that is not text", () => {
    const dir = project({
      "sprint-01.md": "---\nid: sprint-1\nstories: []\n---\n",
      "sprint-02.md": "---\nid: sprint-02\ngoal: [x]\nstories: []\n---\n",
    });
    expect(() => loadSprint(dir, "sprint-01")).toThrow(ReportError);
    expect(() => loadSprint(dir, "sprint-02")).toThrow(/goal/);
  });

  it("ignores files whose names are not sprint-N.md", () => {
    const dir = project({ "sprint-01.txt": "", "notes.md": "" });
    expect(() => loadSprint(dir, "sprint-01")).toThrow(/no sprint file/);
  });
});
