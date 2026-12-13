import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-061 AC1, stricter (ADR 0008): a folder that others can write stops the walk even when it
// is sticky and its group cannot write it.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const PATH_TAIL = [dirname(process.execPath), "/usr/local/bin:/usr/bin:/bin"].join(":");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function marker(file: string, marks: string, name: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(file, `#!/bin/sh\necho "$*" >> '${marks}/${name}'\ncat > /dev/null\nexit 0\n`);
  chmodSync(file, 0o755);
}

function setup(): { root: string; start: string; marks: string; pathBin: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s061s-")));
  dirs.push(base);
  chmodSync(base, 0o700);
  const marks = join(base, "marks");
  mkdirSync(marks, { mode: 0o755 });
  chmodSync(marks, 0o777);
  const pathBin = join(base, "pathbin");
  marker(join(pathBin, "spl"), marks, "from-path");
  const root = join(base, "proj");
  mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
  marker(join(root, "node_modules/.bin/spl"), marks, "from-project");
  const start = join(root, "a/b");
  mkdirSync(start, { recursive: true, mode: 0o755 });
  return { root, start, marks, pathBin };
}

describe("S-061 AC1: a sticky folder that others can write stops the walk", () => {
  const cases: { name: string; target: (root: string) => string; mode: number }[] = [
    { name: "a folder on the way", target: (r) => join(r, "a"), mode: 0o1757 },
    { name: "the found folder", target: (r) => r, mode: 0o1703 },
    { name: "the .sprint folder", target: (r) => join(r, ".sprint"), mode: 0o1757 },
  ];
  for (const c of cases) {
    it(`uses spl from PATH when ${c.name} is sticky and others can write it`, () => {
      const sb = setup();
      chmodSync(c.target(sb.root), c.mode);
      const r = spawnSync("/bin/sh", [LAUNCHER, "pre-tool-use"], {
        cwd: sb.start,
        env: {
          PATH: `${sb.pathBin}:${PATH_TAIL}`,
          HOME: sb.start,
          LC_ALL: "C",
          CLAUDE_PROJECT_DIR: sb.start,
        },
        input: '{"session_id":"s","hook_event_name":"PreToolUse"}',
        encoding: "utf8",
        timeout: 10_000,
      });
      chmodSync(c.target(sb.root), 0o755);
      expect(r.status).toBe(0);
      expect(readdirSync(sb.marks)).toEqual(["from-path"]);
    });
  }
});
