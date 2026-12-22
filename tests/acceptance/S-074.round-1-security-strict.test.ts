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

// S-074 AC2, AC5: a lookup in which `getent` reports an error on stderr is a lookup that failed,
// and its list is not a full one, also when `getent` exits 0: it does so for an entry that it
// cannot write, which it leaves out of its answer. The walk stops, as for any shared group.

const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const SYSTEM_BINS = ["/usr/bin", "/bin", "/usr/local/bin"];
const USER = "maple";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/** Runs a project that its private group can write; `getent` reports an error for one lookup. */
function run(failing: "group list" | "group entry" | "user list" | "none") {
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
  symlinkSync(ls, join(bin, "ls"));
  script(join(bin, "id"), `case $1 in -u) echo ${uid} ;; -un) echo ${USER} ;; *) exit 1 ;; esac`);
  const report = (kind: string, name: string) =>
    kind === failing ? `echo 'error writing ${name} entry: Invalid argument' >&2` : ":";
  script(
    join(bin, "getent"),
    `case "$1 $#" in
  'group 1') echo '${USER}:x:${gid}:'; ${report("group list", "group")} ;;
  'group 2') echo '${USER}:x:${gid}:'; ${report("group entry", "group")} ;;
  'passwd 1') echo '${USER}:x:${uid}:${gid}::/:/x'; ${report("user list", "passwd")} ;;
  *) exit 1 ;;
esac
exit 0`,
  );
  const answer = (name: string) => `echo "${name} \${SPRINTLOOP_PROJECT_ROOT-unset}"`;
  script(join(root, "node_modules/.bin/spl"), answer("own"));
  script(join(bin, "spl"), answer("path"));
  const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
    cwd: root,
    env: { PATH: bin, HOME: base, CLAUDE_PROJECT_DIR: root },
    input: "{}",
    encoding: "utf8",
    timeout: 20_000,
  });
  return { root, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("S-074 AC2: a lookup in which getent reports an error", () => {
  it("runs the project's own spl when no lookup reports one", () => {
    const r = run("none");
    expect(r.stdout, r.stderr).toBe(`own ${r.root}\n`);
    expect(r.stderr).toBe("");
  });

  for (const failing of ["group list", "group entry", "user list"] as const) {
    it(`stops the walk when it is the ${failing}, whatever the exit code`, () => {
      const r = run(failing);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("path unset\n");
      expect(r.stderr).toMatch(/^[^\n]+\n$/);
      expect(r.stderr).toContain(r.root);
    });
  }
});
