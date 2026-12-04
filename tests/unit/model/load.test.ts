import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "../../../src/model/load.js";
import { crossCheck } from "../../../src/model/validate.js";

let root = "";

const story = (id: string, extra = "") =>
  `---\nid: ${id}\ntitle: Story ${id}\nepic: E1\nstatus: backlog\nrisk: low\nsprint: 0\n${extra}scope:\n  include: ["src/**"]\n---\n`;

function write(path: string, text: string) {
  const file = join(root, ".sprint", path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-load-"));
  write("epics/E1.md", "---\nid: E1\ntitle: Epic\nstories: [S-001, S-002]\n---\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const problems = () => {
  const project = loadProject(root);
  return [...project.problems, ...crossCheck(project)].map((p) => `${p.field ?? ""}: ${p.message}`);
};

describe("loadProject", () => {
  it("reports a broken story once, not again as unknown wherever it is referenced", () => {
    write("stories/S-001.md", story("S-001").replace("risk: low", "risk: extreme"));
    write("stories/S-002.md", story("S-002", "depends_on: [S-001]\n"));
    expect(problems()).toEqual(["risk: must be one of: low, medium, high"]);
  });

  it("rejects unknown keys, so a typo cannot silently drop a field", () => {
    write("stories/S-001.md", story("S-001", "depend_on: [S-002]\n"));
    write("stories/S-002.md", story("S-002"));
    expect(problems()).toEqual([': Unrecognized key: "depend_on"']);
  });

  it("requires epic ids to match their file names", () => {
    write("epics/E2.md", "---\nid: E1\ntitle: Copy\n---\n");
    write("stories/S-001.md", story("S-001"));
    write("stories/S-002.md", story("S-002"));
    expect(problems()).toEqual(["id: must match the file name (E2.md)"]);
  });

  it("reports a stories path that is not a directory instead of crashing", () => {
    write("stories", "not a directory");
    expect(problems()).toContain(": must be a directory");
  });

  it("reports a .sprint path that is not a directory", () => {
    rmSync(join(root, ".sprint"), { recursive: true });
    writeFileSync(join(root, ".sprint"), "");
    expect(problems()).toEqual([": must be a directory"]);
  });

  it("reports a file that is not regular instead of reading it (a FIFO would block)", () => {
    write("stories/S-001.md", story("S-001"));
    mkdirSync(join(root, ".sprint", "exceptions"), { recursive: true });
    const fifo = join(root, ".sprint", "exceptions", "X-001.md");
    if (spawnSync("mkfifo", [fifo]).status !== 0) mkdirSync(fifo);
    expect(problems()).toContain(": must be a regular file");
  });
});
