// Acceptance test for S-002 AC3. Locked oracle: do not edit while S-002 is in progress.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("S-002 AC3: spl --version", () => {
  it("prints the package version from the built CLI", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    const out = execFileSync(process.execPath, ["dist/cli.js", "--version"], { encoding: "utf8" });
    expect(out.trim()).toBe(pkg.version);
  });
});
