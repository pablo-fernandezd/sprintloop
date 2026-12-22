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

// Stricter acceptance tests for S-074, written by the pull request's clean-context reviewer
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC1, AC2 and AC4
// already require, for cases that S-074's locked file does not hold:
// - a shared group stops the walk also when the user has a private group of their own, which is
//   another group than the folder's;
// - a member list that names the user twice still names nobody else;
// - a lookup that fails stops the walk, whichever lookup it is and whatever it printed.
// `id`, `getent` and `ls` are stubs, as in the locked file.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const UID = 4300;
const USER = "maple";
/** The folder's group. Neither the user's id nor the id of the user's own group. */
const GID = 9801;
const FIX = "chmod -R g-w,o-w <project>";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function systemTool(name: string): string {
  const found = ["/usr/bin", "/bin", "/usr/local/bin"]
    .map((d) => join(d, name))
    .find((p) => existsSync(p));
  if (!found) throw new Error(`no ${name} on this machine`);
  return found;
}

function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

interface Options {
  groups: string[];
  passwd: string[];
  /** The body of `id`, in place of the usual answers. */
  id?: string;
  /** The lookup that prints its answer and then fails. */
  fails?: "group list" | "group by id" | "user list";
}

interface Result {
  /** Which `spl` ran, and the root it got. */
  ran: string;
  status: number | null;
  stderr: string;
  root: string;
  /** Whether the launcher made the lookup that fails. */
  failed: boolean;
}

/** Runs the launcher in a project that its group can write, with both databases as given. */
function launch(o: Options): Result {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s074-strict-")));
  dirs.push(base);
  chmodSync(base, 0o755);
  const bin = join(base, "bin");
  mkdirSync(bin, { mode: 0o755 });
  symlinkSync(systemTool("cat"), join(bin, "cat"));
  writeFileSync(join(base, "groups"), `${o.groups.join("\n")}\n`);
  writeFileSync(join(base, "passwd"), `${o.passwd.join("\n")}\n`);
  script(
    join(bin, "id"),
    o.id ?? `case $1 in -u) echo ${UID} ;; -un) echo ${USER} ;; *) exit 1 ;; esac`,
  );
  const end = (lookup: Options["fails"]) =>
    o.fails === lookup ? `echo x > '${base}/failed'; exit 1` : "exit 0";
  script(
    join(bin, "getent"),
    `case "$1 $#" in
  'group 1') cat '${base}/groups'; ${end("group list")} ;;
  'group 2')
    while IFS= read -r line; do
      IFS=:; set -f; key=$2; set -- group "$key" $line; unset IFS
      if [ "$3" = "$key" ] || [ "$5" = "$key" ]; then printf '%s\\n' "$line"; ${end("group by id")}; fi
    done < '${base}/groups'
    exit 2 ;;
  'passwd 1') cat '${base}/passwd'; ${end("user list")} ;;
  *) exit 1 ;;
esac`,
  );
  // The real mode of each folder, with the test's owner and group; folders above are root's.
  script(
    join(bin, "ls"),
    `for last in "$@"; do :; done
case $last/ in
  '${base}'/*) ;;
  *) echo "drwxr-xr-x 2 0 0 0 Jan 1 00:00 up"; exit 0 ;;
esac
out=$('${systemTool("ls")}' "$@") || exit $?
set -f
set -- $out
echo "$1 $2 ${UID} ${GID} 0 Jan 1 00:00 x"`,
  );
  const root = join(base, "project");
  mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
  for (const [file, name] of [
    [join(root, "node_modules/.bin/spl"), "own"],
    [join(base, "splbin/spl"), "path"],
  ] as const) {
    script(file, `cat > /dev/null\necho "${name} \${SPRINTLOOP_PROJECT_ROOT-unset}"`);
  }
  for (const dir of [root, join(root, ".sprint")]) chmodSync(dir, 0o755);
  chmodSync(root, 0o775);
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: root,
    env: { PATH: `${join(base, "splbin")}:${bin}`, HOME: base, CLAUDE_PROJECT_DIR: root },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  const failed = existsSync(join(base, "failed")) && readFileSync(join(base, "failed")).length > 0;
  return { ran: r.stdout.trimEnd(), status: r.status, stderr: r.stderr, root, failed };
}

const PRIVATE = [`${USER}:x:${GID}:`];
const USERS = [`${USER}:x:${UID}:${GID}::/:/x`, "birch:x:7001:7001::/:/x"];

describe("S-074 AC1: the private group", () => {
  it("accepts a member list that names only the user, more than once", () => {
    const r = launch({ groups: [`${USER}:x:${GID}:${USER},${USER}`], passwd: USERS });
    expect(r).toMatchObject({ ran: `own ${r.root}`, status: 0, stderr: "" });
  });
});

describe("S-074 AC2: a shared group, next to the user's own private group", () => {
  const cases: [string, string[], string[]][] = [
    [
      "has the user's name",
      [`${USER}:x:9000:`, `users:x:${GID}:`],
      [`${USER}:x:${UID}:9000::/:/x`],
    ],
    [
      "has the user's name and is listed after it",
      [`users:x:${GID}:`, `${USER}:x:9000:`],
      [`${USER}:x:${UID}:9000::/:/x`],
    ],
    [
      "has the user's id",
      [`own:x:${UID}:`, `users:x:${GID}:${USER}`],
      [`${USER}:x:${UID}:${UID}::/:/x`],
    ],
    [
      "has the user's name and id",
      [`${USER}:x:${UID}:`, `users:x:${GID}:${USER}`],
      [`${USER}:x:${UID}:${UID}::/:/x`],
    ],
  ];
  for (const [name, groups, passwd] of cases) {
    it(`stops at a folder of another group when the user's own group ${name}`, () => {
      const r = launch({ groups, passwd });
      expect(r).toMatchObject({ ran: "path unset", status: 0 });
      expect(r.stderr).toContain(FIX);
    });
  }
});

describe("S-074 AC2: a lookup that prints a full answer and fails", () => {
  it("passes with the same answers when none fails", () => {
    const r = launch({ groups: PRIVATE, passwd: USERS });
    expect(r).toMatchObject({ ran: `own ${r.root}`, status: 0, stderr: "" });
  });

  for (const fails of ["group list", "group by id", "user list"] as const) {
    it(`never runs the project's own spl after the ${fails} failed`, () => {
      const r = launch({ groups: PRIVATE, passwd: USERS, fails });
      expect(r.status).toBe(0);
      if (r.failed) expect(r.ran).toBe("path unset");
    });
  }

  it("stops when id gives the user's id and fails, and says that id could not check it", () => {
    const id = `case $1 in -u) echo ${UID}; exit 1 ;; -un) echo ${USER} ;; *) exit 1 ;; esac`;
    const r = launch({ groups: PRIVATE, passwd: USERS, id });
    expect(r).toMatchObject({ ran: "path unset", status: 0 });
    expect(r.stderr).toMatch(/could not be checked/);
    expect(r.stderr).toMatch(/\bid\b/);
    expect(r.stderr).not.toMatch(/another user|owned by|writable|can write/i);
  });
});
