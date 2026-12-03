import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkStoryDod } from "../../../../src/gates/dod/check.js";

const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(commands: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-dod-deadline-"));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  const file = join(dir, ".sprint", "workflow.yaml");
  const list = commands.map((c) => `      - ${JSON.stringify(c)}`).join("\n");
  const text = readFileSync(file, "utf8").replace(
    / {4}commands:\n(?: {6}- .*\n)+/,
    `    commands:\n${list}\n`,
  );
  writeFileSync(file, text);
  return dir;
}

describe("checkStoryDod with a deadline", () => {
  it("starts no command once the deadline has passed, and fails", async () => {
    const dir = project(["node tools/step.mjs amber 0"]);
    const report = await checkStoryDod(dir, "S-301", { deadlineMs: Date.now() - 1 });
    expect(report.kind === "done" && report.ok).toBe(false);
    expect(existsSync(join(dir, "run.log"))).toBe(false);
    expect(JSON.stringify(report)).toContain("ran out");
  });

  it("cuts a command's own timeout to the time left", async () => {
    const dir = project(['node -e "setTimeout(() => {}, 20000)"', "node tools/step.mjs basil 0"]);
    const started = Date.now();
    const report = await checkStoryDod(dir, "S-301", {
      timeoutMs: 60_000,
      deadlineMs: started + 1000,
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(report.kind === "done" && report.ok).toBe(false);
    expect(existsSync(join(dir, "run.log"))).toBe(false);
  });
});
