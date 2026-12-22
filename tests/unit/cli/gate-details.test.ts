import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function edit(file: string, from: string, to: string): void {
  const text = readFileSync(join(dir, file), "utf8");
  expect(text).toContain(from);
  writeFileSync(join(dir, file), text.replace(from, to));
}

it("check dod and move show a tab in a failed command's output as a space", () => {
  dir = mkdtempSync(join(tmpdir(), "spl-details-"));
  cpSync("tests/fixtures/locked/S-014/project", dir, { recursive: true });
  edit(".sprint/workflow.yaml", "- node tools/step.mjs amber 0", "- cat out.txt; exit 3");
  edit(".sprint/stories/S-301.md", "status: specified", "status: in_progress");
  writeFileSync(join(dir, "out.txt"), "\tx_test.go:12:\t\u001b[31mbad\n");
  const shows = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args, "-d", dir], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stdout, args.join(" ")).toContain("\n     x_test.go:12: ?[31mbad\n");
  };
  shows("check", "dod", "S-301", "--no-oracle");
  // A gate with a name of its own, which runs its commands without the oracle check.
  edit(".sprint/workflow.yaml", "gates: [dod_local]", "gates: [other]");
  edit(".sprint/workflow.yaml", "  dod_local:", "  other:");
  shows("move", "S-301", "verified");
});
