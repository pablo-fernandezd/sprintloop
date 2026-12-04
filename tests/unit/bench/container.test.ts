import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  containerName,
  containerUser,
  HARDENING,
  mounts,
  runArgs,
} from "../../../src/bench/container.js";

const dir = mkdtempSync(join(tmpdir(), "container-unit-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const folder = join(dir, "folder");
const file = join(dir, "file.json");
mkdirSync(folder);
writeFileSync(file, "{}");

describe("containerUser", () => {
  it("is the runner's uid and gid, and refuses root", () => {
    expect(containerUser(1001, 1002)).toBe("1001:1002");
    expect(containerUser(1000, 0)).toBe("1000:0");
    expect(() => containerUser(0, 0)).toThrow(/root/);
    expect(() => containerUser(0, 1001)).toThrow(/root/);
  });
});

describe("mounts", () => {
  it("binds each path at the same place, read-only where asked", () => {
    expect(mounts([{ path: folder }, { path: file, readonly: true, file: true }])).toEqual([
      "--mount",
      `type=bind,source=${folder},target=${folder}`,
      "--mount",
      `type=bind,source=${file},target=${file},readonly`,
    ]);
  });

  it("refuses a link, a missing path, the wrong kind and a path --mount would misread", () => {
    const link = join(dir, "link");
    symlinkSync(folder, link);
    const comma = join(dir, "a,b");
    mkdirSync(comma);
    for (const bad of [
      { path: link },
      { path: join(dir, "missing") },
      { path: file },
      { path: folder, file: true },
      { path: "relative/folder" },
      { path: comma },
      { path: `${folder}"x` },
      { path: `${folder}\nx` },
    ]) {
      expect(() => mounts([bad]), JSON.stringify(bad)).toThrow(/cannot mount/);
    }
  });
});

describe("runArgs", () => {
  it("passes harness values by value and the runner's variables by name only", () => {
    const args = runArgs({
      name: "spl-bench-x-S-001",
      user: "1001:1001",
      binds: [{ path: folder }],
      workdir: folder,
      env: { HOME: folder },
      byName: ["ANTHROPIC_API_KEY"],
      image: `sha256:${"0".repeat(64)}`,
      command: ["claude", "-p", "--", "text"],
    });
    expect(args).toEqual([
      "run",
      ...["--name", "spl-bench-x-S-001", "--user", "1001:1001"],
      ...HARDENING,
      ...["--mount", `type=bind,source=${folder},target=${folder}`, "--workdir", folder],
      ...["-e", `HOME=${folder}`, "-e", "ANTHROPIC_API_KEY"],
      `sha256:${"0".repeat(64)}`,
      ...["claude", "-p", "--", "text"],
    ]);
  });

  it("names each container apart", () => {
    const a = containerName("S-001");
    expect(a).toMatch(/^spl-bench-[0-9a-f]{12}-S-001$/);
    expect(containerName("S-001")).not.toBe(a);
  });
});
