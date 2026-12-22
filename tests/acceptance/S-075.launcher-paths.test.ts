import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lchownSync,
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

// S-075: the hook launcher runs the project's own `spl` only when nobody but the user and root can
// change a folder on the way from / to it, or the file it starts.
//
// Modes are real. Where a test needs another owner, or a mode on a folder that is not its own (/),
// an `ls` ahead of the system's on PATH reports it for that path. A stub `getent` says whether the
// user's group is private or has a second member, and a stub `id` names the user.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const HOOKS = resolve("plugin/hooks/hooks.json");
const README = resolve("plugin/README.md");
const CLAUDE = resolve("node_modules/.bin/claude");
const EVENTS = ["pre-tool-use", "post-tool-use", "stop", "session-end"] as const;
const SYSTEM_BINS = ["/usr/bin", "/bin", "/usr/local/bin"];
const UID = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
const USER = "maple";
const OTHER = UID + 9;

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
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) openTree(join(dir, e.name));
    }
  } catch {
    // best effort before removal
  }
}

/** Creates each missing folder of the path with mode 0755, whatever the umask. */
function folder(path: string): string {
  if (existsSync(path)) return path;
  folder(dirname(path));
  mkdirSync(path);
  own(path);
  chmodSync(path, 0o755);
  return path;
}

/** Gives a new entry the test's group: a setgid parent or BSD would give it another. */
function own(path: string): void {
  lchownSync(path, UID, GID);
}

function file(path: string, text: string, mode = 0o644): string {
  folder(dirname(path));
  writeFileSync(path, text);
  own(path);
  chmodSync(path, mode);
  return path;
}

function link(target: string, path: string): string {
  folder(dirname(path));
  symlinkSync(target, path);
  own(path);
  return path;
}

interface Report {
  owner?: number;
  mode?: string;
}

interface Box {
  base: string;
  bin: string;
  splBin: string;
  log: string;
  /** What the stub `ls` reports in place of the real owner or mode, by path. */
  report: Record<string, Report>;
  /** Whether the user's group holds nobody else. */
  private: boolean;
}

function box(): Box {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s075-")));
  dirs.push(base);
  own(base);
  chmodSync(base, 0o755);
  const b = {
    base,
    bin: folder(join(base, "tools")),
    splBin: folder(join(base, "splbin")),
    log: join(base, "log"),
    report: {},
    private: false,
  };
  spl(join(b.splBin, "spl"), b, "path");
  return b;
}

const body = (b: Box, name: string): string => `#!/bin/sh
printf '%s|%s|%s\\n' '${name}' "$*" "\${SPRINTLOOP_PROJECT_ROOT-unset}" >> '${b.log}'
cat > /dev/null
echo 'answer-${name}'
`;

/** An `spl` that logs who it is, its arguments and the root it got. */
function spl(path: string, b: Box, name: string): string {
  return file(path, body(b, name), 0o755);
}

function launch(b: Box, start: string, event: string) {
  const ls = SYSTEM_BINS.map((d) => join(d, "ls")).find((p) => existsSync(p));
  const cases = Object.entries(b.report).map(
    ([path, r]) => `  '${path}') owner='${r.owner ?? ""}' mode='${r.mode ?? ""}' ;;`,
  );
  file(
    join(b.bin, "ls"),
    `#!/bin/sh
for last in "$@"; do :; done
out=$('${ls}' "$@") || exit $?
owner= mode=
case $last in
${cases.join("\n")}
  *) ;;
esac
printf '%s\\n' "$out" | OWNER=$owner MODE=$mode awk 'NR == 1 {
  if (ENVIRON["MODE"] != "") $1 = ENVIRON["MODE"]
  if (ENVIRON["OWNER"] != "") $3 = ENVIRON["OWNER"]
} { print }'
`,
    0o755,
  );
  file(
    join(b.bin, "id"),
    `#!/bin/sh\ncase $1 in -u) echo ${UID} ;; -un) echo ${USER} ;; *) exit 1 ;; esac\n`,
    0o755,
  );
  file(
    join(b.bin, "getent"),
    `#!/bin/sh
case $1 in
  group) echo '${USER}:x:${GID}:${b.private ? "" : "birch"}' ;;
  passwd) echo '${USER}:x:${UID}:${GID}::/:/bin/sh' ;;
  *) exit 1 ;;
esac
`,
    0o755,
  );
  const r = spawnSync("/bin/sh", [LAUNCHER, event], {
    cwd: start,
    env: {
      PATH: [b.splBin, b.bin, dirname(process.execPath), ...SYSTEM_BINS].join(":"),
      HOME: b.base,
      CLAUDE_PROJECT_DIR: start,
      SPRINTLOOP_PROJECT_ROOT: "/old",
    },
    input: "{}",
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const ran = (b: Box): string[] =>
  existsSync(b.log) ? readFileSync(b.log, "utf8").split("\n").filter(Boolean) : [];

/** The project's own `spl` ran, with its root, and the launcher wrote nothing. */
function expectOwn(b: Box, root: string, event = "stop", start = root): void {
  rmSync(b.log, { force: true });
  const r = launch(b, start, event);
  expect(ran(b), r.stderr).toEqual([`own|hook ${event}|${root}`]);
  expect(r).toEqual({ status: 0, stdout: "answer-own\n", stderr: "" });
}

/** `spl` from PATH ran, without a root, after one line that names `at`. */
function expectStopped(b: Box, root: string, at: string, event = "stop", start = root): string {
  rmSync(b.log, { force: true });
  const r = launch(b, start, event);
  expect(ran(b), at).toEqual([`path|hook ${event}|unset`]);
  expect(r.status).toBe(0);
  expect(r.stdout).toBe("answer-path\n");
  expect(r.stderr).toMatch(/^[^\n]+\n$/);
  expect(r.stderr.trimEnd().split(/[\s,;:()]+/)).toContain(at);
  return r.stderr;
}

/** A project whose own `spl` is a plain file in node_modules/.bin/. */
function plainProject(b: Box, rel: string): string {
  const root = folder(join(b.base, rel));
  folder(join(root, ".sprint"));
  spl(join(root, "node_modules/.bin/spl"), b, "own");
  return root;
}

/** A project as npm installs it: node_modules/.bin/spl links to the package's file. */
function npmProject(b: Box, rel: string): string {
  const root = folder(join(b.base, rel));
  folder(join(root, ".sprint"));
  spl(join(root, "node_modules/sprintloop/dist/cli.js"), b, "own");
  link("../sprintloop/dist/cli.js", join(root, "node_modules/.bin/spl"));
  return root;
}

/** Sprintloop itself: dist/cli.js, and a package.json with its name. */
function selfProject(b: Box, rel: string): string {
  const root = folder(join(b.base, rel));
  folder(join(root, ".sprint"));
  file(join(root, "package.json"), '{"name":"sprintloop"}\n');
  file(
    join(root, "dist/cli.js"),
    `require("node:fs").appendFileSync(${JSON.stringify(b.log)},
  ["own", process.argv.slice(2).join(" "), process.env.SPRINTLOOP_PROJECT_ROOT].join("|") + "\\n");
console.log("answer-own");
`,
  );
  return root;
}

/** Each way in which somebody else can change an entry of the test's own. */
const OPEN: [string, (b: Box, path: string, bits: number) => void][] = [
  [
    "is owned by another user",
    (b, path) => {
      b.report[path] = { owner: OTHER };
    },
  ],
  ["can be written by a shared group", (_, path, bits) => chmodSync(path, bits | 0o020)],
  ["can be written by others", (_, path, bits) => chmodSync(path, bits | 0o002)],
];

/** Checks that `root` runs its own spl, and stops at `path` for each way in OPEN. */
function eachWay(make: (b: Box) => { root: string; path: string; at?: string }, bits = 0o755) {
  for (const [way, open] of OPEN) {
    it(`uses spl from PATH when it ${way}`, () => {
      const b = box();
      const { root, path, at } = make(b);
      expectOwn(b, root);
      open(b, path, bits);
      expectStopped(b, root, at ?? path);
    });
  }
}

describe("S-075 AC1: the folders above the project root", () => {
  describe("the root's parent", () => {
    eachWay((b) => ({ root: plainProject(b, "one/two/ash"), path: join(b.base, "one/two") }));
  });
  describe("a folder further up", () => {
    eachWay((b) => ({ root: npmProject(b, "one/two/ash"), path: join(b.base, "one") }));
  });

  it("checks every folder up to /, / included", () => {
    const b = box();
    const root = plainProject(b, "elm");
    let up = dirname(b.base);
    for (;;) {
      b.report = { [up]: { owner: OTHER } };
      expectStopped(b, root, up);
      b.report = { [up]: { owner: 0, mode: "drwxr-xrwx" } };
      expectStopped(b, root, up);
      b.report = { [up]: { owner: 0, mode: "drwxr-xr-x" } };
      expectOwn(b, root);
      if (up === "/") break;
      up = dirname(up);
    }
  });

  it("does so for every event, from a folder below the root too", () => {
    const b = box();
    const root = plainProject(b, "one/fir");
    const start = folder(join(root, "a/b"));
    for (const event of EVENTS) expectOwn(b, root, event, start);
    chmodSync(join(b.base, "one"), 0o757);
    for (const event of EVENTS) expectStopped(b, root, join(b.base, "one"), event, start);
  });

  it("does so for Sprintloop itself, and says so for a project with no spl of its own", () => {
    const b = box();
    const self = selfProject(b, "one/self");
    const bare = dirname(folder(join(b.base, "one/bare/.sprint")));
    expectOwn(b, self);
    chmodSync(join(b.base, "one"), 0o775);
    expectStopped(b, self, join(b.base, "one"));
    expectStopped(b, bare, join(b.base, "one"));
  });

  it("passes a folder that only the user's private group can write", () => {
    const b = box();
    const root = plainProject(b, "one/two/oak");
    for (const rel of ["one", "one/two"]) chmodSync(join(b.base, rel), 0o775);
    b.private = true;
    expectOwn(b, root);
    b.private = false;
    expectStopped(b, root, join(b.base, "one/two"));
  });

  it("passes a sticky folder that others can write when the user or root owns it, no other", () => {
    const b = box();
    const root = plainProject(b, "one/yew");
    const one = join(b.base, "one");
    for (const mode of [0o1777, 0o1757, 0o1775, 0o1776]) {
      chmodSync(one, mode);
      b.report = {};
      expectOwn(b, root);
      b.report = { [one]: { owner: 0 } };
      expectOwn(b, root);
      b.report = { [one]: { owner: OTHER } };
      expectStopped(b, root, one);
    }
  });

  it("judges a folder with an access control list by its mode, as /home on some systems", () => {
    const b = box();
    const root = plainProject(b, "one/teak");
    const one = join(b.base, "one");
    b.private = true;
    b.report = { [one]: { owner: 0, mode: "drwxr-xr-x+" } };
    expectOwn(b, root);
    for (const mode of ["drwxrwxr-x+", "drwxr-xrwx+"]) {
      b.report = { [one]: { mode } };
      expectStopped(b, root, one);
    }
  });

  it("does not pass the root, .sprint/ or a folder below the root because it is sticky", () => {
    const b = box();
    const root = plainProject(b, "one/box");
    const start = folder(join(root, "a/b"));
    for (const path of [root, join(root, ".sprint"), join(root, "a"), start]) {
      chmodSync(path, 0o1777);
      expectStopped(b, root, path, "stop", start);
      chmodSync(path, 0o755);
    }
  });
});

describe("S-075 AC1: the folders above a .sprint link's target", () => {
  function linked(b: Box, target = "far/kept/state"): string {
    const root = plainProject(b, "alder");
    rmSync(join(root, ".sprint"), { recursive: true });
    link(folder(join(b.base, target)), join(root, ".sprint"));
    return root;
  }

  describe("the target's parent", () => {
    eachWay((b) => ({ root: linked(b), path: join(b.base, "far/kept") }));
  });
  describe("a folder further up", () => {
    eachWay((b) => ({ root: linked(b), path: join(b.base, "far") }));
  });

  it("are the target's own also for a relative link and one through a second link", () => {
    const b = box();
    const root = linked(b);
    rmSync(join(root, ".sprint"));
    link("../far/kept/state", join(root, ".sprint"));
    expectOwn(b, root);
    chmodSync(join(b.base, "far"), 0o777);
    expectStopped(b, root, join(b.base, "far"));
    rmSync(join(root, ".sprint"));
    link(join(b.base, "far"), join(b.base, "near"));
    link("../near/kept/state", join(root, ".sprint"));
    expectStopped(b, root, join(b.base, "far"));
    chmodSync(join(b.base, "far"), 0o755);
    expectOwn(b, root);
  });

  it("pass when sticky and the user's or root's; the target itself does not", () => {
    const b = box();
    const root = linked(b);
    const kept = join(b.base, "far/kept");
    chmodSync(kept, 0o1777);
    expectOwn(b, root);
    b.report = { [kept]: { owner: 0 } };
    expectOwn(b, root);
    b.report = { [kept]: { owner: OTHER } };
    expectStopped(b, root, kept);
    b.report = {};
    chmodSync(join(kept, "state"), 0o1777);
    expectStopped(b, root, join(root, ".sprint"));
  });

  it("pass when sticky inside the project too", () => {
    const b = box();
    const root = linked(b);
    rmSync(join(root, ".sprint"));
    link(folder(join(root, "conf/state")), join(root, ".sprint"));
    chmodSync(join(root, "conf"), 0o1777);
    expectOwn(b, root);
    chmodSync(join(root, "conf"), 0o777);
    expectStopped(b, root, join(root, "conf"));
  });

  it("pass when only the user's private group can write them", () => {
    const b = box();
    const root = linked(b);
    chmodSync(join(b.base, "far"), 0o775);
    b.private = true;
    expectOwn(b, root);
  });
});

describe("S-075 AC2: what leads to the project's own spl, and the file", () => {
  const entries: [string, number][] = [
    ["node_modules", 0o755],
    ["node_modules/.bin", 0o755],
    ["node_modules/sprintloop", 0o755],
    ["node_modules/sprintloop/dist", 0o755],
    ["node_modules/sprintloop/dist/cli.js", 0o755],
  ];
  for (const [entry, bits] of entries) {
    describe(`${entry}, with a link in .bin/`, () => {
      eachWay((b) => {
        const root = npmProject(b, "birch");
        return { root, path: join(root, entry) };
      }, bits);
    });
  }

  describe("the spl entry as a plain file", () => {
    eachWay((b) => {
      const root = plainProject(b, "cedar");
      return { root, path: join(root, "node_modules/.bin/spl") };
    });
  });

  it("checks a link's owner and not its mode", () => {
    const b = box();
    const root = npmProject(b, "larch");
    const entry = join(root, "node_modules/.bin/spl");
    for (const owner of [UID, 0]) {
      b.report = { [entry]: { owner, mode: "lrwxrwxrwx" } };
      expectOwn(b, root);
    }
    b.report = { [entry]: { owner: OTHER, mode: "lrwxr-xr-x" } };
    expectStopped(b, root, entry);
  });

  it("does so for every event", () => {
    const b = box();
    const root = npmProject(b, "hazel");
    const target = join(root, "node_modules/sprintloop/dist/cli.js");
    for (const event of EVENTS) expectOwn(b, root, event);
    chmodSync(target, 0o775);
    for (const event of EVENTS) expectStopped(b, root, target, event);
  });

  it("does not pass a folder in the project because it is sticky", () => {
    const b = box();
    const root = npmProject(b, "maple");
    for (const [entry] of entries.slice(0, 4)) {
      chmodSync(join(root, entry), 0o1777);
      expectStopped(b, root, join(root, entry));
      chmodSync(join(root, entry), 0o755);
    }
    expectOwn(b, root);
  });

  it("passes what root owns and what only the user's private group can write", () => {
    const b = box();
    const root = npmProject(b, "olive");
    b.private = true;
    for (const [entry] of entries) {
      chmodSync(join(root, entry), 0o775);
      b.report[join(root, entry)] = { owner: 0 };
    }
    expectOwn(b, root);
  });

  it("does not look at other entries of the project", () => {
    const b = box();
    const root = npmProject(b, "pine");
    for (const rel of ["src", "node_modules/other", "node_modules/sprintloop/docs", "dist"]) {
      chmodSync(folder(join(root, rel)), 0o777);
    }
    file(join(root, "package.json"), '{"name":"pine"}\n', 0o666);
    file(join(root, "dist/cli.js"), "", 0o666);
    file(join(root, "node_modules/.bin/other"), "", 0o777);
    expectOwn(b, root);
  });

  it("does not turn to another program of the project after a stop", () => {
    const b = box();
    const root = selfProject(b, "rowan");
    const entry = spl(join(root, "node_modules/.bin/spl"), b, "own");
    expectOwn(b, root);
    chmodSync(entry, 0o777);
    expectStopped(b, root, entry);
  });
});

describe("S-075 AC2: an spl that links out of the project", () => {
  /** node_modules/sprintloop links to a checkout elsewhere, as `npm link` makes it. */
  function outside(b: Box): string {
    const root = folder(join(b.base, "linden"));
    folder(join(root, ".sprint"));
    spl(join(b.base, "shelf/copy/dist/cli.js"), b, "own");
    link(join(b.base, "shelf/copy"), join(root, "node_modules/sprintloop"));
    link("../sprintloop/dist/cli.js", join(root, "node_modules/.bin/spl"));
    return root;
  }

  for (const entry of ["shelf", "shelf/copy", "shelf/copy/dist", "shelf/copy/dist/cli.js"]) {
    describe(entry, () => {
      eachWay((b) => ({ root: outside(b), path: join(b.base, entry) }));
    });
  }

  it("passes a sticky folder above the target's own folder, and not that folder", () => {
    const b = box();
    const root = outside(b);
    for (const rel of ["shelf", "shelf/copy"]) {
      const path = join(b.base, rel);
      chmodSync(path, 0o1777);
      expectOwn(b, root);
      b.report = { [path]: { owner: OTHER } };
      expectStopped(b, root, path);
      b.report = {};
    }
    const own = join(b.base, "shelf/copy/dist");
    chmodSync(own, 0o1777);
    expectStopped(b, root, own);
  });

  it("checks a node_modules that links out of the project the same way", () => {
    const b = box();
    const root = folder(join(b.base, "willow"));
    folder(join(root, ".sprint"));
    spl(join(b.base, "store/mods/.bin/spl"), b, "own");
    link("../store/mods", join(root, "node_modules"));
    expectOwn(b, root);
    for (const rel of ["store/mods", "store/mods/.bin"]) {
      for (const mode of [0o775, 0o1777]) {
        chmodSync(join(b.base, rel), mode);
        expectStopped(b, root, join(b.base, rel));
        chmodSync(join(b.base, rel), 0o755);
      }
    }
    chmodSync(join(b.base, "store"), 0o777);
    expectStopped(b, root, join(b.base, "store"));
  });
});

describe("S-075 AC2: Sprintloop itself", () => {
  for (const [entry, bits] of [
    ["dist", 0o755],
    ["dist/cli.js", 0o644],
    ["package.json", 0o644],
  ] as const) {
    describe(entry, () => {
      eachWay((b) => {
        const root = selfProject(b, "self");
        return { root, path: join(root, entry) };
      }, bits);
    });
  }

  it("does so for every event, and passes the user's private group", () => {
    const b = box();
    const root = selfProject(b, "self");
    for (const event of EVENTS) expectOwn(b, root, event);
    chmodSync(join(root, "dist/cli.js"), 0o664);
    for (const event of EVENTS) expectStopped(b, root, join(root, "dist/cli.js"), event);
    b.private = true;
    chmodSync(join(root, "dist"), 0o775);
    chmodSync(join(root, "package.json"), 0o664);
    expectOwn(b, root);
  });
});

describe("S-075 AC3: a node_modules in a folder above the project root", () => {
  describe("in the root's parent", () => {
    eachWay((b) => ({
      root: npmProject(b, "one/two/ash"),
      path: folder(join(b.base, "one/two/node_modules")),
    }));
  });
  describe("further up", () => {
    eachWay((b) => ({
      root: selfProject(b, "one/two/ash"),
      path: folder(join(b.base, "node_modules")),
    }));
  });

  it("does not pass because it is sticky, and passes for root and the private group", () => {
    const b = box();
    const root = plainProject(b, "one/elm");
    const mods = folder(join(b.base, "one/node_modules"));
    chmodSync(mods, 0o1777);
    expectStopped(b, root, mods);
    b.report = { [mods]: { owner: 0 } };
    expectStopped(b, root, mods);
    chmodSync(mods, 0o755);
    expectOwn(b, root);
    b.report = {};
    chmodSync(mods, 0o775);
    b.private = true;
    expectOwn(b, root);
  });

  it("is checked in a sticky folder too, for every event", () => {
    const b = box();
    const root = plainProject(b, "one/fir");
    const mods = folder(join(b.base, "one/node_modules"));
    chmodSync(join(b.base, "one"), 0o1777);
    for (const event of EVENTS) expectOwn(b, root, event);
    b.report = { [mods]: { owner: OTHER } };
    for (const event of EVENTS) expectStopped(b, root, mods, event);
  });
});

describe("S-075 AC4: hooks.json", () => {
  const ENTRIES: [string, string][] = [
    ["PreToolUse", "pre-tool-use"],
    ["PostToolUse", "post-tool-use"],
    ["PostToolUseFailure", "post-tool-use"],
    ["Stop", "stop"],
    ["SessionEnd", "session-end"],
  ];

  it("starts the launcher with /bin/sh for each of the five events", () => {
    const { hooks } = JSON.parse(readFileSync(HOOKS, "utf8")) as {
      hooks: Record<string, { hooks: { type: string; command: string; args: string[] }[] }[]>;
    };
    expect(Object.keys(hooks).sort()).toEqual(ENTRIES.map(([name]) => name).sort());
    for (const [name, event] of ENTRIES) {
      const commands = (hooks[name] ?? []).flatMap((group) => group.hooks);
      expect(commands.map(({ type, command, args }) => ({ type, command, args }))).toEqual([
        {
          type: "command",
          command: "/bin/sh",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code expands it
          args: ["${CLAUDE_PLUGIN_ROOT}/hooks/spl-hook.sh", event],
        },
      ]);
    }
  });

  it("still validates with the pinned Claude Code CLI", () => {
    const b = box();
    const r = spawnSync(CLAUDE, ["plugin", "validate", "--strict", resolve("plugin")], {
      cwd: b.base,
      env: {
        PATH: [dirname(process.execPath), ...SYSTEM_BINS].join(":"),
        HOME: b.base,
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  });
});

describe("S-075 AC5: the plugin README", () => {
  const readme = readFileSync(README, "utf8");
  const start = readme.indexOf("The launcher looks for `spl`");
  const launcher = readme
    .slice(start, readme.indexOf("The hooks catch mistakes", start))
    .replace(/\s+/g, " ");
  const skills = readme
    .slice(readme.indexOf("\n## Skills"), readme.indexOf("\n## Agents"))
    .replace(/\s+/g, " ");

  it("states which folders and files the launcher checks", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(launcher).toMatch(/above the project root[^.]*up to `\/`/);
    expect(launcher).toMatch(/sticky/);
    expect(launcher).toMatch(/`node_modules\/\.bin\/`/);
    expect(launcher).toMatch(/`dist\/cli\.js`/);
    expect(launcher).toMatch(/`package\.json`/);
    expect(launcher).toMatch(/`node_modules\/?` (folder )?(of|in) (a|each|any|every) folder above/);
    expect(launcher).toMatch(/`\/bin\/sh`/);
    expect(launcher).not.toMatch(/not the folders above the root/);
  });

  it("states what the launcher still does not check", () => {
    const sentences = launcher.split(/(?<=\.) /).filter((s) => /\bnot check/i.test(s));
    const text = sentences.join(" ");
    expect(text).toMatch(/modules/);
    expect(text).toMatch(/`\.sprint\/`/);
    expect(text).toMatch(/Definition of Done/);
    expect(text).toMatch(/\bNode\b/);
    expect(launcher).toContain("chmod -R g-w,o-w <project>");
  });

  it("states in the skills section what the session's PATH must hold", () => {
    const sentence = skills.split(/(?<=\.) /).find((s) => /`date`/.test(s)) ?? "";
    for (const word of ["`start`", "`pr`", "`retro`", "`spl`", "`cat`", "`PATH`"]) {
      expect(sentence).toContain(word);
    }
    expect(skills).toMatch(/only absolute entries/);
  });
});
