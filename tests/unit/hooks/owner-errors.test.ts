import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// `stat` of a path named in `failing` throws EACCES, as for a folder the user cannot enter.
const failing = new Set<string>();
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const statSync = ((path: string, options?: object) => {
    if (failing.has(String(path))) {
      throw Object.assign(new Error(`EACCES: permission denied, stat '${path}'`), {
        code: "EACCES",
      });
    }
    return fs.statSync(path, options);
  }) as typeof fs.statSync;
  return { ...fs, statSync, default: { ...fs, statSync } };
});

const { ownedProject } = await import("../../../src/hooks/owner.js");

const dirs: string[] = [];
afterEach(() => {
  failing.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ownedProject when stat fails", () => {
  it("counts a .sprint whose target cannot be reached, or a folder that cannot be read, as none", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-owner-err-")));
    dirs.push(dir);
    mkdirSync(join(dir, ".sprint"));
    expect(ownedProject(dir)).toBe(true);
    failing.add(join(dir, ".sprint"));
    expect(ownedProject(dir)).toBe(false);
    failing.clear();
    failing.add(dir);
    expect(ownedProject(dir)).toBe(false);
  });
});
