import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-061 AC1, strengthened in round 1 of the clean-context review (ADR 0008): a .sprint/ that
// fails the folder rule stops the walk (a project above it does not run), and a folder that
// others can write stops it even when it is sticky and its group cannot write it.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const NODE_DIR = dirname(process.execPath);
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";
const REAL_LS = ["/bin/ls", "/usr/bin/ls"].find((p) => existsSync(p)) ?? "/bin/ls";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    openTree(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

function openTree(dir: string): void {
  try {
    chmodSync(dir, 0o755);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) openTree(join(dir, entry.name));
    }
  } catch {
    // best effort before removal
  }
}

interface Box {
  base: string;
  marks: string;
  pathBin: string;
}

function box(): Box {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s061s-")));
  dirs.push(base);
  chmodSync(base, 0o700);
  const marks = join(base, "marks");
  mkdirSync(marks, { mode: 0o755 });
  chmodSync(marks, 0o777);
  const pathBin = join(base, "pathbin");
  marker(join(pathBin, "spl"), marks, "from-path");
  // A getent that lists a second member, so a folder its group can write is always shared.
  writeFileSync(
    join(pathBin, "getent"),
    '#!/bin/sh\nu=$(id -un); g=$(id -g)\n[ "$1" = group ] && echo "$u:x:$g:$u,other" || echo "$u:x:$(id -u):$g::/:/bin/sh"\n',
    { mode: 0o755 },
  );
  return { base, marks, pathBin };
}

function marker(file: string, marks: string, name: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${marks}/${name}'\ncat > /dev/null\nexit 0\n`,
    { mode: 0o755 },
  );
  chmodSync(file, 0o755);
}

/** A project the user owns at `rel`, with .sprint/ and its own spl that leaves `name`. */
function project(b: Box, rel: string, name: string): string {
  const root = join(b.base, rel);
  mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
  marker(join(root, "node_modules/.bin/spl"), b.marks, name);
  return root;
}

/** A `ls` on an absolute PATH entry that reports another owner for one folder. */
function otherOwnerLs(b: Box, folder: string): string {
  const bin = join(b.base, "lsbin");
  mkdirSync(bin, { mode: 0o755 });
  writeFileSync(
    join(bin, "ls"),
    `#!/bin/sh\nfor last in "$@"; do :; done\nout=$('${REAL_LS}' "$@") || exit $?\nif [ "$last" = '${folder}' ]; then printf '%s\\n' "$out" | awk '{ $3 = "4242"; print }'; else printf '%s\\n' "$out"; fi\n`,
    { mode: 0o755 },
  );
  chmodSync(bin, 0o755);
  return bin;
}

function launch(b: Box, start: string, extra: string[] = []): number | null {
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: start,
    env: {
      PATH: [...extra, b.pathBin, NODE_DIR, SYSTEM_PATH].join(":"),
      HOME: start,
      LC_ALL: "C",
      CLAUDE_PROJECT_DIR: start,
    },
    input: '{"session_id":"s","hook_event_name":"Stop"}',
    encoding: "utf8",
    timeout: 10_000,
  });
  return r.status;
}

function marks(b: Box): string[] {
  return readdirSync(b.marks).sort();
}

describe("S-061 AC1 (strict): a .sprint folder that fails the rule stops the walk", () => {
  const modes: [string, number][] = [
    ["its group can write", 0o775],
    ["others can write", 0o757],
  ];
  for (const [name, mode] of modes) {
    it(`runs nothing from a project above a .sprint folder ${name}`, () => {
      const b = box();
      project(b, "outer", "from-outer");
      const inner = project(b, "outer/inner", "from-inner");
      chmodSync(join(inner, ".sprint"), mode);
      expect(launch(b, inner)).toBe(0);
      expect(marks(b)).toEqual(["from-path"]);
    });
  }

  it("runs nothing from a project above a .sprint folder another user owns", () => {
    const b = box();
    project(b, "outer", "from-outer");
    const inner = project(b, "outer/inner", "from-inner");
    const ls = otherOwnerLs(b, join(inner, ".sprint"));
    expect(launch(b, inner, [ls])).toBe(0);
    expect(marks(b)).toEqual(["from-path"]);
  });

  it("runs nothing from a project above a .sprint link to a folder others can write", () => {
    const b = box();
    project(b, "outer", "from-outer");
    const inner = project(b, "outer/inner", "from-inner");
    rmSync(join(inner, ".sprint"), { recursive: true });
    const target = join(b.base, "spare/.sprint-real");
    mkdirSync(target, { recursive: true, mode: 0o755 });
    chmodSync(target, 0o777);
    symlinkSync(target, join(inner, ".sprint"));
    expect(launch(b, inner)).toBe(0);
    expect(marks(b)).toEqual(["from-path"]);
  });
});

describe("S-061 AC1 (strict): a sticky folder that others can write stops the walk", () => {
  const cases: [string, (root: string) => string, number][] = [
    ["a folder on the way", (r) => join(r, "a"), 0o1757],
    ["the found folder", (r) => r, 0o1757],
    ["the .sprint folder", (r) => join(r, ".sprint"), 0o1703],
  ];
  for (const [name, target, mode] of cases) {
    it(`uses spl from PATH when others but not the group can write ${name}`, () => {
      const b = box();
      const root = project(b, "home/tau", "from-project");
      const start = join(root, "a/b");
      mkdirSync(start, { recursive: true, mode: 0o755 });
      chmodSync(target(root), mode);
      expect(launch(b, start)).toBe(0);
      expect(marks(b)).toEqual(["from-path"]);
    });
  }
});
