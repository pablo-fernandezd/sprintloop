// The governance of one condition (E7's table), written outside the workspace by `spl bench
// prepare` (S-027): the writer's settings with the condition's hooks, the Stop launcher, the
// `.sprint/` files the workspace starts with, and the reviewer agent for review runs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";

/** Where each condition differs, as in E7's table. `baseline` has no Sprintloop mechanism. */
export const ROWS: Record<string, { oracle: boolean; stop: boolean; review: boolean }> = {
  baseline: { oracle: false, stop: false, review: false },
  full: { oracle: true, stop: true, review: true },
  "no-locked-tests": { oracle: false, stop: true, review: true },
  "no-gates": { oracle: true, stop: false, review: true },
  "no-clean-review": { oracle: true, stop: true, review: false },
};

/** The line `spl check dod` prints when it skips the oracle check (S-037). */
export const NO_ORACLE_MARKER = "oracle check skipped (--no-oracle)";

export const packageFile = (path: string) =>
  fileURLToPath(new URL(`../../${path}`, import.meta.url));

type Hook = { type: "command"; command: string; args: string[]; timeout?: number };
type PluginGroup = { matcher?: string; hooks: { timeout?: number; onFailure?: string }[] };

/** Quotes a value for `sh`. */
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The Stop launcher. Claude Code ignores `onFailure` on Stop, so every exit of spl but 0 and 2 (a
 * crash, a signal, an spl without the option) becomes 2, which blocks the stop. An exit 0 must
 * print spl's report, which it prints only after a Definition of Done ran: with no story in
 * progress (one set to done, or .sprint/ removed) spl exits 0 silently. With `--no-oracle`, the
 * report must also say that the oracle check was skipped.
 */
export function stopLauncher(node: string, cli: string, noOracle: boolean): string {
  const command = [node, cli, "hook", "stop", ...(noOracle ? ["--no-oracle"] : [])];
  const marker = noOracle
    ? `case $out in
  *${quote(NO_ORACLE_MARKER)}*) ;;
  *) fail "spl did not report that it skipped the oracle check" ;;
esac
`
    : "";
  return `#!/bin/sh
# Stop hook launcher written by spl bench prepare (S-027). The hook input stays on stdin.
out=$(${command.map(quote).join(" ")})
code=$?
fail() {
  [ -n "$out" ] && printf '%s\\n' "$out" >&2
  printf 'Sprintloop Stop hook failed closed: %s\\n' "$1" >&2
  exit 2
}
case $code in
  0) ;;
  2)
    [ -n "$out" ] && printf '%s\\n' "$out" >&2
    exit 2
    ;;
  *) fail "spl hook stop exited with code $code" ;;
esac
[ -n "$out" ] || fail "spl ran no Definition of Done: no story is in progress"
${marker}[ -n "$out" ] && printf '%s\\n' "$out"
exit 0
`;
}

export interface GovernanceInput {
  condition: string;
  /** The benchmark's id, the title of its epic. */
  id: string;
  /** The stories' shared epic. */
  epic: string;
  visibleFolder: string;
  /** Node and spl's entry point, by absolute path: the hooks call them. */
  node: string;
  cli: string;
}

/** Writes the governance folder `dir` for one condition; `dir` is absolute. */
export function writeGovernance(dir: string, input: GovernanceInput): void {
  const row = ROWS[input.condition];
  if (!row) throw new Error(`unknown condition ${input.condition}`);
  const write = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const plugin = JSON.parse(readFileSync(packageFile("plugin/hooks/hooks.json"), "utf8")) as {
    hooks: Record<string, PluginGroup[]>;
  };
  const { node, cli } = input;
  // Each hook keeps the plugin's matcher, timeout and onFailure, with spl by absolute path.
  const group = (event: string, command: string, args: string[]) => {
    const p = plugin.hooks[event]?.[0];
    const h = p?.hooks[0];
    if (!p || !h || p.hooks.length !== 1) throw new Error(`the plugin has no single ${event} hook`);
    const hook: Hook = { type: "command", command, args };
    if (h.timeout !== undefined) hook.timeout = h.timeout;
    const full = h.onFailure === undefined ? hook : { ...hook, onFailure: h.onFailure };
    return [p.matcher === undefined ? { hooks: [full] } : { matcher: p.matcher, hooks: [full] }];
  };
  const hooks: Record<string, unknown> = {};
  if (row.oracle) hooks.PreToolUse = group("PreToolUse", node, [cli, "hook", "pre-tool-use"]);
  if (row.stop) {
    const launcher = join(dir, "writer", "stop.sh");
    write("writer/stop.sh", stopLauncher(node, cli, !row.oracle));
    // A missing or unreadable launcher must block too: bash would exit 127, which does not.
    hooks.Stop = group("Stop", "/bin/sh", [
      "-c",
      '[ -r "$0" ] || exit 2; . "$0"; exit 2',
      launcher,
    ]);
  }
  if (input.condition !== "baseline") {
    hooks.SessionEnd = group("SessionEnd", node, [cli, "hook", "session-end"]);
    const workflow = parse(readFileSync(packageFile("templates/sprint/workflow.yaml"), "utf8"), {
      logLevel: "error",
    });
    workflow.oracle.protected_paths = [`${input.visibleFolder}/**`];
    delete workflow.gates.dod_local.commands; // S-028 sets them for each story
    write("sprint/workflow.yaml", stringify(workflow));
    const front = `id: ${input.epic}\ntitle: ${JSON.stringify(input.id)}\nstories: []\n`;
    write(`sprint/epics/${input.epic}.md`, `---\n${front}---\n`);
  }
  write("writer/settings.json", `${JSON.stringify({ hooks }, null, 2)}\n`);
  if (row.review)
    write("review/reviewer.md", readFileSync(packageFile("plugin/agents/reviewer.md")));
}
