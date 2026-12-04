import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { benchStopProblem, sprintHashes } from "../../../src/bench/expect.js";

const scratch = mkdtempSync(join(tmpdir(), "spl-expect-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  delete process.env.SPL_BENCH_EXPECT;
});

let n = 0;
function workspace() {
  const root = join(scratch, `ws-${n++}`);
  mkdirSync(join(root, ".sprint", "stories"), { recursive: true });
  writeFileSync(join(root, ".sprint", "workflow.yaml"), "gates: {}\n");
  writeFileSync(join(root, ".sprint", "stories", "S-001.md"), "---\nid: S-001\n---\n");
  const file = join(scratch, `expect-${n}.json`);
  writeFileSync(file, JSON.stringify(sprintHashes(root)));
  process.env.SPL_BENCH_EXPECT = file;
  return root;
}

describe("benchStopProblem", () => {
  it("checks nothing outside a benchmark run", () => {
    expect(benchStopProblem(scratch)).toBeUndefined();
  });

  it("passes on the placed files, and ignores the ledger", () => {
    const root = workspace();
    writeFileSync(join(root, ".sprint", "ledger.jsonl"), "{}\n");
    expect(benchStopProblem(root)).toBeUndefined();
  });

  it("names a changed, added or removed file", () => {
    const root = workspace();
    writeFileSync(join(root, ".sprint", "workflow.yaml"), "gates: {x: 1}\n");
    writeFileSync(join(root, ".sprint", "stories", "S-002.md"), "x");
    expect(benchStopProblem(root)).toBe(
      "the runner's files changed: .sprint/stories/S-002.md, .sprint/workflow.yaml",
    );
  });

  it("fails closed on a linked .sprint or a missing record", () => {
    const root = workspace();
    const link = join(scratch, `linked-${n}`);
    mkdirSync(link);
    symlinkSync(join(root, ".sprint"), join(link, ".sprint"));
    expect(benchStopProblem(link)).toBe(".sprint is not a folder");
    process.env.SPL_BENCH_EXPECT = join(scratch, "missing.json");
    expect(benchStopProblem(root)).toMatch(/^cannot check the runner's files/);
  });
});
