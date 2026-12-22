import { spawn, spawnSync } from "node:child_process";
import { closeSync, cpSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { parseHookInput, readStdin, TOOL_HOOK_END_MS } from "../../../src/hooks/input.js";
import { MalformedInput } from "../../../src/hooks/protect-oracle/errors.js";

const MAIN = resolve("dist/hooks/protect-oracle/main.js");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readStdin", () => {
  it("joins the parts as bytes, so that a character split between two of them survives", async () => {
    const bytes = Buffer.from("5 € 😀");
    const parts = [...bytes].map((byte) => Buffer.from([byte]));
    expect(await readStdin(undefined, Readable.from(parts))).toBe("5 € 😀");
  });

  it("returns only at the end of the input, however long after the last part", async () => {
    const stdin = new PassThrough();
    let text: string | undefined;
    const read = readStdin(5000, stdin).then((t) => {
      text = t;
    });
    stdin.write('{"whole":true}');
    await new Promise((done) => setTimeout(done, 200));
    expect(text).toBeUndefined();
    stdin.end();
    await read;
    expect(text).toBe('{"whole":true}');
  });

  it("throws at the limit, counted from the call and not from the last part, and closes the input", async () => {
    const stdin = new PassThrough();
    const more = setInterval(() => stdin.write(" "), 100);
    const started = performance.now();
    const failed = await readStdin(1000, stdin).catch((err) => err);
    clearInterval(more);
    expect(failed).toBeInstanceOf(MalformedInput);
    expect(failed.message).toBe("the input did not end within 20 seconds of the hook's start");
    expect(performance.now() - started).toBeGreaterThan(900);
    expect(stdin.destroyed).toBe(true);
  });

  it("passes an error of the input on instead of the text before it", async () => {
    const stdin = new PassThrough();
    const read = readStdin(undefined, stdin);
    stdin.write("{}");
    setTimeout(() => stdin.destroy(new Error("read failed")), 50);
    await expect(read).rejects.toThrow("the input could not be read to its end: read failed");
  });

  it("stops at an input longer than a string can be", async () => {
    // Parts that only say how long they are: the test holds no such input.
    const parts = Array.from({ length: 3 }, () => ({ length: 400_000_000 }));
    await expect(readStdin(undefined, Readable.from(parts))).rejects.toThrow(
      /did not end within \d+ bytes/,
    );
  });
});

describe("parseHookInput", () => {
  it("returns a JSON object", () => {
    expect(parseHookInput('{"cwd":"/x"}')).toEqual({ cwd: "/x" });
  });

  it("names an empty input, and one that is no JSON object", () => {
    expect(() => parseHookInput("")).toThrow(new MalformedInput("the input is empty"));
    for (const text of ["[]", "null", "7", '"x"']) {
      expect(() => parseHookInput(text)).toThrow("the input is malformed: not a JSON object");
    }
    for (const text of [" ", "{", "nope"]) {
      expect(() => parseHookInput(text)).toThrow(/^the input is malformed: .*JSON/);
    }
  });
});

describe("the end of a tool hook", () => {
  it("is 26 s after the start of the process", () => {
    const started = Date.now() - process.uptime() * 1000;
    expect(Math.abs(TOOL_HOOK_END_MS - started - 26_000)).toBeLessThan(1000);
  });
});

describe("main.js started directly", () => {
  /** Runs it with `parts` written 0.4 s apart and the end `wait` ms after the last one; `ahead`
   * says how many seconds ago it started. */
  async function main(parts: string[], ahead = 0, wait = 0) {
    const code = `const real = process.uptime.bind(process); process.uptime = () => real() + ${ahead};`;
    const preload = `data:text/javascript,${encodeURIComponent(code)}`;
    const env = { ...process.env, CLAUDE_PROJECT_DIR: "" };
    const child = spawn(process.execPath, ["--import", preload, MAIN], { env });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (part) => {
      stderr += part;
    });
    const closed = new Promise((done) => child.on("close", done));
    for (const part of parts) {
      await new Promise((done) => setTimeout(done, 400));
      child.stdin.write(part);
    }
    await new Promise((done) => setTimeout(done, wait));
    child.stdin.end();
    return { code: await closed, stderr };
  }

  it("reads an input that comes late and in parts", async () => {
    const r = await main(['{"tool_name":', '"Read"}']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("tool_input is missing");
  });

  /** Runs the hook of a copy of the build in which `change` changed a file of `dist/hooks/`. */
  function changed(name: string, change: (file: string) => void) {
    const copy = mkdtempSync(join(tmpdir(), "spl-input-unit-"));
    dirs.push(copy);
    cpSync("dist", join(copy, "dist"), { recursive: true });
    writeFileSync(join(copy, "package.json"), '{ "type": "module" }');
    change(join(copy, "dist/hooks", name));
    const file = join(copy, "dist/hooks/protect-oracle/main.js");
    return spawnSync(process.execPath, [file], { input: "{}", encoding: "utf8" });
  }

  it("denies the call when a module it loads after the start is missing", () => {
    for (const missing of ["input.js", "protect-oracle/policy.js"]) {
      const r = changed(missing, (file) => rmSync(file));
      expect(r.status, missing).toBe(2);
      expect(r.stderr).toContain(basename(missing));
    }
  });

  it("calls a syntax error in a module of its own an internal error", () => {
    const r = changed("input.js", (file) => writeFileSync(file, "export const = 1;\n"));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("(fail closed, internal error): Unexpected token");
  });

  it("calls an input that is not JSON malformed", () => {
    const r = spawnSync(process.execPath, [MAIN], { input: "{", encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("(fail closed, malformed input): the input is malformed: ");
  });

  it("waits for the end until 20 s after its start, and not longer", async () => {
    const input = '{"tool_name":"Read","tool_input":{}}';
    expect(await main([input], 19)).toEqual({ code: 0, stderr: "" });
    const late = await main([input], 19, 2600); // 22 s after its start
    expect(late.code).toBe(2);
    expect(late.stderr).toContain("the input did not end within 20 seconds of the hook's start");
  });

  it("says that a folder, or a file open for writing only, cannot be read", () => {
    const folder = mkdtempSync(join(tmpdir(), "spl-input-unit-"));
    dirs.push(folder);
    for (const [path, flags] of [
      [folder, "r"],
      ["/dev/null", "w"],
    ] as const) {
      const fd = openSync(path, flags);
      const r = spawnSync(process.execPath, [MAIN], { stdio: [fd, "pipe", "pipe"] });
      closeSync(fd);
      expect(r.status, path).toBe(2);
      expect(String(r.stderr), path).toContain("the input could not be read to its end: ");
    }
  });

  it("ends the inspection 26 s after its start, and denies the call", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "spl-input-unit-"));
    dirs.push(cwd);
    cpSync("tests/fixtures/locked/S-014/project", cwd, { recursive: true });
    const write = { file_path: join(cwd, "src/app.txt"), content: "x" };
    const input = JSON.stringify({ cwd, tool_name: "Write", tool_input: write });
    expect(await main([input])).toEqual({ code: 0, stderr: "" });
    const late = await main([input], 26);
    expect(late.code).toBe(2);
    expect(late.stderr).toContain("took too long to inspect");
  });
});
