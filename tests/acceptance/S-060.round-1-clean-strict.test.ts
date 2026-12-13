// Strict acceptance tests for S-060, written by the clean-context reviewer of PR #241 (round 1)
// under ADR 0008. They assert only what AC4 already requires (a successful move keeps the story
// file's mode, and its bytes are the old bytes with only the status changed), and kill a mutant
// that the locked file lets through: the new file is created with the story's mode as the create
// mode, so the process umask clears bits of it (0664 becomes 0644 under umask 022, and every
// group or other bit is lost under umask 077).
//
// Each test copies the locked S-060 fixture and runs this repository's built CLI under a given
// umask. No network and no model.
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

const CASES = [
  { umask: "022", mode: 0o664 },
  { umask: "022", mode: 0o666 },
  { umask: "077", mode: 0o644 },
  { umask: "077", mode: 0o660 },
] as const;

let base = "";
let dir = "";

const storyPath = (id: string, root = dir) => join(root, ".sprint/stories", `${id}.md`);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "spl-s060-strict-"));
  dir = join(base, "project");
  cpSync(FIXTURE, dir, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("S-060 AC4 (strict): the mode is kept whatever the umask of the process", () => {
  for (const c of CASES) {
    it.each(MOVES)(
      `$id: a story file with mode ${c.mode.toString(8)} keeps it under umask ${c.umask}`,
      (m) => {
        const file = storyPath(m.id);
        chmodSync(file, c.mode);
        const r = spawnSync(
          "/bin/sh",
          [
            "-c",
            'umask "$1"; shift; exec "$0" "$@"',
            process.execPath,
            c.umask,
            CLI,
            "move",
            m.id,
            m.to,
            "--dir",
            dir,
          ],
          { encoding: "utf8" },
        );
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        expect(statSync(file).mode & 0o7777).toBe(c.mode);
        expect(readFileSync(file, "utf8")).toBe(
          readFileSync(storyPath(m.id, FIXTURE), "utf8").replace(m.from, `status: ${m.to}`),
        );
      },
    );
  }
});
