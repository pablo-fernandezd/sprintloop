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
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-074: the hook launcher treats a folder that only the user's private group can write like one
// that only the user can write, and says so when it runs `spl` from PATH after a stopped walk.
//
// No real group or second user is needed. PATH holds only the tools of the test: `id`, `getent`
// and `ls` are stubs. `ls` reports the real mode, with the owner and group that the test gives;
// `getent` prints the test's two databases. One test at the end of AC1 uses the real tools.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const README = resolve("plugin/README.md");
const EVENTS = ["pre-tool-use", "post-tool-use", "stop", "session-end"] as const;
/** The user that the stub `id` names, and the owner that the stub `ls` reports. */
const UID = 4300;
const USER = "maple";
/** A group id that is not the user's id. */
const GID = UID + 5501;
const SYSTEM_BINS = ["/usr/bin", "/bin", "/usr/local/bin"];
const GENERIC = "a folder on the way to .sprint/";
const FIX = "chmod -R g-w,o-w <project>";
/** What AC4's messages must not say. */
const BLAME = /another user|owned by|writable|can write/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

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

function systemTool(name: string): string {
  const found = SYSTEM_BINS.map((d) => join(d, name)).find((p) => existsSync(p));
  if (!found) throw new Error(`no ${name} on this machine`);
  return found;
}

function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

interface Options {
  /** Lines of the group and passwd databases. */
  groups?: string[];
  passwd?: string[];
  /** Group id that `ls` reports for every folder of the test. */
  gid?: number;
  /** Folder (relative to the base) to owner, as `ls` reports it. */
  owners?: Record<string, number>;
  /** Folder (relative to the base) that `ls` marks as having an access control list. */
  listed?: string;
  /** Tools left out of PATH. */
  missing?: ("id" | "ls" | "getent")[];
  /** Bodies that replace a stub. */
  replace?: { id?: string; ls?: string; getent?: string };
}

interface Box {
  base: string;
  bin: string;
  splBin: string;
  log: string;
}

const PRIVATE_GROUPS = ["root:x:0:", `${USER}:x:${GID}:`, "users:x:100:birch,cedar"];
const PASSWD = [
  "root:x:0:0:root:/root:/bin/sh",
  `${USER}:x:${UID}:${GID}::/home/${USER}:/bin/sh`,
  "birch:x:7001:7001::/home/birch:/bin/sh",
];

function box(o: Options = {}): Box {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s074-")));
  dirs.push(base);
  chmodSync(base, 0o755);
  const bin = join(base, "bin");
  const splBin = join(base, "splbin");
  const log = join(base, "log");
  mkdirSync(bin, { mode: 0o755 });
  symlinkSync(systemTool("cat"), join(bin, "cat"));
  symlinkSync(process.execPath, join(bin, "node"));
  writeFileSync(join(base, "groups"), `${(o.groups ?? PRIVATE_GROUPS).join("\n")}\n`);
  writeFileSync(join(base, "passwd"), `${(o.passwd ?? PASSWD).join("\n")}\n`);
  const owners = Object.entries(o.owners ?? {})
    .map(([rel, uid]) => `  '${join(base, rel)}') owner=${uid} ;;`)
    .join("\n");
  const stubs = {
    id: `case $1 in -u) echo ${UID} ;; -un) echo ${USER} ;; *) exit 1 ;; esac`,
    getent: `case "$1 $#" in
  'group 1') cat '${base}/groups' ;;
  'group 2')
    while IFS= read -r line; do
      IFS=:; set -f; key=$2; set -- group "$key" $line; unset IFS
      if [ "$3" = "$key" ] || [ "$5" = "$key" ]; then printf '%s\\n' "$line"; exit 0; fi
    done < '${base}/groups'
    exit 2 ;;
  'passwd 1') cat '${base}/passwd' ;;
  *) exit 1 ;;
esac`,
    // Folders above the test's own are reported as root's, so a walk can reach /.
    ls: `for last in "$@"; do :; done
case $last/ in
  '${base}'/*) ;;
  *) echo "drwxr-xr-x 2 0 0 0 Jan 1 00:00 up"; exit 0 ;;
esac
out=$('${systemTool("ls")}' "$@") || exit $?
owner=${UID}
case $last in
${owners}
  *) ;;
esac
set -f
set -- $out
mark=
[ "$last" = '${join(base, o.listed ?? "none")}' ] && mark=+
echo "$1$mark $2 $owner ${o.gid ?? GID} 0 Jan 1 00:00 x"`,
  };
  for (const name of ["id", "ls", "getent"] as const) {
    if (o.missing?.includes(name)) continue;
    script(join(bin, name), o.replace?.[name] ?? stubs[name]);
  }
  spl(join(splBin, "spl"), log, "path");
  return { base, bin, splBin, log };
}

/** An `spl` that logs who it is, its arguments and the root it got, and answers on both streams. */
function spl(file: string, log: string, name: string, code = 0): void {
  script(
    file,
    `printf '%s|%s|%s\\n' '${name}' "$*" "\${SPRINTLOOP_PROJECT_ROOT-unset}" >> '${log}'
cat > /dev/null
echo 'answer-${name}'
[ ${code} = 0 ] || echo 'reason-${name}' >&2
exit ${code}`,
  );
}

/** A project at `rel`, every folder 0755, with its own `spl`. */
function project(b: Box, rel: string, name = "own"): string {
  const root = join(b.base, rel);
  mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
  spl(join(root, "node_modules/.bin/spl"), b.log, name);
  return root;
}

function folder(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o755 });
  return path;
}

function launch(b: Box, start: string, event = "stop", path = `${b.splBin}:${b.bin}`) {
  const r = spawnSync("/bin/sh", [LAUNCHER, event], {
    cwd: start,
    env: { PATH: path, HOME: b.base, CLAUDE_PROJECT_DIR: start, SPRINTLOOP_PROJECT_ROOT: "/old" },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const ran = (b: Box): string[] =>
  existsSync(b.log) ? readFileSync(b.log, "utf8").split("\n").filter(Boolean) : [];

/** The project's own `spl` ran, with its root, and the launcher wrote nothing. */
function expectOwn(b: Box, start: string, root: string, event = "stop"): void {
  rmSync(b.log, { force: true });
  const r = launch(b, start, event);
  expect(ran(b), r.stderr).toEqual([`own|hook ${event}|${root}`]);
  expect(r).toEqual({ status: 0, stdout: "answer-own\n", stderr: "" });
}

/** The walk stopped: `spl` from PATH ran, without a root. Returns the launcher's one line. */
function expectStopped(b: Box, start: string, event = "stop"): string {
  rmSync(b.log, { force: true });
  const r = launch(b, start, event);
  expect(ran(b)).toEqual([`path|hook ${event}|unset`]);
  expect(r.status).toBe(0);
  expect(r.stdout).toBe("answer-path\n");
  expect(r.stderr).toMatch(/^[^\n]+\n$/);
  return r.stderr.trimEnd();
}

/** The words of a line, so that a path is compared whole and not as another path's start. */
const words = (line: string): string[] => line.split(/[\s,;:()]+/);

const PLACES: [string, (root: string) => string][] = [
  ["the session's folder", (r) => join(r, "a/b")],
  ["a folder on the way", (r) => join(r, "a")],
  ["the project root", (r) => r],
  [".sprint/", (r) => join(r, ".sprint")],
];

describe("S-074 AC1: a folder that only the user's private group can write passes", () => {
  for (const [name, target] of PLACES) {
    it(`runs the project's own spl when ${name} is writable by that group`, () => {
      const b = box();
      const root = project(b, "work/alder");
      const start = folder(join(root, "a/b"));
      for (const mode of [0o775, 0o770, 0o2775]) {
        chmodSync(target(root), mode);
        expectOwn(b, start, root);
      }
    });
  }

  it("does so for each event when every folder of the checkout is writable by that group", () => {
    const b = box();
    const root = project(b, "hazel");
    const start = folder(join(root, "a/b"));
    for (const [, target] of PLACES) chmodSync(target(root), 0o775);
    for (const event of EVENTS) expectOwn(b, start, root, event);
  });

  it("runs dist/cli.js in Sprintloop itself", () => {
    const b = box();
    const root = folder(join(b.base, "self"));
    folder(join(root, ".sprint"));
    folder(join(root, "dist"));
    writeFileSync(join(root, "package.json"), '{"name":"sprintloop"}\n');
    writeFileSync(
      join(root, "dist/cli.js"),
      'console.log(process.argv.slice(2).join(" "), process.env.SPRINTLOOP_PROJECT_ROOT);\n',
    );
    chmodSync(root, 0o775);
    const r = launch(b, root);
    expect(r).toEqual({ status: 0, stdout: `hook stop ${root}\n`, stderr: "" });
  });

  it("accepts a folder that root owns", () => {
    const b = box({ owners: { "rowan/a": 0 } });
    const root = project(b, "rowan");
    const start = folder(join(root, "a"));
    chmodSync(start, 0o775);
    expectOwn(b, start, root);
  });

  const cases: [string, Options][] = [
    ["lists the user as its only member", { groups: [`${USER}:x:${GID}:${USER}`] }],
    [
      "has the user's id and another name",
      { gid: UID, groups: [`staff-${UID}:x:${UID}:`], passwd: [`${USER}:x:${UID}:${UID}::/:/x`] },
    ],
    [
      "is not the user's primary group, but has the user's name",
      { passwd: [`${USER}:x:${UID}:100::/:/x`, "birch:x:7001:100::/:/x"] },
    ],
    [
      "shares its number only with other fields and longer numbers",
      {
        groups: [`${USER}:x:${GID}:`, `team:x:${GID}0:birch`, `${GID}:x:42:birch`],
        passwd: [
          `${USER}:x:${UID}:${GID}::/:/x`,
          `birch:x:${GID}:7001:${GID}:/${GID}:/x`,
          `cedar:x:7002:${GID}0::/:/x`,
        ],
      },
    ],
  ];
  for (const [name, options] of cases) {
    it(`accepts a group that ${name}`, () => {
      const b = box(options);
      const root = project(b, "larch");
      chmodSync(root, 0o775);
      expectOwn(b, root, root);
    });
  }

  it("decides by the system's own databases with the real tools", () => {
    const b = box();
    const root = project(b, "real");
    chmodSync(root, 0o775);
    const out = (...cmd: string[]) => {
      const r = spawnSync(cmd[0] ?? "", cmd.slice(1), { encoding: "utf8" });
      return r.status === 0 ? r.stdout.trimEnd().split("\n") : undefined;
    };
    const gid = String(statSync(root).gid);
    const user = out("id", "-un")?.[0];
    const groups = (out("getent", "group") ?? []).map((l) => l.split(":"));
    const users = (out("getent", "passwd") ?? []).map((l) => l.split(":"));
    const same = groups.filter((g) => g[2] === gid);
    const own =
      user !== undefined &&
      same.some((g) => g[0] === user || gid === String(process.getuid?.())) &&
      same.every((g) => (g[3] ?? "").split(",").every((m) => m === "" || m === user)) &&
      users.some((u) => u[0] === user) &&
      users.every((u) => u[3] !== gid || u[0] === user);
    const r = launch(b, root, "stop", [b.splBin, ...SYSTEM_BINS].join(":"));
    expect(r.status).toBe(0);
    expect(ran(b)).toEqual([own ? `own|hook stop|${root}` : "path|hook stop|unset"]);
  });
});

describe("S-074 AC2: any other group stops the walk", () => {
  for (const [name, target] of PLACES) {
    it(`uses spl from PATH when ${name} is writable by a group with a second member`, () => {
      const b = box({ groups: [`${USER}:x:${GID}:birch`] });
      project(b, "outer", "outer");
      const root = project(b, "outer/aspen");
      const start = folder(join(root, "a/b"));
      chmodSync(target(root), 0o775);
      for (const event of EVENTS) expectStopped(b, start, event);
    });
  }

  const userLine = `${USER}:x:${UID}:${GID}::/:/x`;
  const cases: [string, Options][] = [
    ["has another name and id", { groups: [`users:x:${GID}:`] }],
    ["has another name and id and lists only the user", { groups: [`users:x:${GID}:${USER}`] }],
    ["has a name that starts with the user's", { groups: [`${USER}s:x:${GID}:`] }],
    ["lists the user and then a second one", { groups: [`${USER}:x:${GID}:${USER},birch`] }],
    ["lists a second user before the user", { groups: [`${USER}:x:${GID}:birch,${USER}`] }],
    ["lists a user whose name starts with the user's", { groups: [`${USER}:x:${GID}:${USER}2`] }],
    [
      "has a second entry with the same id that lists a second user",
      { groups: [`${USER}:x:${GID}:`, `team:x:${GID}:birch`] },
    ],
    [
      "is another user's primary group, listed after the user",
      { passwd: [userLine, `birch:x:7001:${GID}::/:/x`] },
    ],
    [
      "is another user's primary group, listed before the user",
      { passwd: [`birch:x:7001:${GID}::/:/x`, userLine] },
    ],
    [
      "has the user's id and a second member",
      { gid: UID, groups: [`staff:x:${UID}:birch`], passwd: [`${USER}:x:${UID}:${UID}::/:/x`] },
    ],
    [
      "has the user's id and is another user's primary group",
      {
        gid: UID,
        groups: [`staff:x:${UID}:`],
        passwd: [`${USER}:x:${UID}:${UID}::/:/x`, `birch:x:7001:${UID}::/:/x`],
      },
    ],
    ["the group database does not list", { groups: ["root:x:0:"] }],
    ["the group database does not list, with the user's id", { gid: UID, groups: ["x:x:9:"] }],
    [
      "belongs to a user that the user database does not list",
      { passwd: ["birch:x:7001:7001:::"] },
    ],
  ];
  for (const [name, options] of cases) {
    it(`stops for a group that ${name}`, () => {
      const b = box(options);
      const root = project(b, "linden");
      chmodSync(root, 0o775);
      expect(expectStopped(b, root)).toContain(FIX);
    });
  }

  const one = (kind: string, body: string) =>
    `case "$1" in ${kind}) ${body} ;; group) echo '${USER}:x:${GID}:' ;; *) echo '${userLine}' ;; esac`;
  const lookups: [string, Options][] = [
    ["getent is missing", { missing: ["getent"] }],
    ["getent fails without output", { replace: { getent: "exit 1" } }],
    [
      "getent fails for groups after a full answer",
      { replace: { getent: one("group", `echo '${USER}:x:${GID}:'; exit 1`) } },
    ],
    [
      "getent fails for users after a full answer",
      { replace: { getent: one("passwd", `echo '${userLine}'; exit 1`) } },
    ],
    [
      "a line of the group list is cut before its number",
      { groups: [`${USER}:x:${GID}:`, "team:x"] },
    ],
    [
      "a line of the group list has no number in its place",
      { groups: [`${USER}:x:${GID}:`, "team:x:many:birch"] },
    ],
    ["a line of the user list is cut", { passwd: [userLine, "birch:x:7001"] }],
    [
      "a line of the user list has a group that is not a plain number",
      { passwd: [`birch:x:7001:0${GID}::/:/x`, userLine] },
    ],
    ["getent answers nothing", { replace: { getent: "exit 0" } }],
    ["id cannot name the user", { replace: { id: `[ "$1" = -u ] && echo ${UID}` } }],
    [
      "id names the user and fails",
      { replace: { id: `[ "$1" = -u ] && echo ${UID} && exit 0; echo ${USER}; exit 1` } },
    ],
    ["id is missing", { missing: ["id"] }],
  ];
  for (const [name, options] of lookups) {
    it(`stops when ${name}`, () => {
      const b = box(options);
      const root = project(b, "willow");
      chmodSync(root, 0o775);
      expectStopped(b, root);
    });
  }

  it("takes getent and id from absolute PATH entries only", () => {
    for (const tool of ["getent", "id"] as const) {
      const full = box();
      const b = box({ missing: [tool] });
      const root = project(b, "yew");
      chmodSync(root, 0o775);
      const body = `echo started >> '${b.base}/started'\nexec '${join(full.bin, tool)}' "$@"`;
      script(join(root, tool), body);
      script(join(root, "tools", tool), body);
      const r = launch(b, root, "stop", `:.:tools:${b.splBin}:${b.bin}:`);
      expect(r.status).toBe(0);
      expect(ran(b)).toEqual(["path|hook stop|unset"]);
      expect(existsSync(join(b.base, "started"))).toBe(false);
    }
  });

  it("stops at a folder others can write, whatever its group", () => {
    const b = box();
    const root = project(b, "elm");
    const start = folder(join(root, "a/b"));
    for (const [, target] of PLACES) {
      for (const mode of [0o777, 0o757, 0o1777]) {
        chmodSync(target(root), mode);
        expect(expectStopped(b, start)).toContain(FIX);
      }
      chmodSync(target(root), 0o755);
    }
    expectOwn(b, start, root);
  });

  it("stops at a folder another user owns, though the private group can write it", () => {
    const b = box({ owners: { oak: UID + 9 } });
    const root = project(b, "oak");
    chmodSync(root, 0o775);
    expect(expectStopped(b, root)).toMatch(/another user/);
  });
});

describe("S-074 AC2: an access control list", () => {
  it("stops the walk at a folder that has one, though the private group can write it", () => {
    const b = box({ listed: "maple-wood" });
    const root = project(b, "maple-wood");
    chmodSync(root, 0o775);
    expectStopped(b, root);
  });
});

describe("S-074 AC3: a stopped walk that uses spl from PATH says so in one line", () => {
  const SHARED: Options = { groups: [`users:x:${GID}:birch`] };

  for (const event of EVENTS) {
    it(`names the folder, the spl and the fix for ${event}, and passes spl's answer on`, () => {
      const b = box(SHARED);
      const root = project(b, "pine");
      const start = folder(join(root, "a/b"));
      for (const [, target] of PLACES) {
        chmodSync(target(root), 0o775);
        const line = expectStopped(b, start, event);
        expect(words(line)).toContain(target(root));
        for (const [, other] of PLACES) {
          if (other(root) !== target(root)) expect(words(line)).not.toContain(other(root));
        }
        expect(words(line)).toContain(join(b.splBin, "spl"));
        expect(line).toContain(FIX);
        chmodSync(target(root), 0o755);
      }
    });
  }

  it("comes before spl's own stderr, and keeps spl's exit code 2", () => {
    const b = box(SHARED);
    const root = project(b, "fir");
    chmodSync(root, 0o775);
    spl(join(b.splBin, "spl"), b.log, "path", 2);
    const r = launch(b, root, "pre-tool-use");
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("answer-path\n");
    const lines = r.stderr.split("\n");
    expect(lines).toHaveLength(3);
    expect(words(lines[0] ?? "")).toContain(root);
    expect(lines.slice(1)).toEqual(["reason-path", ""]);
  });

  it("names the spl that runs: the first one on the absolute PATH entries", () => {
    const b = box(SHARED);
    const root = project(b, "ash");
    chmodSync(root, 0o775);
    const first = join(b.base, "first/spl");
    spl(first, b.log, "first");
    spl(join(root, "spl"), b.log, "relative");
    const r = launch(b, root, "stop", `.::${dirname(first)}:${b.splBin}:${b.bin}`);
    expect(ran(b)).toEqual(["first|hook stop|unset"]);
    expect(words(r.stderr)).toContain(first);
    expect(words(r.stderr)).not.toContain(join(b.splBin, "spl"));
  });

  it("gives no fix when another user owns a folder that nobody else can write", () => {
    const b = box({ owners: { "box/a": UID + 9 } });
    const root = project(b, "box");
    const start = folder(join(root, "a"));
    const line = expectStopped(b, start);
    expect(words(line)).toContain(start);
    expect(line).toMatch(/another user/);
    expect(line).not.toContain("chmod");
  });

  it("names a folder only when its name holds plain characters", () => {
    const b = box(SHARED);
    const plain = project(b, "with space_1.2+@~=%");
    chmodSync(plain, 0o775);
    expect(expectStopped(b, plain)).toContain(`${plain} `);
    for (const odd of ["be\u001b[2Jch", "be\nch", "be\u00e9ch", "be$ch", "be`ch"]) {
      const root = project(b, odd);
      chmodSync(root, 0o775);
      const line = expectStopped(b, root);
      expect(line).toContain(GENERIC);
      expect(line).not.toMatch(CONTROL);
      expect(line).not.toContain(join(b.base, "be"));
      expect(line).toContain(FIX);
    }
  });

  it("does not print an spl path that holds another character, and still runs it", () => {
    const b = box(SHARED);
    const root = project(b, "plum");
    chmodSync(root, 0o775);
    const odd = join(b.base, "ro\u001b[1mse");
    spl(join(odd, "spl"), b.log, "odd");
    const r = launch(b, root, "stop", `${odd}:${b.bin}`);
    expect(ran(b)).toEqual(["odd|hook stop|unset"]);
    expect(r.stderr).toMatch(/^[^\n]+\n$/);
    expect(r.stderr.trimEnd()).not.toMatch(CONTROL);
    expect(r.stderr).not.toContain(join(b.base, "ro"));
    expect(words(r.stderr)).toContain(root);
  });

  it("writes nothing when no .sprint/ is found, or the project has no spl of its own", () => {
    const b = box(SHARED);
    const away = folder(join(b.base, "away/deep"));
    const bare = folder(join(b.base, "bare"));
    folder(join(bare, ".sprint"));
    for (const start of [away, bare]) {
      for (const event of EVENTS) {
        rmSync(b.log, { force: true });
        const r = launch(b, start, event);
        expect(ran(b)).toEqual([`path|hook ${event}|unset`]);
        expect(r).toEqual({ status: 0, stdout: "answer-path\n", stderr: "" });
      }
    }
  });

  it("gives the same reasons when no spl is on PATH, and fails closed", () => {
    const b = box({ ...SHARED, owners: { cherry: UID + 9 } });
    const shared = project(b, "olive");
    chmodSync(shared, 0o775);
    const r = launch(b, shared, "stop", b.bin);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/failed closed/);
    expect(words(r.stderr)).toContain(shared);
    expect(r.stderr).toContain(FIX);
    const other = launch(b, project(b, "cherry"), "stop", b.bin);
    expect(other.status).toBe(2);
    expect(other.stderr).toMatch(/another user/);
    expect(other.stderr).not.toContain("chmod");
    expect(ran(b)).toEqual([]);
  });
});

describe("S-074 AC4: a folder that could not be checked is not blamed", () => {
  const cases: [string, "id" | "ls", Options][] = [
    ["id is missing", "id", { missing: ["id"] }],
    ["id fails", "id", { replace: { id: "exit 1" } }],
    ["id cannot name the user", "id", { replace: { id: `[ "$1" = -u ] && echo ${UID}` } }],
    ["ls is missing", "ls", { missing: ["ls"] }],
    ["ls fails", "ls", { replace: { ls: "exit 2" } }],
    ["ls answers nothing", "ls", { replace: { ls: "exit 0" } }],
  ];
  for (const [name, tool, options] of cases) {
    it(`names the tool when ${name}, with and without spl on PATH`, () => {
      const b = box(options);
      const root = project(b, "sorrel");
      chmodSync(root, 0o775);
      const line = expectStopped(b, root);
      const closed = launch(b, root, "stop", b.bin);
      expect(closed.status).toBe(2);
      expect(closed.stdout).toBe("");
      expect(closed.stderr).toMatch(/failed closed/);
      for (const text of [line, closed.stderr]) {
        expect(text).toMatch(/could not be checked/);
        expect(words(text)).toContain(tool);
        expect(words(text)).not.toContain(tool === "id" ? "ls" : "id");
        expect(words(text)).toContain(root);
        expect(text).not.toMatch(BLAME);
      }
    });
  }
});

describe("S-074 AC5: the plugin README", () => {
  const readme = readFileSync(README, "utf8");
  const start = readme.indexOf("The launcher looks for `spl`");
  const paragraphs = readme.slice(start, readme.indexOf("The hooks catch mistakes", start));
  const text = paragraphs.replace(/\s+/g, " ");

  it("states the private group rule and when a group counts as shared", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(text).toMatch(/private group/);
    expect(text).toMatch(/getent group/);
    expect(text).toMatch(/getent passwd/);
    expect(text).toMatch(/primary group/);
    expect(text).toMatch(/do not list [^.]*counts as shared/);
  });

  it("states the line, where the pinned CLI shows it, and which folders are checked and named", () => {
    expect(text).toMatch(/one line to stderr/);
    expect(text).toMatch(/debug log/);
    expect(text).toMatch(/transcript/);
    expect(text).toMatch(/2\.1\.331/);
    expect(text).toMatch(/from the session's folder up to the project root/);
    expect(text).toMatch(/plain characters/);
  });

  it("no longer says that every checkout under a umask of 002 needs chmod", () => {
    expect(text).not.toMatch(/needs that command once/);
    expect(text).toContain("chmod -R g-w,o-w <project>");
  });
});
