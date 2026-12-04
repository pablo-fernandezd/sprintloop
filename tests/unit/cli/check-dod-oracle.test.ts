import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDod } from "../../../src/cli/check.js";

const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the S-014 project with empty protected_paths: the oracle check cannot pass. */
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-dod-oracle-"));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  const file = join(dir, ".sprint", "workflow.yaml");
  const text = readFileSync(file, "utf8").replace(
    /protected_paths:\n(?: {4}- .*\n)+/,
    "protected_paths: []\n",
  );
  writeFileSync(file, text);
  return dir;
}

describe("checkDod and the oracle option (S-037)", () => {
  it("runs the oracle check when the caller leaves `oracle` unset", async () => {
    const dir = project();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((m: unknown) => void errors.push(String(m)));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await checkDod("S-301", { dir, timeout: "60", stopHook: true });
    expect(code).toBe(2);
    expect(errors.join("\n")).toContain("oracle.protected_paths is empty");
  });

  it("skips it only when `oracle` is false", async () => {
    const dir = project();
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m: unknown) => void logs.push(String(m)));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await checkDod("S-301", { dir, timeout: "60", stopHook: true, oracle: false });
    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("oracle check skipped");
    expect(existsSync(join(dir, "run.log"))).toBe(true);
  });
});
