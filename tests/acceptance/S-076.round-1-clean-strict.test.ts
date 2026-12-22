// Stricter acceptance test for S-076 AC2, added in review round 1 (ADR 0008): SessionEnd judges
// the real path of the file it opened, also when the folder is back in its place right after
// the open. Runs the built CLI with a preload that this file writes to a temp folder.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PROJECT = resolve("tests/fixtures/locked/S-014/project");

// Around each open of a file below `folder`, a link to `target` takes the folder's place.
const PRELOAD = `
import { createRequire, syncBuiltinESMExports } from "node:module";
const fs = createRequire(import.meta.url)("node:fs");
const real = { ...fs };
const { folder, target, log } = JSON.parse(process.env.S076_AROUND);
for (const name of ["openSync", "readFileSync"]) {
  fs[name] = (path, ...rest) => {
    if (typeof path !== "string" || !path.startsWith(folder + "/")) return real[name](path, ...rest);
    real.renameSync(folder, folder + ".away");
    real.symlinkSync(target, folder);
    try {
      return real[name](path, ...rest);
    } finally {
      real.unlinkSync(folder);
      real.renameSync(folder + ".away", folder);
      real.appendFileSync(log, "swap\\n");
    }
  };
}
syncBuiltinESMExports();
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "s076-strict-")));
  dirs.push(dir);
  return dir;
}

const entry = (id: string, input: number, model: string) =>
  `${JSON.stringify({
    type: "assistant",
    uuid: `u-${id}`,
    message: { id, model, usage: { input_tokens: input, output_tokens: 1 } },
  })}\n`;

/** One agent at the top of `subagents/` and one of a workflow run. */
function agents(subagents: string, id: string, near: number, deep: number, model: string): void {
  const run = join(subagents, "workflows", "run-1");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(subagents, "agent-near.jsonl"), entry(`${id}-near`, near, model));
  writeFileSync(join(run, "agent-deep.jsonl"), entry(`${id}-deep`, deep, model));
}

describe("S-076 AC2: the open file's real path decides, not the path as it is afterwards", () => {
  // The folder replaced around each open, and the tokens of the files outside it.
  const cases: [string, string[], number][] = [
    ["the session's folder", [], 1],
    ["subagents/", ["subagents"], 1],
    ["subagents/workflows/", ["subagents", "workflows"], 21],
    ["subagents/workflows/run-1/", ["subagents", "workflows", "run-1"], 21],
  ];
  for (const [what, parts, left] of cases) {
    it(`${what} is a link only while a file is opened: that file is not counted`, () => {
      const home = temp();
      const transcript = join(home, "s-1.jsonl");
      writeFileSync(transcript, entry("main", 1, "model-a"));
      agents(join(home, "s-1", "subagents"), "own", 20, 300, "model-a");
      const outside = temp();
      agents(join(outside, "s-1", "subagents"), "other", 5_000_000, 5_000_000, "model-b");
      const dir = join(temp(), "proj");
      cpSync(PROJECT, dir, { recursive: true });
      const tools = temp();
      const preload = join(tools, "around.mjs");
      const log = join(tools, "log");
      writeFileSync(preload, PRELOAD);
      writeFileSync(log, "");
      const around = {
        folder: join(home, "s-1", ...parts),
        target: join(outside, "s-1", ...parts),
        log,
      };
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const name of Object.keys(env)) {
        if (/^(SPRINTLOOP_|NODE_OPTIONS$)/.test(name)) delete env[name];
      }
      const r = spawnSync(
        process.execPath,
        ["--import", pathToFileURL(preload).href, CLI, "hook", "session-end"],
        {
          cwd: dir,
          env: { ...env, CLAUDE_PROJECT_DIR: dir, S076_AROUND: JSON.stringify(around) },
          input: JSON.stringify({
            session_id: "s",
            cwd: dir,
            reason: "other",
            transcript_path: transcript,
          }),
          encoding: "utf8",
          timeout: 60_000,
        },
      );
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(log, "utf8")).toContain("swap");
      const line = readFileSync(join(dir, ".sprint", "ledger.jsonl"), "utf8");
      expect(line).not.toContain("model-b");
      expect(JSON.parse(line).tokens.input).toBe(left);
    });
  }
});
