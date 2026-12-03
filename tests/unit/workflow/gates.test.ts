import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerDodGate } from "../../../src/gates/dod/check.js";
import type { Story } from "../../../src/model/schema.js";
import {
  type GateContext,
  registerGate,
  runCommand,
  runGate,
  runGates,
} from "../../../src/workflow/gates.js";
import { parseWorkflow } from "../../../src/workflow/workflow.js";

const story: Story = {
  id: "S-001",
  title: "Story",
  epic: "E1",
  status: "backlog",
  risk: "low",
  sprint: 0,
  depends_on: [],
  scope: { include: [] },
  file: "S-001.md",
  body: "",
};

const workflow = parseWorkflow({
  version: 1,
  states: [{ id: "backlog" }],
  gates: {
    green: { commands: ['node -e "process.exit(0)"'] },
    red: { commands: ['node -e "console.log(42); process.exit(4)"', "never-runs"] },
    coded: { commands: ['node -e "process.exit(0)"'] },
    both: { commands: ['node -e "process.exit(5)"'] },
    partial: { commands: ['node -e "process.exit(0)"'], also: ["oracle unchanged"] },
    human_approval: {},
  },
});

const context = (confirmed: string[] = []): GateContext => ({
  root: ".",
  story,
  workflow,
  confirmed: new Set(confirmed),
});

describe("command gates", () => {
  it("passes when every command exits 0", async () => {
    expect(await runGate("green", context())).toMatchObject({ ok: true, kind: "automated" });
  });

  it("stops at the first failing command and keeps its output", async () => {
    const r = await runGate("red", context());
    expect(r.ok).toBe(false);
    expect(r.details[0]).toMatch(/exit 4/);
    expect(r.details).toContain("42");
    expect(r.details.join("\n")).not.toContain("never-runs");
  });

  it("cannot be overridden with --confirm", async () => {
    expect((await runGate("red", context(["red"]))).ok).toBe(false);
  });
});

describe("declared conditions without code", () => {
  it("are reported as not checked yet", async () => {
    expect(await runGate("partial", context())).toMatchObject({
      ok: true,
      unchecked: ["oracle unchanged"],
    });
  });
});

describe("undeclared gates", () => {
  it("fail even when confirmed", async () => {
    expect(await runGate("nonexistent", context(["nonexistent"]))).toMatchObject({ ok: false });
  });
});

describe("manual gates with declared conditions", () => {
  it("list the conditions the person attests", async () => {
    const wf = parseWorkflow({
      version: 1,
      states: [{ id: "backlog" }],
      gates: { dor: { requires: ["a criterion", "a risk"] } },
    });
    const r = await runGate("dor", { ...context(["dor"]), workflow: wf });
    expect(r.details).toEqual([
      "attested with --confirm",
      "attests: a criterion",
      "attests: a risk",
    ]);
  });
});

describe("manual gates", () => {
  it("fail until a person confirms them", async () => {
    expect(await runGate("human_approval", context())).toMatchObject({ ok: false, kind: "manual" });
    expect((await runGate("human_approval", context(["human_approval"]))).ok).toBe(true);
  });
});

describe("code gates", () => {
  it("run before the gate's commands, and both are reported", async () => {
    registerGate("coded", (ctx) => ({ ok: false, details: [`${ctx.story.id} is not ready`] }));
    expect(await runGate("coded", context())).toMatchObject({
      ok: false,
      details: ["S-001 is not ready"],
    });
  });

  it("are all reported, not only the first failure", async () => {
    const results = await runGates(["red", "green", "human_approval"], context());
    expect(results.map((r) => [r.gate, r.ok])).toEqual([
      ["red", false],
      ["green", true],
      ["human_approval", false],
    ]);
  });
});

describe("code gates with commands", () => {
  it("run the commands even when the code check fails, and report both", async () => {
    registerGate("both", () => ({ ok: false, details: ["code check failed"] }));
    const r = await runGate("both", context());
    expect(r.ok).toBe(false);
    expect(r.details[0]).toBe("code check failed");
    expect(r.details[1]).toMatch(/exit 5/);
  });

  it("turn a check that throws into a failure", async () => {
    registerGate("coded", () => {
      throw new Error("boom");
    });
    const r = await runGate("coded", context());
    expect(r.ok).toBe(false);
    expect(r.details.join("\n")).toContain("boom");
  });
});

describe("runCommand", () => {
  it("cuts very long output lines and keeps only the last lines", async () => {
    const script = "for(let i=0;i<50;i++)console.log(i+':'+'y'.repeat(1000));process.exit(2)";
    const r = await runCommand(`node -e "${script}"`, ".", 10000);
    expect(r.ok).toBe(false);
    expect(r.details.length).toBe(21);
    expect(r.details[20]).toMatch(/^49:y+… \(line cut\)$/);
    expect(r.details[20]?.length).toBeLessThan(400);
  });

  it("kills the command's children on timeout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-gates-"));
    try {
      const late = join(dir, "late.txt");
      const child = `setTimeout(() => require('fs').writeFileSync(process.argv[1], 'x'), 2500)`;
      // The shell waits for node (it is not the last command), so node is a grandchild.
      const r = await runCommand(`node -e "${child}" ${JSON.stringify(late)}; echo done`, dir, 500);
      expect(r.ok).toBe(false);
      expect(r.details[0]).toMatch(/timed out/);
      await new Promise((done) => setTimeout(done, 3500));
      expect(existsSync(late)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  it("fails, without throwing, a command that spawn rejects", async () => {
    const r = await runCommand("node -e 1\0", ".", 10000);
    expect(r.ok).toBe(false);
    expect(r.details[0]).toMatch(/could not start/);
  });

  it("fails a command the shell cannot find", async () => {
    const r = await runCommand("spl-unit-no-such-program", ".", 10000);
    expect(r.ok).toBe(false);
    expect(r.details[0]).toContain("spl-unit-no-such-program");
  });
});

describe("dod_local without commands", () => {
  it("fails even when confirmed, and shows what the gate declares", async () => {
    registerDodGate();
    const wf = parseWorkflow({
      version: 1,
      states: [{ id: "backlog" }],
      gates: { dod_local: { commands: [], requires: ["security sign-off recorded"] } },
    });
    const r = await runGate("dod_local", { ...context(["dod_local"]), workflow: wf });
    expect(r.ok).toBe(false);
    expect(r.details[0]).toMatch(/no commands/);
    expect(r.details).toContain("requires: security sign-off recorded");
  });
});
