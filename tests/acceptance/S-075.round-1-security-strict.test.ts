import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-075 AC2 and AC3: the folders and the file that the launcher judges are those that the system and
// Node reach, whatever the text of a link on the way looks like. Modes are real. In
// the AC2 cases a harmless entry stands where a wrong reading of the link would look.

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

function spl(path: string, name: string): string {
  folder(dirname(path));
  writeFileSync(
    path,
    `#!/bin/sh\ncat > /dev/null\necho "${name} \${SPRINTLOOP_PROJECT_ROOT-unset}"\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** A project whose node_modules/.bin/spl is a link with the given text, below a new folder. */
function project(text: (base: string) => string): { base: string; root: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s075-strict-")));
  dirs.push(base);
  chmodSync(base, 0o755);
  spl(join(base, "splbin/spl"), "path");
  const root = join(base, "project");
  folder(join(root, ".sprint"));
  symlinkSync(text(base), join(folder(join(root, "node_modules/.bin")), "spl"));
  return { base, root };
}

function launch(base: string, root: string): { ran: string; stderr: string } {
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: root,
    env: { PATH: [join(base, "splbin"), ...SYSTEM_BINS].join(":"), CLAUDE_PROJECT_DIR: root },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(r.status, r.stderr).toBe(0);
  return { ran: r.stdout.trimEnd(), stderr: r.stderr };
}

function expectOwn(base: string, root: string): void {
  expect(launch(base, root)).toEqual({ ran: `own ${root}`, stderr: "" });
}

function expectStopped(base: string, root: string): string {
  const { ran, stderr } = launch(base, root);
  expect(ran).toBe("path unset");
  expect(stderr).toMatch(/^[^\n]+\n$/);
  return stderr;
}

describe("S-075 AC2: the program that the system starts is the one judged", () => {
  it("takes `..` after a link from the link's target", () => {
    const { base, root } = project(() => "../../../near/hop/../spl");
    symlinkSync("../deep/inner", join(folder(join(base, "near")), "hop"));
    folder(join(base, "deep/inner"));
    const target = spl(join(base, "deep/spl"), "own");
    spl(join(base, "near/spl"), "other");
    expectOwn(base, root);
    for (const [path, open] of [
      [join(base, "deep"), 0o777],
      [target, 0o757],
    ] as const) {
      chmodSync(path, open);
      expect(expectStopped(base, root)).toContain(`${path} `);
      chmodSync(path, 0o755);
    }
    expectOwn(base, root);
  });

  it("keeps line breaks at the end of a link's text", () => {
    for (const end of ["\n", "\n\n"]) {
      const { base, root } = project((b) => join(b, `shelf/spl${end}`));
      const target = spl(join(base, `shelf/spl${end}`), "own");
      spl(join(base, "shelf/spl"), "other");
      expectOwn(base, root);
      chmodSync(target, 0o777);
      expectStopped(base, root);
    }
  });
});

describe("S-075 AC3: a node_modules above the project root that is a link to a folder", () => {
  it("is judged by the folder that Node would read", () => {
    const { base, root } = project(() => "../../bin/spl");
    spl(join(root, "bin/spl"), "own");
    const mods = folder(join(base, "store/mods"));
    symlinkSync("store/mods", join(base, "node_modules"));
    expectOwn(base, root);
    for (const open of [0o757, 0o777, 0o1777]) {
      chmodSync(mods, open);
      expectStopped(base, root);
    }
    chmodSync(mods, 0o755);
    expectOwn(base, root);
  });
});
