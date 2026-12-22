import type { Command } from "commander";
import { warn } from "../../security/common.js";

/**
 * Drops the warnings that `yaml` emits while a hook parses the project's files: they quote the
 * files and are no part of the hook's answer. Every other warning is emitted as before.
 */
function dropYamlWarnings(): void {
  const emit = process.emitWarning as (...args: unknown[]) => void;
  process.emitWarning = (warning: unknown, ...rest: unknown[]) => {
    const yaml =
      (warning instanceof Error && warning.name === "YAMLWarning") ||
      (typeof warning === "string" && warning.startsWith("Keys with collection values will be "));
    if (!yaml) emit.call(process, warning, ...rest);
  };
}

/**
 * The action of a hook that blocks with exit status 2. The hook answers its own errors; one that
 * leaves `run`, such as that of a module that is missing, blocks too. So `run` holds every import.
 */
const blocking =
  <Args extends unknown[]>(event: string, run: (...args: Args) => Promise<void>) =>
  async (...args: Args): Promise<void> => {
    try {
      await run(...args);
    } catch (err) {
      warn(`Sprintloop ${event} hook failed closed: ${(err as Error)?.message ?? err}`);
      process.exitCode = 2;
    }
  };

export function registerHook(program: Command): void {
  const hook = program
    .command("hook")
    .description("run a Claude Code hook of the sprintloop plugin (hook JSON on stdin)")
    .hook("preAction", dropYamlWarnings);
  hook
    .command("pre-tool-use")
    .description("deny edits to the locked test oracle while a story is in progress")
    .action(
      blocking("PreToolUse", async () => {
        const { finished } = await import("../../hooks/protect-oracle/main.js");
        if (!finished) throw new Error("the check did not run to its end");
      }),
    );
  hook
    .command("post-tool-use")
    .description("block when a locked test or fixture no longer matches HEAD after a tool call")
    .action(
      blocking("PostToolUse", async () => {
        const { readHookInput, TOOL_HOOK_END_MS } = await import("../../hooks/input.js");
        const { failedClosed, postToolUse } = await import("../../hooks/protect-oracle/state.js");
        const { code, message } = await readHookInput().then(
          (text) => postToolUse(text, process.env, TOOL_HOOK_END_MS),
          failedClosed,
        );
        // Not through `warn`: its names are for the reader to copy, in the list and in the commands.
        if (message !== "") console.error(message);
        process.exitCode = code;
      }),
    );
  hook
    .command("stop")
    .description("block the stop while the Definition of Done of a story in progress fails")
    .option("--no-oracle", "skip the oracle check (for the evaluation harness only)")
    .action(
      blocking("Stop", async (options: { oracle: boolean }) => {
        const { stopHook } = await import("../hook.js");
        process.exitCode = await stopHook(options.oracle !== false);
      }),
    );
  hook
    .command("session-end")
    .description("append the session's story, duration and tokens to .sprint/ledger.jsonl")
    .action(async () => {
      const { sessionEndHook } = await import("../hook.js");
      process.exitCode = await sessionEndHook();
    });
}
