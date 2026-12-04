import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NO_ORACLE_MARKER, stopLauncher, writeGovernance } from "../../../src/bench/governance.js";

const BIN = { node: "/usr/bin/node", cli: "/opt/spl/dist/cli.js" };
const scratch = mkdtempSync(join(tmpdir(), "spl-governance-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("stopLauncher", () => {
  it("quotes paths that hold quotes and spaces", () => {
    const dir = join(scratch, "it's a dir");
    spawnSync("mkdir", ["-p", dir]);
    const stub = join(dir, "spl $(x).cjs");
    writeFileSync(stub, `console.log(${JSON.stringify(NO_ORACLE_MARKER)});`);
    const script = join(scratch, "stop.sh");
    writeFileSync(script, stopLauncher(process.execPath, stub, true));
    const r = spawnSync("/bin/sh", [script], { input: "{}", encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(NO_ORACLE_MARKER);
  });

  it("does not take the marker from spl's stderr alone", () => {
    const stub = join(scratch, "stderr.cjs");
    writeFileSync(stub, `console.error(${JSON.stringify(NO_ORACLE_MARKER)});`);
    const script = join(scratch, "stop-stderr.sh");
    writeFileSync(script, stopLauncher(process.execPath, stub, true));
    expect(spawnSync("/bin/sh", [script], { input: "{}" }).status).toBe(2);
  });
});

describe("writeGovernance", () => {
  it("refuses an unknown condition", () => {
    const input = { condition: "partial", id: "b", epic: "E1", visibleFolder: "given", ...BIN };
    expect(() => writeGovernance(join(scratch, "unknown"), input)).toThrow(/unknown condition/);
  });

  it("gives baseline an empty hooks object and nothing else", () => {
    const dir = join(scratch, "baseline");
    writeGovernance(dir, {
      condition: "baseline",
      id: "b",
      epic: "E1",
      visibleFolder: "given",
      ...BIN,
    });
    expect(readdirSync(dir)).toEqual(["writer"]);
    expect(JSON.parse(readFileSync(join(dir, "writer/settings.json"), "utf8"))).toEqual({
      hooks: {},
    });
  });

  it("quotes an epic title that YAML would read as a number", () => {
    const dir = join(scratch, "numeric");
    writeGovernance(dir, {
      condition: "full",
      id: "1.0",
      epic: "E2",
      visibleFolder: "v/x",
      ...BIN,
    });
    const epic = readFileSync(join(dir, "sprint/epics/E2.md"), "utf8");
    expect(epic).toBe('---\nid: E2\ntitle: "1.0"\nstories: []\n---\n');
    expect(readFileSync(join(dir, "sprint/workflow.yaml"), "utf8")).toContain("- v/x/**");
  });
});
