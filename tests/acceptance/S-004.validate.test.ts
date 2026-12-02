// Acceptance tests for S-004. Locked oracle: do not edit while S-004 is in progress.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const FIXTURES = "tests/fixtures/locked/S-004";

function spl(...args: string[]) {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("S-004 AC1: a valid .sprint directory", () => {
  it("exits 0 and reports the number of epics and stories", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/valid`);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/1 epic\b/);
    expect(r.out).toMatch(/2 stories\b/);
  });

  it("validates this repository's own backlog", () => {
    const r = spl("validate");
    expect(r.code).toBe(0);
  });
});

describe("S-004 AC2: a story with missing or invalid fields", () => {
  it("exits 1 and names the file, the field and the problem", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/invalid-field`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("S-001.md");
    expect(r.out).toMatch(/risk.*(low|medium|high)/);
    expect(r.out).toMatch(/title/);
  });
});

describe("S-004 AC3: dependency problems", () => {
  it("names an unknown dependency", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/unknown-dep`);
    expect(r.code).toBe(1);
    expect(r.out).toContain("S-002");
    expect(r.out).toContain("S-099");
  });

  it("names the stories in a dependency cycle", () => {
    const r = spl("validate", "--dir", `${FIXTURES}/cycle`);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/cycle/i);
    expect(r.out).toContain("S-001");
    expect(r.out).toContain("S-002");
  });
});
