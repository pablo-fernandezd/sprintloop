import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-075, round 1 (ADR 0008): AC2's folders above a program outside the project whose name starts
// like the project's, and AC3 for more than one node_modules/ above the project and for a link.
// Modes are real, and no group is private: there is no getent on PATH.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const SYSTEM_BINS = ["/usr/bin", "/bin", "/usr/local/bin"];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(path: string): string {
  if (existsSync(path)) return path;
  folder(dirname(path));
  mkdirSync(path);
  chmodSync(path, 0o755);
  return path;
}

function script(path: string, body: string): void {
  folder(dirname(path));
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** An empty base folder with a project in it, tools on PATH and an `spl` there. */
function box(rel: string): { base: string; root: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s075r1-")));
  dirs.push(base);
  chmodSync(base, 0o755);
  for (const name of ["id", "ls", "readlink", "cat"]) {
    const tool = SYSTEM_BINS.map((d) => join(d, name)).find((p) => existsSync(p));
    symlinkSync(tool ?? `/bin/${name}`, join(folder(join(base, "bin")), name));
  }
  const root = join(base, rel);
  folder(join(root, ".sprint"));
  return { base, root };
}

/** What an `spl` of this name does: logs its name and the root it got. */
const logs = (base: string, name: string): string =>
  `cat > /dev/null\necho "${name} \${SPRINTLOOP_PROJECT_ROOT-unset}" >> '${join(base, "log")}'`;

function run(base: string, root: string): { ran: string; stderr: string } {
  rmSync(join(base, "log"), { force: true });
  script(join(base, "splbin/spl"), logs(base, "path"));
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: root,
    env: { PATH: `${join(base, "splbin")}:${join(base, "bin")}`, CLAUDE_PROJECT_DIR: root },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(r.status, r.stderr).toBe(0);
  return { ran: readFileSync(join(base, "log"), "utf8").trimEnd(), stderr: r.stderr };
}

function expectOwn(base: string, root: string): void {
  expect(run(base, root)).toEqual({ ran: `own ${root}`, stderr: "" });
}

function expectStopped(base: string, root: string, at: string): void {
  const r = run(base, root);
  expect(r.ran, at).toBe("path unset");
  expect(r.stderr).toMatch(/^[^\n]+\n$/);
  expect(r.stderr.trimEnd().split(/[\s,;:()]+/)).toContain(at);
}

describe("S-075 AC2: a program outside the project, in a folder whose name starts like the project's", () => {
  it("passes a sticky folder above the target's own folder, and not that folder", () => {
    const { base, root } = box("work/ash");
    const file = join(base, "work/ash-shelf/copy/spl");
    script(file, logs(base, "own"));
    folder(join(root, "node_modules/.bin"));
    symlinkSync(file, join(root, "node_modules/.bin/spl"));
    expectOwn(base, root);
    chmodSync(join(base, "work/ash-shelf"), 0o1777);
    expectOwn(base, root);
    chmodSync(join(base, "work/ash-shelf"), 0o777);
    expectStopped(base, root, join(base, "work/ash-shelf"));
    chmodSync(join(base, "work/ash-shelf"), 0o755);
    chmodSync(dirname(file), 0o1777);
    expectStopped(base, root, dirname(file));
  });
});

describe("S-075 AC3: node_modules/ in the folders above the project", () => {
  it("is checked in each of them, not only in the nearest that has one", () => {
    const { base, root } = box("one/two/elm");
    script(join(root, "node_modules/.bin/spl"), logs(base, "own"));
    const all = ["node_modules", "one/node_modules", "one/two/node_modules"].map((rel) =>
      folder(join(base, rel)),
    );
    expectOwn(base, root);
    for (const mods of all) {
      chmodSync(mods, 0o777);
      expectStopped(base, root, mods);
      chmodSync(mods, 0o755);
    }
  });

  it("is checked where it is a link to a folder, too", () => {
    const { base, root } = box("one/fir");
    script(join(root, "node_modules/.bin/spl"), logs(base, "own"));
    const store = folder(join(base, "store/mods"));
    symlinkSync(store, join(base, "one/node_modules"));
    expectOwn(base, root);
    for (const mode of [0o775, 0o777, 0o1777]) {
      chmodSync(store, mode);
      expect(run(base, root).ran).toBe("path unset");
    }
  });
});
