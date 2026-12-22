// What `spl bench run` records (S-079): the manifest's text before the run lines, and a run's
// output decoded whole.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { withRunLines } from "../../../src/bench/run.js";

describe("withRunLines", () => {
  it("adds no run line when the manifest has no text", () => {
    let lines = 0;
    const manifest = {
      toJSON() {
        throw new RangeError("Invalid string length");
      },
    };
    expect(() => withRunLines(manifest, () => lines++)).toThrow("Invalid string length");
    expect(lines).toBe(0);
  });

  it("adds the run lines once and returns the text with what they set", () => {
    const manifest = { story: "S-001", ledger_run: false };
    let lines = 0;
    const text = withRunLines(manifest, () => {
      lines++;
      manifest.ledger_run = true;
    });
    expect(lines).toBe(1);
    expect(text).toBe('{\n  "story": "S-001",\n  "ledger_run": true\n}\n');
  });
});

describe("a run's output", () => {
  const scratch = mkdtempSync(join(tmpdir(), "spl-run-records-"));
  afterAll(() => {
    spawnSync("chmod", ["-R", "u+rwX", scratch]); // prepare makes the governance read-only
    rmSync(scratch, { recursive: true, force: true });
  });

  it("keeps a character that falls across two chunks", { timeout: 60_000 }, () => {
    const claude = join(scratch, "claude");
    // "\u20ac" is e2 82 ac: the stub writes its first byte, waits, and writes the rest.
    writeFileSync(
      claude,
      `#!/bin/sh
[ "$1" = --version ] && { echo "9.9.9 (Claude Code)"; exit 0; }
printf '{"type":"result","result":"a\\342'; sleep 0.3; printf '\\202\\254b"}'
`,
    );
    chmodSync(claude, 0o755);
    const bench = resolve("tests/fixtures/locked/S-028/sprint");
    const dir = join(scratch, "replica");
    const spl = (...args: string[]) => {
      const env = { ...process.env, SPL_BENCH_MODEL: "model-a" };
      const all = [resolve("dist/cli.js"), "bench", ...args, "--claude", claude];
      const r = spawnSync(process.execPath, all, { env, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    };
    spl("prepare", bench, "--condition", "baseline", "--replica", "1", "--out", dir);
    spl("run", dir, "--benchmark", bench);
    const text = readFileSync(join(dir, "runs", "S-001", "result.json"), "utf8");
    expect(text).toBe('{"type":"result","result":"a\u20acb"}');
  });
});
