import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const USER_LINE = "maple:x:4300:9801::/home/maple:/bin/sh";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/**
 * Runs the launcher from a folder two levels below a project, where `ls` reports every folder as
 * the user's and writable by group 9801, and the project's root by `rootGid`. `users` is the body
 * of the user lookup.
 */
function run(users: string, rootGid = 9801): { ran: string; lookups: number } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-hook-")));
  dirs.push(base);
  const bin = join(base, "bin");
  const root = join(base, "project");
  const start = join(root, "a/b");
  mkdirSync(start, { recursive: true });
  mkdirSync(join(root, ".sprint"));
  script(join(bin, "id"), "case $1 in -u) echo 4300 ;; *) echo maple ;; esac");
  script(
    join(bin, "ls"),
    `for last in "$@"; do :; done
case $last in '${root}') gid=${rootGid} ;; *) gid=9801 ;; esac
[ -d "$last" ] && type=d || type=-
echo "$type"rwxrwxr-x "2 4300 $gid 0 Jan 1 00:00 x"`,
  );
  script(
    join(bin, "getent"),
    `echo "$*" >> '${base}/lookups'
case $1 in group) echo 'maple:x:9801:' ;; *) ${users} ;; esac`,
  );
  script(join(root, "node_modules/.bin/spl"), "echo own");
  script(join(bin, "spl"), "echo path");
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: start,
    env: { PATH: bin, CLAUDE_PROJECT_DIR: start },
    input: "{}",
    encoding: "utf8",
  });
  const lookups = readFileSync(join(base, "lookups"), "utf8").trimEnd().split("\n").length;
  return { ran: r.stdout.trimEnd(), lookups };
}

describe("spl-hook.sh: the private group", () => {
  it("looks a group up once for all the folders of a walk", () => {
    // The folders and files all have one group. Three getent calls: the group's entry, the group list and the user list.
    expect(run(`echo '${USER_LINE}'`)).toEqual({ ran: "own", lookups: 3 });
  });

  it("looks up each other group of the walk", () => {
    // The root's group: the entry that getent gives has another id, and the lists do not hold it.
    expect(run(`echo '${USER_LINE}'`, 9802)).toEqual({ ran: "path", lookups: 6 });
  });

  it("takes an entry with the user's name and another id for another user", () => {
    const other = "maple:x:4301:9801::/:/bin/sh";
    expect(run(`echo '${other}'`).ran).toBe("path");
    expect(run(`echo '${USER_LINE}'; echo '${other}'`).ran).toBe("path");
  });

  it("does not take a list for full when an error ends up on an entry's line", () => {
    const error = "printf 'error writing passwd entry: Invalid argument\\n' >&2";
    const next = "echo 'birch:x:7001:7001::/:/bin/sh'";
    expect(run(`printf '%s' '${USER_LINE}'; ${error}; echo; ${next}`).ran).toBe("path");
    expect(run(`printf '%s' '${USER_LINE}'; echo; ${next}`).ran).toBe("own");
  });
});
