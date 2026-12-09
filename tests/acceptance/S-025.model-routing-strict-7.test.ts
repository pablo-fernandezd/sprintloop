// Reviewer-written acceptance tests for S-025 (ADR 0008), security review round 4 of #112.
// Locked oracle once committed: do not edit while S-025 is in progress.
//
// AC2: a SPRINTLOOP_MODEL_<TIER> value that is not a plain model identifier makes the hook deny
// the call to a plugin role and name the variable. A value of only whitespace is not one (it
// does not start with a letter or digit), so the call is denied, not routed to the session's
// model. The locked and strict tests check only values with a visible character, so a hook that
// trims the value and treats a blank one as unset (review round 3) passed them all.
// Kills: a blank value inherits instead of being denied.
// No network: no CLI runs, only the plugin's PreToolUse hook on temporary folders.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-025", "project");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const PLACEHOLDER = "${CLAUDE_PLUGIN_ROOT}";
const TIMEOUT = 60_000;

type Json = Record<string, unknown>;
const dirs: string[] = [];
let shim = "";

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shim = temp("spl-s025s7-bin-");
  writeFileSync(join(shim, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shim, "spl"), 0o755);
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** The PreToolUse command hook of hooks.json, as Claude Code runs it. */
function hookCommand(): [string, string[]] {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<
      string,
      Array<{ hooks: Array<{ type: string; command: string; args?: string[] }> }>
    >;
  };
  const hooks = (config.hooks.PreToolUse ?? []).flatMap((e) => e.hooks);
  const commands = hooks.filter((h) => h.type === "command");
  expect(commands.length, "PreToolUse command hooks").toBe(1);
  const hook = commands[0] as { command: string; args?: string[] };
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, join(ROOT, "plugin"));
  return hook.args !== undefined
    ? [sub(hook.command), hook.args.map(sub)]
    : ["bash", ["-c", sub(hook.command)]];
}

/** The hook's answer to an Agent call to `type`, with `vars` in its environment. */
function preToolUse(dir: string, type: string, vars: Record<string, string>) {
  const [file, args] = hookCommand();
  const toolInput = { description: "find the thing", prompt: "Where is it?", subagent_type: type };
  const r = spawnSync(file, args, {
    cwd: dir,
    env: {
      PATH: [shim, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
      HOME: dir,
      CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
      CLAUDE_PROJECT_DIR: dir,
      ...vars,
    },
    input: JSON.stringify({
      session_id: "s025-strict-7",
      transcript_path: join(dir, "transcript.jsonl"),
      cwd: dir,
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: toolInput,
      tool_use_id: "toolu_strict_6",
    }),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  const out = (r.stdout ?? "").trim();
  const json = out === "" ? undefined : (JSON.parse(out) as { hookSpecificOutput?: Json });
  return { code: r.status, out, stderr: r.stderr ?? "", answer: json?.hookSpecificOutput };
}

describe("S-025 AC2 (strict-7): a tier variable of only whitespace", () => {
  it("self-check: with the variables unset, the explorer and the reviewer keep the session's model", () => {
    const dir = temp("spl-s025s7-proj-");
    cpSync(PROJECT, dir, { recursive: true });
    for (const type of ["sprintloop:explorer", "reviewer"]) {
      const r = preToolUse(dir, type, {});
      expect(r.code, r.stderr).toBe(0);
      expect(r.answer?.permissionDecision).toBeUndefined();
      const updated = r.answer?.updatedInput as Json | undefined;
      expect(updated, r.out).toBeDefined();
      expect(updated?.model).toBeUndefined();
    }
  });

  for (const value of [" ", "   ", "\t", " \n "]) {
    it(`a variable holding ${JSON.stringify(value)} denies the call and names it`, () => {
      const dir = temp("spl-s025s7-proj-");
      cpSync(PROJECT, dir, { recursive: true });
      for (const [type, name] of [
        ["sprintloop:explorer", "SPRINTLOOP_MODEL_LIGHT"],
        ["reviewer", "SPRINTLOOP_MODEL_STRONG"],
      ] as const) {
        const r = preToolUse(dir, type, { [name]: value });
        expect(r.code, r.out).toBe(2);
        expect(r.answer?.permissionDecision, r.out).toBe("deny");
        expect(String(r.answer?.permissionDecisionReason)).toContain(name);
        expect(r.answer?.updatedInput).toBeUndefined();
      }
    });
  }
});
