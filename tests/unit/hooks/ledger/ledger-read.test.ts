import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { summarizeSubagents, summarizeTranscript } from "../../../../src/hooks/ledger/ledger.js";

// What the reads see: at most `chunk` bytes per call, the end of the file at `end`, and a
// /proc that answers or not.
const seen = vi.hoisted(() => ({ chunk: Infinity, end: Infinity, proc: true }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    readSync: (fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
      const most = Math.min(length, seen.chunk, Math.max(0, seen.end - position));
      return most === 0 ? 0 : real.readSync(fd, buffer, offset, most, position);
    },
    readlinkSync: (path: string) => {
      if (!seen.proc) throw new Error("ENOENT: no such file or directory");
      return real.readlinkSync(path);
    },
  };
});

const dirs: string[] = [];
const platform = process.platform;
afterEach(() => {
  Object.assign(seen, { chunk: Infinity, end: Infinity, proc: true });
  Object.defineProperty(process, "platform", { value: platform });
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const entry = (id: string, input: number) =>
  `${JSON.stringify({ type: "assistant", message: { id, usage: { input_tokens: input } } })}\n`;

function session(): string {
  const home = fs.mkdtempSync(join(tmpdir(), "spl-ledger-read-"));
  dirs.push(home);
  fs.writeFileSync(join(home, "s.jsonl"), entry("a", 1) + entry("b", 20));
  fs.mkdirSync(join(home, "s", "subagents"), { recursive: true });
  fs.writeFileSync(join(home, "s", "subagents", "agent-x.jsonl"), entry("c", 300));
  return join(home, "s.jsonl");
}

describe("reading a transcript", () => {
  it("goes on after a read that returns fewer bytes than asked", () => {
    const file = session();
    seen.chunk = 7;
    expect(summarizeTranscript(file).tokens.input).toBe(321);
  });

  it("keeps the complete entries of a file that shrank after the check", () => {
    const file = session();
    // Within the second entry; the subagent file is shorter than that.
    seen.end = entry("a", 1).length + 5;
    expect(summarizeTranscript(file).tokens.input).toBe(301);
  });

  it("refuses a FIFO without waiting for a writer", () => {
    const file = join(session(), "..", "pipe.jsonl");
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    expect(() => summarizeTranscript(file)).toThrow(/not a regular file/);
  });

  it("counts no subagent on Linux without /proc, and does not need it on other systems", () => {
    const file = session();
    seen.proc = false;
    Object.defineProperty(process, "platform", { value: "linux" });
    expect(summarizeTranscript(file).tokens.input).toBe(21);
    expect(summarizeSubagents(file)).toEqual([]);
    Object.defineProperty(process, "platform", { value: "darwin" });
    expect(summarizeTranscript(file).tokens.input).toBe(321);
    expect(summarizeSubagents(file)).toHaveLength(1);
  });
});
