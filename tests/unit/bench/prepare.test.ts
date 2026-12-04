// Hardening of `spl bench prepare` beyond S-027's acceptance tests: the setup's environment, and
// the workspace's .git and .sprint/ belonging to the harness. Runs the built CLI, offline.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const FIXTURES = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const scratch = mkdtempSync(join(tmpdir(), "spl-prepare-unit-"));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

const stubs = join(scratch, "bin");
mkdirSync(stubs);
writeFileSync(join(stubs, "claude"), "#!/bin/sh\necho '1.2.3 (Claude Code)'\n");
chmodSync(join(stubs, "claude"), 0o755);

let n = 0;
/** Prepares the ledger fixture with its setup replaced. */
function prepare(setup: string, condition = "full", env: Record<string, string> = {}) {
  const root = join(scratch, `case-${n++}`);
  mkdirSync(root);
  cpSync(join(FIXTURES, "repo.bundle"), join(root, "repo.bundle"));
  cpSync(join(FIXTURES, "ledger"), join(root, "ledger"), { recursive: true });
  const yaml = join(root, "ledger/benchmark.yaml");
  writeFileSync(yaml, readFileSync(yaml, "utf8").replace("setup: sh setup.sh", `setup: ${setup}`));
  const out = join(root, "out");
  const r = spawnSync(
    process.execPath,
    [
      CLI,
      "bench",
      "prepare",
      join(root, "ledger"),
      "--condition",
      condition,
      "--replica",
      "1",
      "--out",
      out,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        PATH: `${stubs}:${process.env.PATH}`,
        ...env,
      },
    },
  );
  return { code: r.status, out, text: `${r.stdout}${r.stderr}` };
}

describe("spl bench prepare", () => {
  it("runs the setup without the host's other environment variables", () => {
    const r = prepare(`printf '%s' "\${SPL_PROBE_TOKEN:-unset}" > seen.tmp`, "full", {
      SPL_PROBE_TOKEN: "secret",
    });
    expect(r.code, r.text).toBe(0);
    expect(readFileSync(join(r.out, "deps/seen.tmp"), "utf8")).toBe("unset");
  });

  it("refuses a setup that makes .sprint or .git in the workspace, in any condition", () => {
    for (const [setup, condition] of [
      ["mkdir .sprint", "baseline"],
      ["mkdir .sprint", "full"],
      ["ln -s /tmp .sprint", "no-gates"],
      ["ln -s /nonexistent .git", "full"],
      ["mkdir .git", "baseline"],
    ]) {
      const r = prepare(setup as string, condition);
      expect(r.code, `${setup}: ${r.text}`).toBe(1);
      expect(r.text).toMatch(/made \.(git|sprint) in the workspace/);
      expect(existsSync(r.out), setup).toBe(false);
    }
  });
});
