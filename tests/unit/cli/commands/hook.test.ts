import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { YAMLWarning } from "yaml";
import { registerHook } from "../../../../src/cli/commands/hook.js";

const stopHook = vi.hoisted(() => vi.fn<(oracle: boolean) => Promise<number>>());
vi.mock("../../../../src/cli/hook.js", () => ({ stopHook }));

let errors: string[] = [];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((text: string) => void errors.push(text));
  // Each run of a hook replaces it: `restoreAllMocks` puts Node's own back.
  vi.spyOn(process, "emitWarning").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

/** Runs `spl hook <args>`, and with `probe` as the action of the command `probe`. */
async function run(args: string[], probe: () => void = () => {}): Promise<void> {
  const program = new Command();
  registerHook(program);
  program.commands[0]?.command("probe").action(probe);
  await program.parseAsync(["hook", ...args], { from: "user" });
}

describe("spl hook stop", () => {
  it("passes the status of its checks on, and whether to check the oracle", async () => {
    stopHook.mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    await run(["stop"]);
    expect(process.exitCode).toBe(2);
    await run(["stop", "--no-oracle"]);
    expect(process.exitCode).toBe(0);
    expect(stopHook.mock.calls).toEqual([[true], [false]]);
    expect(errors).toEqual([]);
  });

  it("blocks when its checks throw, with the reason in one line", async () => {
    stopHook.mockRejectedValueOnce(new Error("one\ntwo ::x"));
    await run(["stop"]);
    expect(process.exitCode).toBe(2);
    expect(errors).toEqual(["Sprintloop Stop hook failed closed: one?two :\u2060:x"]);
  });

  it("blocks when what they throw is no error", async () => {
    for (const thrown of ["text", undefined]) {
      errors = [];
      stopHook.mockRejectedValueOnce(thrown);
      await run(["stop"]);
      expect(process.exitCode).toBe(2);
      expect(errors).toEqual([`Sprintloop Stop hook failed closed: ${thrown}`]);
    }
  });
});

describe("warnings during a hook", () => {
  it("are dropped when they are the yaml library's, and emitted as before otherwise", async () => {
    const emitted = vi.mocked(process.emitWarning);
    const other = new Error("other");
    await run(["probe"], () => {
      process.emitWarning(new YAMLWarning([0, 1], "TAG_RESOLVE_FAILED", "a tag"));
      process.emitWarning("Keys with collection values will be stringified");
      process.emitWarning(other);
      process.emitWarning("text", "DeprecationWarning", "DEP1");
    });
    expect(emitted.mock.calls).toEqual([[other], ["text", "DeprecationWarning", "DEP1"]]);
  });
});
