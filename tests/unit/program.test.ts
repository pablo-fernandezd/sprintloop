import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Story } from "../../src/model/schema.js";
import { createProgram, typedName } from "../../src/program.js";
import { packageVersion } from "../../src/version.js";
import { runGate } from "../../src/workflow/gates.js";
import { parseWorkflow } from "../../src/workflow/workflow.js";

describe("createProgram", () => {
  it("is named spl", () => {
    expect(createProgram().name()).toBe("spl");
  });

  it("reports the package version", () => {
    expect(createProgram().version()).toBe(packageVersion());
  });
});

describe("typedName", () => {
  it("is the command as a person types it, at each level", () => {
    const program = createProgram();
    const ledger = program.commands.find((c) => c.name() === "ledger");
    const check = ledger?.commands.find((c) => c.name() === "check");
    expect([program, ledger, check].map((c) => c && typedName(c))).toEqual([
      "spl",
      "spl ledger",
      "spl ledger check",
    ]);
  });
});

describe("gates registered by createProgram", () => {
  it("make spl move run the oracle check of dod_local", async () => {
    createProgram();
    const root = mkdtempSync(join(tmpdir(), "spl-program-"));
    try {
      const workflow = parseWorkflow({
        version: 1,
        states: [{ id: "a" }],
        gates: { dod_local: { commands: ['node -e "process.exit(0)"'] } },
      });
      const story = { id: "S-001" } as Story;
      const r = await runGate("dod_local", { root, story, workflow, confirmed: new Set() });
      expect(r.ok).toBe(false);
      expect(r.details.join("\n")).toContain("oracle check failed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("PATH of a command", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const during = async (path: string | undefined) => {
    vi.stubEnv("PATH", path);
    let seen: string | undefined;
    const program = createProgram();
    program.command("show").action(() => {
      seen = process.env.PATH;
    });
    await program.parseAsync(["node", "spl", "show"]);
    return seen;
  };

  it("keeps the absolute entries, in their order", async () => {
    expect(await during(".:/b::bin:/a/x:../c:~/d:")).toBe("/b:/a/x");
  });

  it("is the system's folders when no entry is absolute", async () => {
    for (const path of ["", ".", ":", undefined]) {
      expect(await during(path)).toBe("/usr/bin:/bin");
    }
  });
});
