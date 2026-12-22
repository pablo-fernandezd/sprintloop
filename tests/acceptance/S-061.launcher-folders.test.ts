import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-061: the hook launcher runs Sprintloop only from folders that the current user or root
// own and that neither their group nor others can write, and starts programs from absolute
// PATH entries only.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const EVENTS = ["pre-tool-use", "post-tool-use", "stop", "session-end"] as const;
const NODE_DIR = dirname(process.execPath);
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";
const REAL_LS = ["/bin/ls", "/usr/bin/ls"].find((p) => existsSync(p)) ?? "/bin/ls";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodTree(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

function chmodTree(dir: string): void {
  try {
    chmodSync(dir, 0o755);
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      if (name.isDirectory()) chmodTree(join(dir, name.name));
    }
  } catch {
    // best effort before removal
  }
}

interface Sandbox {
  base: string;
  marks: string;
  pathBin: string;
  groupBin: string;
}

function sandbox(): Sandbox {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s061-")));
  dirs.push(base);
  chmodSync(base, 0o700);
  const marks = join(base, "marks");
  mkdirSync(marks, { mode: 0o755 });
  chmodSync(marks, 0o777);
  const pathBin = join(base, "pathbin");
  mkdirSync(pathBin, { mode: 0o755 });
  writeMarker(join(pathBin, "spl"), marks, "from-path", 0, '{"answer":"path"}');
  // A getent that lists a second member, so a folder its group can write is always shared.
  const groupBin = join(base, "groupbin");
  mkdirSync(groupBin, { mode: 0o755 });
  writeFileSync(
    join(groupBin, "getent"),
    '#!/bin/sh\nu=$(id -un); g=$(id -g)\n[ "$1" = group ] && echo "$u:x:$g:$u,other" || echo "$u:x:$(id -u):$g::/:/bin/sh"\n',
    { mode: 0o755 },
  );
  return { base, marks, pathBin, groupBin };
}

function writeMarker(file: string, marks: string, name: string, code: number, out = ""): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${marks}/${name}'\ncat > /dev/null\n${
      out ? `printf '%s\\n' '${out}'\n` : ""
    }exit ${code}\n`,
    { mode: 0o755 },
  );
  chmodSync(file, 0o755);
}

/** A project with .sprint/ and a local spl at node_modules/.bin/spl. */
function project(sb: Sandbox, rel: string, code = 0): string {
  const root = join(sb.base, rel);
  mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
  writeMarker(
    join(root, "node_modules/.bin/spl"),
    sb.marks,
    "from-project",
    code,
    '{"answer":"project"}',
  );
  return root;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function launch(
  event: string,
  opts: { cwd: string; projectDir?: string; path: string; input?: string },
): Run {
  const env: NodeJS.ProcessEnv = { PATH: opts.path, HOME: opts.cwd, LC_ALL: "C" };
  if (opts.projectDir !== undefined) env.CLAUDE_PROJECT_DIR = opts.projectDir;
  const r = spawnSync("/bin/sh", [LAUNCHER, event], {
    cwd: opts.cwd,
    env,
    input: opts.input ?? '{"session_id":"s","hook_event_name":"Stop"}',
    encoding: "utf8",
    timeout: 10_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function marks(sb: Sandbox): string[] {
  return readdirSync(sb.marks).sort();
}

function markText(sb: Sandbox, name: string): string {
  return readFileSync(join(sb.marks, name), "utf8");
}

function stdPath(sb: Sandbox, ...extra: string[]): string {
  return [...extra, sb.groupBin, sb.pathBin, NODE_DIR, SYSTEM_PATH].join(":");
}

/**
 * A `ls` on an absolute PATH entry that reports what the real one does, except for the
 * folders listed in its rules: their owner becomes the given uid, or their mode gets a mark.
 */
function reportingLs(
  sb: Sandbox,
  rules: { path: string; owner?: string; mark?: string }[],
): string {
  const bin = join(sb.base, "lsbin");
  mkdirSync(bin, { mode: 0o755 });
  const cases = rules
    .map((r) => {
      const awk = r.owner
        ? `awk '{ $3 = "${r.owner}"; print }'`
        : `awk '{ $1 = $1 "${r.mark ?? ""}"; print }'`;
      return `  '${r.path}') printf '%s\\n' "$out" | ${awk} ;;`;
    })
    .join("\n");
  writeFileSync(
    join(bin, "ls"),
    `#!/bin/sh\nfor last in "$@"; do :; done\nout=$('${REAL_LS}' "$@") || exit $?\ncase $last in\n${cases}\n  *) printf '%s\\n' "$out" ;;\nesac\n`,
    { mode: 0o755 },
  );
  chmodSync(bin, 0o755);
  return bin;
}

describe("S-061 AC2: a project the user owns, with folders only the user can write", () => {
  for (const event of EVENTS) {
    it(`runs the project's own spl for ${event}, from the session folder and from below it`, () => {
      const sb = sandbox();
      const root = project(sb, "work/alpha");
      const deep = join(root, "src/inner");
      mkdirSync(deep, { recursive: true, mode: 0o755 });

      const a = launch(event, { cwd: root, projectDir: root, path: stdPath(sb) });
      expect(a.status).toBe(0);
      expect(a.stdout).toBe('{"answer":"project"}\n');
      const b = launch(event, { cwd: deep, path: stdPath(sb) });
      expect(b.status).toBe(0);
      expect(marks(sb)).toEqual(["from-project"]);
      expect(markText(sb, "from-project")).toBe(`hook ${event}\nhook ${event}\n`);
    });
  }

  it("passes on the project spl's exit code 2 and its answer", () => {
    const sb = sandbox();
    const root = project(sb, "beta", 2);
    const r = launch("pre-tool-use", { cwd: root, projectDir: root, path: stdPath(sb) });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('{"answer":"project"}\n');
    expect(marks(sb)).toEqual(["from-project"]);
  });

  it("runs node dist/cli.js in Sprintloop itself, for each event", () => {
    const sb = sandbox();
    const root = join(sb.base, "self/gamma");
    mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
    mkdirSync(join(root, "dist"), { mode: 0o755 });
    writeFileSync(join(root, "package.json"), '{"name":"sprintloop"}\n', { mode: 0o644 });
    writeFileSync(
      join(root, "dist/cli.js"),
      `require("fs").appendFileSync(${JSON.stringify(join(sb.marks, "from-cli"))}, process.argv.slice(2).join(" ") + "\\n");\n`,
      { mode: 0o644 },
    );
    for (const event of EVENTS) {
      const r = launch(event, {
        cwd: join(root, "dist"),
        projectDir: join(root, "dist"),
        path: stdPath(sb),
      });
      expect(r.status).toBe(0);
    }
    expect(marks(sb)).toEqual(["from-cli"]);
    expect(markText(sb, "from-cli")).toBe(EVENTS.map((e) => `hook ${e}\n`).join(""));
  });

  it("follows a link to the project's folder and runs its spl", () => {
    const sb = sandbox();
    const root = project(sb, "real/delta");
    mkdirSync(join(root, "lib"), { mode: 0o755 });
    symlinkSync(root, join(sb.base, "shortcut"));
    const r = launch("stop", {
      cwd: sb.base,
      projectDir: join(sb.base, "shortcut/lib"),
      path: stdPath(sb),
    });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-project"]);
  });

  it("accepts a .sprint link to a folder the user owns that only the user can write", () => {
    const sb = sandbox();
    const root = project(sb, "epsilon");
    rmSync(join(root, ".sprint"), { recursive: true });
    mkdirSync(join(sb.base, "kept/.sprint-real"), { recursive: true, mode: 0o755 });
    symlinkSync(join(sb.base, "kept/.sprint-real"), join(root, ".sprint"));
    const r = launch("post-tool-use", { cwd: root, projectDir: root, path: stdPath(sb) });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-project"]);
  });

  it("accepts a folder that root owns on the way", () => {
    const sb = sandbox();
    const root = project(sb, "zeta");
    const sub = join(root, "pkg");
    mkdirSync(sub, { mode: 0o755 });
    const ls = reportingLs(sb, [{ path: sub, owner: "0" }]);
    const r = launch("stop", { cwd: sub, projectDir: sub, path: stdPath(sb, ls) });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-project"]);
  });
});

describe("S-061 AC1: the walk stops at a folder another user owns or others can write", () => {
  // Each case: the project's own spl must not run; spl comes from PATH instead.
  const modeCases: { name: string; target: (root: string) => string; mode: number }[] = [
    { name: "the session folder its group can write", target: (r) => join(r, "a/b"), mode: 0o775 },
    { name: "a folder on the way others can write", target: (r) => join(r, "a"), mode: 0o757 },
    {
      name: "a sticky folder on the way everyone can write",
      target: (r) => join(r, "a"),
      mode: 0o1777,
    },
    { name: "the found folder its group can write", target: (r) => r, mode: 0o770 },
    { name: "the found folder others can write", target: (r) => r, mode: 0o717 },
    {
      name: "the .sprint folder its group can write",
      target: (r) => join(r, ".sprint"),
      mode: 0o775,
    },
    { name: "the .sprint folder others can write", target: (r) => join(r, ".sprint"), mode: 0o703 },
  ];
  for (const c of modeCases) {
    it(`uses spl from PATH, not the project's, with ${c.name}`, () => {
      const sb = sandbox();
      const root = project(sb, "home/eta");
      const start = join(root, "a/b");
      mkdirSync(start, { recursive: true, mode: 0o755 });
      chmodSync(c.target(root), c.mode);
      const r = launch("pre-tool-use", { cwd: start, projectDir: start, path: stdPath(sb) });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('{"answer":"path"}\n');
      expect(marks(sb)).toEqual(["from-path"]);
      expect(markText(sb, "from-path")).toBe("hook pre-tool-use\n");
    });
  }

  const ownerCases: { name: string; target: (root: string) => string }[] = [
    { name: "a folder on the way", target: (r) => join(r, "a") },
    { name: "the found folder", target: (r) => r },
    { name: "the .sprint folder", target: (r) => join(r, ".sprint") },
  ];
  for (const c of ownerCases) {
    it(`uses spl from PATH when another user owns ${c.name}`, () => {
      const sb = sandbox();
      const root = project(sb, "theta");
      const start = join(root, "a/b");
      mkdirSync(start, { recursive: true, mode: 0o755 });
      const ls = reportingLs(sb, [{ path: c.target(root), owner: "4242" }]);
      const r = launch("stop", { cwd: start, projectDir: start, path: stdPath(sb, ls) });
      expect(r.status).toBe(0);
      expect(marks(sb)).toEqual(["from-path"]);
    });
  }

  it("uses spl from PATH when the found folder's mode carries an access control list mark", () => {
    const sb = sandbox();
    const root = project(sb, "iota");
    const ls = reportingLs(sb, [{ path: root, mark: "+" }]);
    const r = launch("session-end", { cwd: root, projectDir: root, path: stdPath(sb, ls) });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-path"]);
  });

  it("runs nothing from a project above the stopping folder, even one the user owns", () => {
    const sb = sandbox();
    const outer = project(sb, "kappa");
    const inner = project(sb, "kappa/shared/lambda");
    chmodSync(join(outer, "shared"), 0o777);
    chmodSync(join(inner), 0o775);
    const r = launch("stop", { cwd: inner, projectDir: inner, path: stdPath(sb) });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-path"]);
  });

  it("checks the folders on a link's target, not the link's own folders", () => {
    const sb = sandbox();
    const root = project(sb, "open/mu");
    chmodSync(join(sb.base, "open"), 0o755);
    chmodSync(root, 0o775);
    mkdirSync(join(sb.base, "mine"), { mode: 0o700 });
    symlinkSync(root, join(sb.base, "mine/link"));
    const r = launch("pre-tool-use", {
      cwd: sb.base,
      projectDir: join(sb.base, "mine/link"),
      path: stdPath(sb),
    });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-path"]);
  });

  it("checks a .sprint link's target folder", () => {
    const sb = sandbox();
    const root = project(sb, "nu");
    rmSync(join(root, ".sprint"), { recursive: true });
    mkdirSync(join(sb.base, "spare/.sprint-real"), { recursive: true, mode: 0o755 });
    chmodSync(join(sb.base, "spare/.sprint-real"), 0o777);
    symlinkSync(join(sb.base, "spare/.sprint-real"), join(root, ".sprint"));
    const r = launch("stop", { cwd: root, projectDir: root, path: stdPath(sb) });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-path"]);
  });

  it("fails closed with exit 2 when the walk stops and no spl is on PATH", () => {
    const sb = sandbox();
    const root = project(sb, "xi");
    chmodSync(root, 0o775);
    const r = launch("pre-tool-use", {
      cwd: root,
      projectDir: root,
      path: [sb.groupBin, NODE_DIR, SYSTEM_PATH].join(":"),
    });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/failed closed/);
    expect(marks(sb)).toEqual([]);
  });
});

describe("S-061 AC3: programs start from absolute PATH entries only", () => {
  const NAMES = ["dirname", "node", "ls", "id", "spl", "sh", "cat", "printf"];

  function plant(sb: Sandbox, folder: string, tag: string): void {
    for (const name of NAMES)
      writeMarker(join(folder, name), sb.marks, `${tag}-${name}`, 0, '{"answer":"cwd"}');
  }

  it("never starts a program from the working directory or a relative entry, in a project", () => {
    const sb = sandbox();
    const root = project(sb, "omicron");
    const work = join(root, "tools");
    mkdirSync(work, { mode: 0o755 });
    plant(sb, work, "dot");
    plant(sb, join(work, "bin"), "rel");
    const path = ["", ".", "bin", sb.pathBin, NODE_DIR, SYSTEM_PATH, ""].join(":");
    for (const event of EVENTS) {
      const r = launch(event, { cwd: work, path });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('{"answer":"project"}\n');
    }
    expect(marks(sb)).toEqual(["from-project"]);
  });

  it("starts node from an absolute entry for Sprintloop itself", () => {
    const sb = sandbox();
    const root = join(sb.base, "pi");
    mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
    mkdirSync(join(root, "dist"), { mode: 0o755 });
    writeFileSync(join(root, "package.json"), '{"name":"sprintloop"}\n');
    writeFileSync(
      join(root, "dist/cli.js"),
      `require("fs").appendFileSync(${JSON.stringify(join(sb.marks, "from-cli"))}, "ran\\n");\n`,
    );
    plant(sb, root, "dot");
    plant(sb, join(root, "bin"), "rel");
    const r = launch("stop", {
      cwd: root,
      path: ["bin", ".", "", NODE_DIR, SYSTEM_PATH].join(":"),
    });
    expect(r.status).toBe(0);
    expect(marks(sb)).toEqual(["from-cli"]);
  });

  it("takes spl from an absolute entry when no project is found", () => {
    const sb = sandbox();
    const work = join(sb.base, "rho");
    mkdirSync(work, { mode: 0o755 });
    plant(sb, work, "dot");
    plant(sb, join(work, "bin"), "rel");
    const r = launch("post-tool-use", {
      cwd: work,
      path: [".", "bin", "", sb.pathBin, NODE_DIR, SYSTEM_PATH].join(":"),
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('{"answer":"path"}\n');
    expect(marks(sb)).toEqual(["from-path"]);
  });

  it("fails closed, starting nothing, when PATH has only relative and empty entries", () => {
    const sb = sandbox();
    const work = join(sb.base, "sigma");
    mkdirSync(work, { mode: 0o755 });
    plant(sb, work, "dot");
    plant(sb, join(work, "bin"), "rel");
    for (const path of [":.:bin:", "", "bin"]) {
      const r = launch("pre-tool-use", { cwd: work, path });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
    }
    expect(marks(sb)).toEqual([]);
  });
});

describe("S-061 AC4: the plugin README", () => {
  const readme = readFileSync("plugin/README.md", "utf8");

  it("installs with --scope project on every install line", () => {
    const lines = readme.split("\n").filter((l) => /\bplugin install\b/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.some((l) => l.trimStart().startsWith("/plugin install"))).toBe(true);
    for (const line of lines) expect(line).toMatch(/--scope project\b/);
  });

  it("states the launcher's folder rule next to where it looks for spl", () => {
    const start = readme.indexOf("The launcher looks for `spl`");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = readme.indexOf("\n\n", start);
    const paragraph = readme.slice(start, end === -1 ? undefined : end);
    expect(paragraph).toMatch(/\broot\b/);
    expect(paragraph).toMatch(/\bown/);
    expect(paragraph).toMatch(/\bgroup\b/);
    expect(paragraph).toMatch(/\bothers\b/);
    expect(paragraph).toMatch(/absolute/);
  });
});
