import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { init, planInit, TEMPLATE_DIR } from "../../../../src/cli/init/init.js";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "spl-init-unit-"));
  dirs.push(dir);
  return dir;
};

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the shipped template", () => {
  it("holds a byte-for-byte copy of this repository's workflow", () => {
    expect(readFileSync(join(TEMPLATE_DIR, "workflow.yaml"), "utf8")).toBe(
      readFileSync(".sprint/workflow.yaml", "utf8"),
    );
  });

  it("is listed in the files that npm publishes", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { files: string[] };
    expect(pkg.files).toContain("templates");
  });
});

describe("planInit", () => {
  it("lists parents before children, with forward slashes", () => {
    const template = temp();
    mkdirSync(join(template, "b"));
    writeFileSync(join(template, "b/x.md"), "x");
    writeFileSync(join(template, "a.yaml"), "a");
    expect(planInit(template).map((e) => [e.path, e.kind])).toEqual([
      [".sprint", "dir"],
      [".sprint/a.yaml", "file"],
      [".sprint/b", "dir"],
      [".sprint/b/x.md", "file"],
    ]);
  });
});

describe("init", () => {
  it("refuses a target that is not a directory", () => {
    const missing = join(temp(), "nope");
    expect(init({ dir: missing })).toBe(1);
    expect(() => readdirSync(missing)).toThrow();
  });

  it("refuses a .sprint that is a broken symlink, and leaves it", () => {
    const dir = temp();
    symlinkSync(join(dir, "missing-target"), join(dir, ".sprint"));
    expect(init({ dir })).toBe(1);
    expect(readdirSync(dir)).toEqual([".sprint"]);
  });

  it("removes what it created when a copy fails, so nothing changes", () => {
    const dir = temp();
    writeFileSync(join(dir, "keep.txt"), "keep");
    const plan = () => [
      { path: ".sprint", kind: "dir" as const },
      { path: ".sprint/epics", kind: "dir" as const },
      { path: ".sprint/workflow.yaml", kind: "file" as const, source: join(dir, "missing.yaml") },
    ];
    expect(init({ dir }, plan)).toBe(1);
    expect(readdirSync(dir)).toEqual(["keep.txt"]);
  });

  it("creates every planned entry and nothing else", () => {
    const dir = temp();
    expect(init({ dir })).toBe(0);
    const files = planInit()
      .filter((e) => e.kind === "file")
      .map((e) => e.path);
    for (const file of files)
      expect(readFileSync(join(dir, file), "utf8").length).toBeGreaterThan(0);
    expect(readdirSync(join(dir, ".sprint")).sort()).toEqual(readdirSync(TEMPLATE_DIR).sort());
    // The next step is a line of its own, after an empty one.
    expect(vi.mocked(console.log).mock.calls.slice(-2)).toEqual([
      [""],
      ["Next: edit the sample epic and story, then run spl validate."],
    ]);
  });
});
