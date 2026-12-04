import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { clear, put, runCommand } from "../../../src/bench/checkout.js";

const scratch = mkdtempSync(join(tmpdir(), "s029-unit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
function fresh() {
  const root = join(scratch, `t${n++}`);
  const outside = join(scratch, `o${n}`);
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "keep\n");
  return { root, outside };
}

describe("put", () => {
  it("creates the folders and writes the file", () => {
    const { root } = fresh();
    put(root, "a/b/c.txt", Buffer.from("x"));
    expect(readFileSync(join(root, "a/b/c.txt"), "utf8")).toBe("x");
  });

  it("replaces a symlinked folder, a symlinked file and a file in the way, never following", () => {
    const { root, outside } = fresh();
    symlinkSync(outside, join(root, "dir"));
    symlinkSync(join(outside, "keep.txt"), join(root, "file.txt"));
    writeFileSync(join(root, "plain"), "in the way");
    put(root, "dir/x.txt", Buffer.from("1"));
    put(root, "file.txt", Buffer.from("2"));
    put(root, "plain/y.txt", Buffer.from("3"));
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(lstatSync(join(root, "dir")).isDirectory()).toBe(true);
    expect(lstatSync(join(root, "file.txt")).isFile()).toBe(true);
    expect(readFileSync(join(root, "plain/y.txt"), "utf8")).toBe("3");
  });
});

describe("clear", () => {
  it("removes a folder or file, and only the symlink when one is on the way", () => {
    const { root, outside } = fresh();
    mkdirSync(join(root, "real/sub"), { recursive: true });
    writeFileSync(join(root, "real/sub/f"), "");
    symlinkSync(outside, join(root, "link"));
    clear(root, "real/sub");
    clear(root, "link/keep.txt");
    clear(root, "missing/x");
    expect(readdirSync(join(root, "real"))).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(["real"]);
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
  });
});

describe("runCommand", () => {
  it("quotes the files and the report, and runs in the folder", async () => {
    const { root } = fresh();
    const report = join(root, "it's a report.xml");
    const ok = await runCommand(
      'printf "%s|" {files} > {report}; pwd >> {report}',
      ["a b.js", "c'd.js"],
      report,
      root,
      10_000,
    );
    expect(ok).toBe(true);
    expect(readFileSync(report, "utf8")).toBe(`a b.js|c'd.js|${root}\n`);
  });

  it("says a command that is not found or not executable cannot start", async () => {
    const { root } = fresh();
    expect(await runCommand("/nonexistent/x {report}", [], "r", root, 10_000)).toBe(false);
    writeFileSync(join(root, "script"), "#!/bin/sh\n", { mode: 0o644 });
    expect(await runCommand("./script {report}", [], "r", root, 10_000)).toBe(false);
    expect(await runCommand("exit 3", [], "r", root, 10_000)).toBe(true);
  });

  it("passes only PATH, HOME, LANG and TMPDIR to the command", async () => {
    const { root } = fresh();
    process.env.SPL_SECRET_FOR_TEST = "secret";
    try {
      await runCommand("env > {report}", [], join(root, "env"), root, 10_000);
    } finally {
      delete process.env.SPL_SECRET_FOR_TEST;
    }
    const names = readFileSync(join(root, "env"), "utf8")
      .split("\n")
      .map((l) => l.split("=")[0])
      .filter((k) => k && !["PWD", "SHLVL", "_", "OLDPWD"].includes(k));
    expect(names.every((k) => ["PATH", "HOME", "LANG", "TMPDIR"].includes(k as string))).toBe(true);
  });

  it("kills the command at the time limit", async () => {
    const { root } = fresh();
    const started = Date.now();
    expect(await runCommand("sleep 30", [], "r", root, 300)).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
