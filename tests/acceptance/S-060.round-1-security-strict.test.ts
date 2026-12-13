// Strict tests for S-060 (ADR 0008), written by the security reviewer of PR #241, round 1.
// Locked oracle: do not edit while S-060 is in progress.
//
// AC4: a successful move keeps the story file's mode whatever the file mode creation mask of the
// shell that runs `spl move`. The locked tests use modes without group or other write bits and
// the caller's mask, so a new file that takes its mode from the create call alone (and so loses
// the bits the mask removes) passes them under the usual mask 022.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const FIXTURE = "tests/fixtures/locked/S-060/basic";
const CLI = resolve("dist/cli.js");

// S-001 moves refined -> specified through a gate; S-002 moves backlog -> refined with none.
const MOVES = [
  { id: "S-001", from: "status: refined", to: "specified" },
  { id: "S-002", from: "status: backlog", to: "refined" },
] as const;

let base = "";
let dir = "";

const storyPath = (id: string, root = dir) => join(root, ".sprint/stories", `${id}.md`);

/** Runs `spl move` from a shell that sets the mask first. */
function moveWithMask(mask: string, id: string, target: string) {
  const argv = [process.execPath, CLI, "move", id, target, "--dir", dir];
  return spawnSync("/bin/sh", ["-c", `umask ${mask} && exec "$0" "$@"`, ...argv], {
    encoding: "utf8",
  });
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "spl-s060-strict-"));
  dir = join(base, "project");
  cpSync(FIXTURE, dir, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("S-060 AC4: the mode is kept whatever the file mode creation mask", () => {
  for (const mask of ["022", "077"]) {
    for (const mode of [0o644, 0o664, 0o666]) {
      it.each(MOVES)(
        `$id: a story file with mode ${mode.toString(8)} keeps it under mask ${mask}`,
        (m) => {
          const file = storyPath(m.id);
          const expected = readFileSync(storyPath(m.id, FIXTURE), "utf8").replace(
            m.from,
            `status: ${m.to}`,
          );
          chmodSync(file, mode);
          const r = moveWithMask(mask, m.id, m.to);
          expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
          expect(statSync(file).mode & 0o7777).toBe(mode);
          expect(readFileSync(file, "utf8")).toBe(expected);
        },
      );
    }
  }
});
