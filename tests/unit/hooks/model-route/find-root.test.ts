import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findRoot } from "../../../../src/hooks/model-route/route.js";

const failing = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const native = (path: string) => {
    if (path === failing.path) throw new Error("ENOENT: no such file or directory");
    return real.realpathSync.native(path);
  };
  return { ...real, realpathSync: Object.assign(real.realpathSync.bind(null), { native }) };
});

const dirs: string[] = [];
afterEach(() => {
  failing.path = "";
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("findRoot", () => {
  it("takes a folder whose real path cannot be resolved as no project, and looks above it", () => {
    const outer = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "spl-find-root-")));
    dirs.push(outer);
    const inner = join(outer, "inner");
    fs.mkdirSync(join(inner, ".sprint"), { recursive: true });
    fs.mkdirSync(join(outer, ".sprint"));
    expect(findRoot(inner)).toBe(inner);
    failing.path = inner;
    expect(findRoot(inner)).toBe(outer);
  });
});
