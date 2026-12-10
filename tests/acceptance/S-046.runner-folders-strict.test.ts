// Strict acceptance test for S-046 AC2 (ADR 0008), added by the security review of PR #179,
// round 1. The locked tests check the base's read-only mount from the mount log, but the runner's
// `_actions` and `_temp` folders only by the script's text, which its comments alone satisfy: a
// script that never makes them read-only passed. This test lays the folders out as GitHub's runner
// does (<work>/<repo>/<repo>/head, <work>/_actions, <work>/_temp/<report>) and reads the mount
// log of the same kind of PATH stubs as the locked tests: before the drop of privileges, `_actions`
// and `_temp` (and the runner's file-command folder in it) end up under a read-only mount, while
// the report folder stays writable. Any mount layout that achieves this passes, for instance a
// read-only `/` with the head and the report folder bound again read-write.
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
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("action/isolate-locked-tests.sh");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

function write(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    chmodSync(full, 0o755);
  }
}

const LOGGER = (name: string, log: string) =>
  `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> ${JSON.stringify(log)}\n`;

/**
 * The script mounts a private tmpfs on /tmp, so the runner's folders cannot sit below it (on
 * GitHub they are under /home/runner/work): use /var/tmp where it exists.
 */
function parent(): string {
  try {
    const dir = mkdtempSync("/var/tmp/spl-s046-strict-");
    return realpathSync(dir);
  } catch {
    return realpathSync(mkdtempSync(join(tmpdir(), "spl-s046-strict-")));
  }
}

function run() {
  const dir = parent();
  dirs.push(dir);
  const work = join(dir, "work");
  const head = join(work, "repo", "repo", "head");
  const base = join(work, "repo", "repo", "base");
  const actions = join(work, "_actions");
  const temp = join(work, "_temp");
  const commands = join(temp, "_runner_file_commands");
  const report = join(temp, "spl-report");
  for (const d of [head, actions, commands, report]) mkdirSync(d, { recursive: true });
  const log = join(dir, "log");
  writeFileSync(log, "");
  write(base, {
    "node_modules/.bin/vitest": `${LOGGER("base-vitest", log)}exit 0\n`,
  });
  const bin = join(dir, "bin");
  write(bin, {
    id: `${LOGGER("id", log)}case "$1" in -u|-g) echo 0;; *) echo uid=0;; esac\n`,
    ip: LOGGER("ip", log),
    mount: LOGGER("mount", log),
    npm: LOGGER("npm", log),
    unshare: `${LOGGER("unshare", log)}while [ "$#" -gt 0 ]; do case "$1" in -*) shift;; *) break;; esac; done\nexec "$@"\n`,
    setpriv: `${LOGGER("setpriv", log)}while [ "$#" -gt 0 ]; do if [ "$1" = -- ]; then shift; break; fi; shift; done\nexec "$@"\n`,
  });
  const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  const r = spawnSync("sh", [SCRIPT, "1001", "1002", head, base, report, path, join(dir, "home")], {
    encoding: "utf8",
    env: { PATH: path },
    timeout: 60_000,
  });
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, lines, actions, temp, commands, report };
}

/**
 * Whether `path` is read-only after the mounts logged before the drop of privileges: the last
 * mount whose target is `path` or one of its folders decides. A remount with `ro` makes it
 * read-only; a remount with `rw`, a new bind or a new tmpfs there makes it writable again.
 */
function readOnlyAtDrop(lines: string[], path: string): boolean {
  const drop = lines.findIndex((l) => /^setpriv\b/.test(l));
  let ro = false;
  for (const line of lines.slice(0, drop < 0 ? lines.length : drop)) {
    if (!/^mount\s/.test(line)) continue;
    const words = line.split(/\s+/);
    const target = words[words.length - 1] ?? "";
    const covers = path === target || path.startsWith(target === "/" ? "/" : `${target}/`);
    if (!covers) continue;
    const opts = words.filter((_w, i) => words[i - 1] === "-o").join(",");
    if (/(^|,)remount(,|$)/.test(opts) && /(^|,)ro(,|$)/.test(opts)) ro = true;
    else ro = false;
  }
  return ro;
}

describe("S-046 AC2 (strict): the runner's _actions and _temp folders cannot be written", () => {
  it("makes _actions, _temp and the runner's file commands read-only before the drop, and keeps the report folder writable", () => {
    const r = run();
    expect(r.code, r.out).toBe(0);
    const shown = r.lines.join("\n");
    expect(
      r.lines.findIndex((l) => /^setpriv\b/.test(l)),
      shown,
    ).toBeGreaterThan(0);
    expect(readOnlyAtDrop(r.lines, r.actions), shown).toBe(true);
    expect(readOnlyAtDrop(r.lines, join(r.actions, "actions/upload-artifact")), shown).toBe(true);
    expect(readOnlyAtDrop(r.lines, r.temp), shown).toBe(true);
    expect(readOnlyAtDrop(r.lines, r.commands), shown).toBe(true);
    expect(readOnlyAtDrop(r.lines, r.report), shown).toBe(false);
  });
});
