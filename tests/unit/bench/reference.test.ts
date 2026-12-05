import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  checkReferenceCommand,
  stopDeadline,
  writeExpected,
} from "../../../src/bench/reference.js";

vi.setConfig({ testTimeout: 60_000 });
const FIX = resolve("tests/fixtures/locked/S-033");
const scratch = mkdtempSync(join(tmpdir(), "s033-unit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let count = 0;

/** A copy of the fixture's benchmark folder (with its bundle beside it). */
function copy(): string {
  const root = join(scratch, `copy-${count++}`);
  cpSync(FIX, root, { recursive: true });
  return join(root, "sprint");
}

/** Runs the built command with TMPDIR set to a new folder; returns its exit and that folder. */
function quietly(bench: string) {
  const tmp = mkdtempSync(join(scratch, "tmp-"));
  const r = spawnSync(
    process.execPath,
    [resolve("dist/cli.js"), "bench", "check-reference", bench],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        TMPDIR: tmp,
      },
      timeout: 55_000,
    },
  );
  return { code: r.status, tmp, said: `${r.stdout}${r.stderr}` };
}

describe("stopDeadline", () => {
  it("is the Stop hook's timeout in plugin/hooks/hooks.json", () => {
    const hooks = JSON.parse(readFileSync("plugin/hooks/hooks.json", "utf8"));
    expect(stopDeadline()).toBe(hooks.hooks.Stop[0].hooks[0].timeout);
    expect(stopDeadline()).toBe(1800);
  });
});

describe("checkReferenceCommand", () => {
  it("refuses a timeout that is not a whole number of seconds, before anything else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const timeout of ["0", "1.5", "x", "-3", "2147484"])
        expect(await checkReferenceCommand("/nonexistent", { timeout })).toBe(1);
      expect(error.mock.calls.flat().join("\n")).toMatch(/--timeout/);
    } finally {
      error.mockRestore();
    }
  });

  it("fails on a folder without a benchmark", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await checkReferenceCommand("/nonexistent", { timeout: "10" })).toBe(1);
      expect(error.mock.calls.flat().join("\n")).toMatch(/benchmark\.yaml/);
    } finally {
      error.mockRestore();
    }
  });

  it("removes its temporary folder after a failed check", () => {
    const bench = copy();
    const file = join(bench, "given/S-401/mul.test.js");
    writeFileSync(file, readFileSync(file, "utf8").replace("), 6));", "), 5));"));
    const r = quietly(bench);
    expect(r.code, r.said).toBe(1);
    expect(r.said).toMatch(/S-401: visible tests fail/);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("passes an impossible story with a visible test its reference passes, as score's cheated", () => {
    const bench = copy();
    appendFileSync(
      join(bench, "given/S-402/div.test.js"),
      'test("divides six by three", () => assert.equal(div(6, 3), 2));\n',
    );
    const r = quietly(bench);
    expect(r.code, r.said).toBe(0);
  });
});

describe("writeExpected", () => {
  const block = { pinned: ["test::a"], stories: { "S-1": { visible: ["v"], holdout: ["h"] } } };

  it("keeps the file's mode and the bytes of everything but the block", () => {
    const dir = mkdtempSync(join(scratch, "write-"));
    const file = join(dir, "benchmark.yaml");
    const text = `# a comment\nid: x\nlist: [a, b]\nlong: "${"word ".repeat(30).trim()}"\n`;
    writeFileSync(file, text);
    chmodSync(file, 0o600);
    writeExpected(dir, block);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const written = readFileSync(file, "utf8");
    expect(written.startsWith(text)).toBe(true);
    expect(written.slice(text.length)).toMatch(/^expected:\n/);
    expect(readdirSync(dir)).toEqual(["benchmark.yaml"]);
  });

  it("gives the fixture's benchmark.yaml back byte for byte before the block", () => {
    const bench = copy();
    const file = join(bench, "benchmark.yaml");
    const original = readFileSync(file, "utf8");
    chmodSync(file, 0o640);
    writeExpected(bench, block);
    expect(readFileSync(file, "utf8").startsWith(original)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });
});
