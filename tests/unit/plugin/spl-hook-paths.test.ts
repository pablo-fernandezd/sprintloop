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

// What S-075's acceptance tests do not hold: links on the way, odd names, a missing tool and the
// wording of the fix. `ls` is the real one, except that it gives `foreign` another owner.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const SYSTEM_BINS = ["/usr/bin", "/bin", "/usr/local/bin"];
const PROJECT_FIX = "chmod -R g-w,o-w <project>";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tool = (name: string): string =>
  SYSTEM_BINS.map((d) => join(d, name)).find((p) => existsSync(p)) ?? `/bin/${name}`;

function folder(path: string): string {
  if (existsSync(path)) return path;
  folder(dirname(path));
  mkdirSync(path);
  chmodSync(path, 0o755);
  return path;
}

function script(path: string, body: string): string {
  folder(dirname(path));
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function link(target: string | Buffer, path: string): string {
  folder(dirname(path));
  symlinkSync(target, path);
  return path;
}

interface Box {
  base: string;
  root: string;
  foreign?: string;
  /** Tools left out of PATH. */
  missing?: string;
}

function box(rel = "project"): Box {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-hook-")));
  dirs.push(base);
  chmodSync(base, 0o755);
  script(join(base, "splbin/spl"), "echo path");
  const root = join(base, rel);
  folder(join(root, ".sprint"));
  return { base, root };
}

function run(b: Box): { ran: string; stderr: string } {
  const bin = join(b.base, "bin");
  rmSync(bin, { recursive: true, force: true });
  folder(bin);
  script(
    join(bin, "ls"),
    `for last in "$@"; do :; done
out=$('${tool("ls")}' "$@") || exit $?
[ "$last" = '${b.foreign ?? ""}' ] || { printf '%s\\n' "$out"; exit; }
set -f; set -- $out; echo "$1 $2 54321 $4 0 Jan 1 00:00 x"`,
  );
  for (const name of ["id", "readlink"]) {
    if (b.missing !== name) symlinkSync(tool(name), join(bin, name));
  }
  // No getent: every group counts as shared.
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: b.root,
    env: { PATH: `${join(b.base, "splbin")}:${bin}`, CLAUDE_PROJECT_DIR: b.root },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(r.status, r.stderr).toBe(0);
  return { ran: r.stdout.trimEnd(), stderr: r.stderr };
}

/** The project's spl entry leads through second/ and third/, two links, to real/spl. */
function chain(): Box {
  const b = box();
  script(join(b.base, "real/spl"), "echo own");
  link("../real", join(b.base, "third/hop"));
  link(join(b.base, "third/hop"), join(b.base, "second/hop"));
  link("../../../second/hop/spl", join(b.root, "node_modules/.bin/spl"));
  return b;
}

describe("spl-hook.sh: links on the way to the program", () => {
  it("follows each one, and checks its folder and its owner", () => {
    const b = chain();
    expect(run(b)).toEqual({ ran: "own", stderr: "" });
    for (const rel of ["second", "third", "real"]) {
      chmodSync(join(b.base, rel), 0o777);
      const r = run(b);
      expect(r.ran).toBe("path");
      expect(r.stderr).toContain(`because ${join(b.base, rel)} is writable`);
      chmodSync(join(b.base, rel), 0o755);
    }
    for (const rel of ["second/hop", "third/hop"]) {
      const r = run({ ...b, foreign: join(b.base, rel) });
      expect(r.ran).toBe("path");
      expect(r.stderr).toContain(`because ${join(b.base, rel)} is owned by another user`);
    }
  });

  it("checks the folders of a chained .sprint link too", () => {
    const b = box();
    script(join(b.root, "node_modules/.bin/spl"), "echo own");
    rmSync(join(b.root, ".sprint"), { recursive: true });
    folder(join(b.base, "real/state"));
    link("../real/state", join(b.base, "second/hop"));
    link("../second/hop", join(b.root, ".sprint"));
    expect(run(b).ran).toBe("own");
    chmodSync(join(b.base, "second"), 0o777);
    expect(run(b).ran).toBe("path");
    chmodSync(join(b.base, "second"), 0o1777);
    expect(run(b).ran).toBe("own");
    expect(run({ ...b, foreign: join(b.base, "second/hop") }).ran).toBe("path");
  });

  it("keeps odd names whole, in a target and in the project's path", () => {
    for (const name of ["a b", "li\nne", "end\n", "back\\slash", "co:lon", "*", "-n", "$HOME"]) {
      const b = box(`in ${name}/project`);
      script(join(b.base, name, "spl"), "echo own");
      link(join(b.base, name, "spl"), join(b.root, "node_modules/.bin/spl"));
      expect(run(b), name).toEqual({ ran: "own", stderr: "" });
      chmodSync(join(b.base, name), 0o777);
      expect(run(b).ran, name).toBe("path");
    }
  });

  it("follows a target that is not UTF-8", () => {
    const b = box();
    const odd = Buffer.concat([Buffer.from(join(b.base, "caf")), Buffer.from([0xe9])]);
    mkdirSync(odd);
    chmodSync(odd, 0o755);
    const target = Buffer.concat([odd, Buffer.from("/spl")]);
    writeFileSync(target, "#!/bin/sh\necho own\n");
    chmodSync(target, 0o755);
    link(target, join(b.root, "node_modules/.bin/spl"));
    expect(run(b).ran).toBe("own");
    chmodSync(odd, 0o777);
    const r = run(b);
    expect(r.ran).toBe("path");
    expect(r.stderr).toContain(
      "a folder, file or link on the way to the project's spl is writable",
    );
  });

  it("says which tool could not read a link", () => {
    const b = { ...chain(), missing: "readlink" };
    const r = run(b);
    expect(r.ran).toBe("path");
    expect(r.stderr).toMatch(/could not be checked \(readlink is missing/);
    expect(r.stderr).toContain(join(b.root, "node_modules/.bin/spl"));
  });
});

describe("spl-hook.sh: a link that cannot be followed", () => {
  it("stops when readlink prints nothing and exits 0", () => {
    const b = { ...chain(), missing: "readlink" };
    script(join(b.base, "splbin/readlink"), "exit 0");
    const r = run(b);
    expect(r.ran).toBe("path");
    expect(r.stderr).toMatch(/could not be checked \(readlink is missing from PATH or failed/);
  });

  it("stops after a few thousand names", () => {
    const b = box();
    const spl = script(join(b.base, "real/spl"), "echo own");
    const entry = join(b.root, "node_modules/.bin/spl");
    const target = (turns: number) => `${b.base}/${"real/../".repeat(turns)}real/spl`;
    link(target(50), entry);
    expect(run(b)).toEqual({ ran: "own", stderr: "" });
    rmSync(entry);
    let next = spl;
    for (let i = 0; i < 6; i++) {
      next = link(
        `${dirname(next)}/${"../real/".repeat(400)}${i ? `hop${i}` : "spl"}`,
        join(b.base, `real/hop${i + 1}`),
      );
    }
    link(next, entry);
    const r = run(b);
    expect(r.ran).toBe("path");
    expect(r.stderr).toContain("too many names or links lead to it");
  });
});

describe("spl-hook.sh: node_modules/ above a program outside the project", () => {
  it("passes only when nobody else can write it", () => {
    const b = box();
    script(join(b.base, "shelf/copy/dist/cli.js"), "echo own");
    link(join(b.base, "shelf/copy/dist/cli.js"), join(b.root, "node_modules/.bin/spl"));
    const mods = folder(join(b.base, "shelf/node_modules"));
    expect(run(b).ran).toBe("own");
    chmodSync(mods, 0o1777);
    expect(run(b).ran).toBe("path");
  });
});

describe("spl-hook.sh: node_modules/ above the project", () => {
  it("judges a link by its owner and its target, and ignores a file of that name", () => {
    const b = box("work/project");
    script(join(b.root, "node_modules/.bin/spl"), "echo own");
    const mods = join(b.base, "work/node_modules");
    writeFileSync(mods, "");
    chmodSync(mods, 0o666);
    expect(run(b).ran).toBe("own");
    rmSync(mods);
    folder(join(b.base, "store/mods"));
    link("../store/mods", mods);
    expect(run(b).ran).toBe("own");
    expect(run({ ...b, foreign: mods }).ran).toBe("path");
    chmodSync(join(b.base, "store/mods"), 0o1777);
    expect(run(b).ran).toBe("path");
    rmSync(join(b.base, "store/mods"), { recursive: true });
    expect(run(b).ran).toBe("own");
    expect(run({ ...b, foreign: mods }).ran).toBe("path");
  });
});

describe("spl-hook.sh: Sprintloop's own node_modules/", () => {
  it("passes only when nobody else can write it", () => {
    const b = box();
    script(join(b.base, "splbin/node"), "case $1 in -e) exit 0 ;; *) echo own ;; esac");
    script(join(b.root, "dist/cli.js"), "");
    script(join(b.root, "package.json"), "");
    const mods = folder(join(b.root, "node_modules"));
    expect(run(b).ran).toBe("own");
    chmodSync(mods, 0o1777);
    expect(run(b).ran).toBe("path");
  });
});

describe("spl-hook.sh: the fix in the message", () => {
  it("names the project's command only for what is in the project", () => {
    const b = box("work/project");
    const entry = script(join(b.root, "node_modules/.bin/spl"), "echo own");
    chmodSync(entry, 0o777);
    expect(run(b).stderr).toContain(PROJECT_FIX);
    chmodSync(entry, 0o755);
    chmodSync(join(b.base, "work"), 0o777);
    const { stderr } = run(b);
    expect(stderr).toContain("take that permission away, or move the project");
    expect(stderr).not.toContain("chmod");
  });

  it("does not name the project's command for a .sprint link's target outside it", () => {
    const b = box();
    rmSync(join(b.root, ".sprint"), { recursive: true });
    for (const [rel, inside] of [
      ["project/conf/state", true],
      ["far/state", false],
    ] as const) {
      chmodSync(folder(join(b.base, rel)), 0o777);
      rmSync(join(b.root, ".sprint"), { force: true });
      link(join(b.base, rel), join(b.root, ".sprint"));
      const { ran, stderr } = run(b);
      expect(ran).toBe("path");
      expect(stderr).toContain(join(b.root, ".sprint"));
      expect(stderr.includes(PROJECT_FIX)).toBe(inside);
      expect(stderr.includes("take that permission away")).toBe(!inside);
    }
  });

  it("says what an odd name leads to", () => {
    const b = box("caf\u00e9/project");
    const entry = script(join(b.root, "node_modules/.bin/spl"), "echo own");
    chmodSync(entry, 0o777);
    expect(run(b).stderr).toContain(
      "because a folder, file or link on the way to the project's spl is",
    );
    chmodSync(entry, 0o755);
    const mods = folder(join(b.base, "caf\u00e9/node_modules"));
    chmodSync(mods, 0o777);
    expect(run(b).stderr).toContain("because a node_modules/ where Node looks for modules is");
    chmodSync(mods, 0o755);
    chmodSync(join(b.base, "caf\u00e9"), 0o777);
    expect(run(b).stderr).toContain("because a folder on the way to .sprint/ is");
  });
});
