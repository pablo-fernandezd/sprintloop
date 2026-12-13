// Stricter acceptance tests for S-059, written by the pull request's clean-context reviewer
// (round 1) under docs/adr/0008-reviewers-may-strengthen-the-oracle.md. They assert only what AC2
// already requires: every git below 2.41 fails the build's check with a message that names the
// version found and 2.41. The locked file samples 2.40 only as 2.40.0 and 2.40.0.windows.1, so a
// check that refuses those two and passes every later 2.40 patch (2.40.1 to 2.40.4 are real git
// releases without the global --attr-source) went through it.
//
// Nothing builds an image: the check runs with a stub `git` that is the only git on PATH, and as
// root it runs as uid 1001.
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
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = resolve("bench/container/check-git.sh");
const ROOT = process.getuid?.() === 0;
const AS_1001 = [
  "/usr/bin/setpriv",
  "--reuid=1001",
  "--regid=1001",
  "--clear-groups",
  "--inh-caps=-all",
];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s059-strict-")));
chmodSync(scratch, 0o755);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let n = 0;
/** Runs the check with a stub `git` as the only git on PATH; the stub prints `out`. */
function check(out: string) {
  n += 1;
  const dir = join(scratch, `case-${n}`);
  const bin = join(dir, "bin");
  const tools = join(dir, "tools");
  mkdirSync(bin, { recursive: true });
  mkdirSync(tools, { recursive: true });
  for (const t of ["sed", "grep", "awk", "cut", "tr", "head", "cat", "expr"]) {
    for (const d of ["/usr/bin", "/bin"]) {
      if (existsSync(join(d, t))) {
        symlinkSync(join(d, t), join(tools, t));
        break;
      }
    }
  }
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' '${out}'\n`);
  chmodSync(join(bin, "git"), 0o755);
  chmodSync(dir, 0o755);
  const argv = [...(ROOT ? AS_1001 : []), "/bin/sh", SCRIPT];
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${bin}:${tools}`, HOME: dir, LANG: "C" },
    timeout: 20_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("S-059 AC2 (strict): every git below 2.41 fails, 2.40 patches and vendor builds included", () => {
  for (const v of ["2.40.1", "2.40.4", "2.40.4.windows.1", "2.40", "2.39.5 (Apple Git-154)"]) {
    it(`fails on git version ${v}, naming it and 2.41`, () => {
      const r = check(`git version ${v}`);
      expect(r.status, r.out).not.toBe(0);
      expect(r.status).not.toBeNull();
      expect(r.out).toContain(v);
      expect(r.out).toContain("2.41");
    });
  }
});
