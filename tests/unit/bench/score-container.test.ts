// The host's read of a scoring container's reports folder (S-034, S-082).
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { REPORT, readReport } from "../../../src/bench/score-container.js";

const scratch = fs.mkdtempSync(join(tmpdir(), "s082-reports-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
let n = 0;
function folder(names: string[]) {
  const dir = join(scratch, `f${n++}`);
  fs.mkdirSync(dir);
  for (const name of names) fs.writeFileSync(join(dir, name), "<testsuites/>");
  return dir;
}

describe("readReport", () => {
  it("reads the one report, and nothing from an empty folder", () => {
    expect(readReport(folder([REPORT]))).toBe("<testsuites/>");
    expect(readReport(folder([]))).toBeUndefined();
  });

  it("refuses another name, alone or beside the report, and never echoes it", () => {
    for (const names of [["other.xml"], [REPORT, "other.xml"]])
      expect(() => readReport(folder(names))).toThrow(/^the reports folder holds more than/);
    expect(() => readReport(join(scratch, "none"))).toThrow("cannot read the reports folder");
  });

  it("stops at the second name, however many the folder holds", () => {
    const dir = folder(Array.from({ length: 500 }, (_, i) => `extra-${i}`));
    const read = vi.spyOn(fs.Dir.prototype, "readSync");
    expect(() => readReport(dir)).toThrow(/holds more than/);
    expect(read).toHaveBeenCalled();
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
