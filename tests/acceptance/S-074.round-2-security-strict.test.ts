import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-074 AC2, AC5: a lookup in which `getent` reports an error is a lookup that failed, wherever in
// the output the error's text ends up: before, between or after the entries, or on the line of any
// of them, the last one included. The walk stops, as for any shared group.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const SYSTEM_BINS = ["/usr/bin", "/bin", "/usr/local/bin"];
const USER = "maple";
const PLACES = ["first", "inside", "between", "last entry's line", "last"] as const;
type Place = (typeof PLACES)[number] | "none";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/** Shell commands that print two entries, with the error's text at `place`. */
function lookup(first: string, second: string, place: Place): string {
  const error = (at: Place) =>
    at === place ? "echo 'error writing entry: Invalid argument' >&2" : ":";
  const cut = first.length - 3;
  return [
    error("first"),
    `printf '%s' '${first.slice(0, cut)}'`,
    error("inside"),
    `printf '%s\\n' '${first.slice(cut)}'`,
    error("between"),
    `printf '%s' '${second}'`,
    error("last entry's line"),
    "echo",
    error("last"),
  ].join("; ");
}

/**
 * Runs a project that its private group can write; one of the two lists reports an error. With
 * `foreign`, `ls` reports that another user owns the project's root, not the folder below it.
 */
function run(list: "group" | "user", place: Place, foreign = false) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s074-strict-")));
  dirs.push(base);
  chmodSync(base, 0o755);
  const root = join(base, "alder");
  mkdirSync(join(root, ".sprint"), { recursive: true, mode: 0o755 });
  chmodSync(join(root, ".sprint"), 0o755);
  chmodSync(root, 0o775);
  const { uid, gid } = statSync(root);
  const bin = join(base, "bin");
  mkdirSync(bin, { mode: 0o755 });
  const ls = SYSTEM_BINS.map((d) => join(d, "ls")).find((p) => existsSync(p));
  if (!ls) throw new Error("no ls on this machine");
  if (foreign) {
    script(
      join(bin, "ls"),
      `for last in "$@"; do :; done
case $last in '${root}') owner=${uid + 9} ;; *) owner=${uid} ;; esac
echo "drwxrwxr-x 2 $owner ${gid} 0 Jan 1 00:00 x"`,
    );
  } else symlinkSync(ls, join(bin, "ls"));
  script(join(bin, "id"), `case $1 in -u) echo ${uid} ;; -un) echo ${USER} ;; *) exit 1 ;; esac`);
  const groups = lookup(`${USER}:x:${gid}:`, "team:x:7001:", list === "group" ? place : "none");
  const users = lookup(
    `${USER}:x:${uid}:${gid}::/:/x`,
    "birch:x:7001:7001::/:/x",
    list === "user" ? place : "none",
  );
  script(
    join(bin, "getent"),
    `case "$1 $#" in
  'group 1') ${groups} ;;
  'group 2') echo '${USER}:x:${gid}:' ;;
  'passwd 1') ${users} ;;
  *) exit 1 ;;
esac
exit 0`,
  );
  const answer = (name: string) => `echo "${name} \${SPRINTLOOP_PROJECT_ROOT-unset}"`;
  script(join(root, "node_modules/.bin/spl"), answer("own"));
  script(join(bin, "spl"), answer("path"));
  const start = foreign ? join(root, "a") : root;
  mkdirSync(start, { recursive: true, mode: 0o755 });
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: start,
    env: { PATH: bin, HOME: base, CLAUDE_PROJECT_DIR: start },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  return { root, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("S-074 AC2: where the text of getent's error ends up", () => {
  it("runs the project's own spl when neither list reports one", () => {
    const r = run("user", "none");
    expect(r.stdout, r.stderr).toBe(`own ${r.root}\n`);
    expect(r.stderr).toBe("");
  });

  for (const list of ["group", "user"] as const) {
    for (const place of PLACES) {
      it(`stops the walk for the ${list} list, with the text at: ${place}`, () => {
        const r = run(list, place);
        expect(r.status).toBe(0);
        expect(r.stdout).toBe("path unset\n");
        expect(r.stderr).toMatch(/^[^\n]+\n$/);
        expect(r.stderr).toContain(r.root);
      });
    }
  }
});

describe("S-074 AC2: a group that an earlier folder of the walk passed with", () => {
  it("does not pass a folder that another user owns", () => {
    const r = run("user", "none", true);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("path unset\n");
    expect(r.stderr).toMatch(/another user/);
  });
});
