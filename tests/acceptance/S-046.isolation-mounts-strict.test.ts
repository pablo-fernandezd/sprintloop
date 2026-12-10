// Strict tests for S-046 AC2 (ADR 0008): the runner's _actions and _temp folders are made
// read-only before the drop, and /tmp is a private tmpfs. Runs the script with logging stubs.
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
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("action/isolate-locked-tests.sh");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function run(): { log: string[]; work: string; report: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046-strict-")));
  dirs.push(dir);
  const work = join(dir, "work");
  const head = join(work, "repo", "repo", "head");
  const base = join(work, "repo", "repo", "base");
  const report = join(work, "_temp", "spl-report");
  for (const d of [head, base, report, join(work, "_actions")]) mkdirSync(d, { recursive: true });
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  mkdirSync(bin);
  writeFileSync(log, "");
  const logger = (n: string) => `#!/bin/sh\nprintf '%s\\n' "${n} $*" >> ${JSON.stringify(log)}\n`;
  const files: Record<string, string> = {
    id: `${logger("id")}echo 0\n`,
    ip: logger("ip"),
    mount: logger("mount"),
    npm: logger("npm"),
    unshare: `${logger("unshare")}while [ "$#" -gt 0 ]; do case "$1" in -*) shift;; *) break;; esac; done\nexec "$@"\n`,
    setpriv: `${logger("setpriv")}while [ "$#" -gt 0 ]; do if [ "$1" = -- ]; then shift; break; fi; shift; done\nexec "$@"\n`,
  };
  for (const [n, t] of Object.entries(files)) {
    writeFileSync(join(bin, n), t);
    chmodSync(join(bin, n), 0o755);
  }
  mkdirSync(join(base, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(base, "node_modules/.bin/vitest"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(base, "node_modules/.bin/vitest"), 0o755);
  const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  const r = spawnSync("sh", [SCRIPT, "1001", "1002", head, base, report, path, join(dir, "home")], {
    encoding: "utf8",
    env: { PATH: path },
    timeout: 60_000,
  });
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  return { log: readFileSync(log, "utf8").split("\n").filter(Boolean), work, report };
}

describe("S-046 AC2 (strict): what the mount namespace protects", () => {
  it("makes the runner's _actions and _temp folders read-only before the drop", () => {
    const { log, work } = run();
    const drop = log.findIndex((l) => l.startsWith("setpriv"));
    expect(drop).toBeGreaterThan(-1);
    for (const folder of ["_actions", "_temp"]) {
      const target = join(work, folder);
      const i = log.findIndex(
        (l) =>
          /^mount\b/.test(l) &&
          /\bremount\b/.test(l) &&
          /\bro\b/.test(l) &&
          l.endsWith(` ${target}`),
      );
      expect(i, `${folder}\n${log.join("\n")}`).toBeGreaterThan(-1);
      expect(i, folder).toBeLessThan(drop);
    }
  });

  it("gives the head a private tmpfs on /tmp before the drop", () => {
    const { log } = run();
    const drop = log.findIndex((l) => l.startsWith("setpriv"));
    const i = log.findIndex((l) => /^mount\b/.test(l) && /tmpfs/.test(l) && l.endsWith(" /tmp"));
    expect(i, log.join("\n")).toBeGreaterThan(-1);
    expect(i).toBeLessThan(drop);
  });
});
