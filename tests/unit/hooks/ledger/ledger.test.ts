import {
  closeSync,
  ftruncateSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendLedgerLine,
  type LedgerLine,
  summarizeSubagents,
  summarizeTranscript,
} from "../../../../src/hooks/ledger/ledger.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-ledger-unit-"));
  dirs.push(dir);
  return dir;
}

const usage = (i: number, o: number, cc: number, cr: number) => ({
  input_tokens: i,
  output_tokens: o,
  cache_creation_input_tokens: cc,
  cache_read_input_tokens: cr,
});

function assistant(id: string | undefined, u: object, timestamp?: string, uuid = "u") {
  return JSON.stringify({ type: "assistant", uuid, timestamp, message: { id, usage: u } });
}

describe("summarizeTranscript", () => {
  it("counts each message id once and ignores entries that are not assistant messages", () => {
    const dir = temp();
    const file = join(dir, "s.jsonl");
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:10.000Z" }),
        assistant("m1", usage(1, 2, 3, 4), "2026-01-01T00:00:05.000Z"),
        assistant("m1", usage(1, 2, 3, 4)),
        assistant("m2", usage(10, 20, 30, 40)),
        JSON.stringify({ type: "cost-state", modelUsage: { x: { inputTokens: 999 } } }),
        "not json",
        "",
      ].join("\n"),
    );
    const s = summarizeTranscript(file);
    expect(s.tokens).toEqual({
      input: 11,
      output: 22,
      cache_creation: 33,
      cache_read: 44,
      total: 110,
    });
    expect(s.startedMs).toBe(Date.parse("2026-01-01T00:00:05.000Z"));
  });

  it("counts entries without a message id separately, and adds subagent transcripts", () => {
    const dir = temp();
    const file = join(dir, "abc.jsonl");
    writeFileSync(
      file,
      [
        assistant(undefined, usage(1, 0, 0, 0), undefined, "a"),
        assistant(undefined, usage(2, 0, 0, 0), undefined, "b"),
      ].join("\n"),
    );
    mkdirSync(join(dir, "abc", "subagents"), { recursive: true });
    writeFileSync(
      join(dir, "abc", "subagents", "agent-1.jsonl"),
      assistant("s1", usage(4, 1, 0, 0)),
    );
    writeFileSync(join(dir, "abc", "subagents", "agent-1.meta.json"), "{}");
    const s = summarizeTranscript(file);
    expect(s.tokens).toEqual({ input: 7, output: 1, cache_creation: 0, cache_read: 0, total: 8 });
    expect(s.startedMs).toBeUndefined();
  });

  it("adds Workflow agents' transcripts in folders below subagents/", () => {
    const dir = temp();
    const file = join(dir, "abc.jsonl");
    writeFileSync(file, assistant("m1", usage(1, 0, 0, 0)));
    mkdirSync(join(dir, "abc", "subagents", "workflows", "run-1"), { recursive: true });
    writeFileSync(
      join(dir, "abc", "subagents", "workflows", "run-1", "agent-2.jsonl"),
      assistant("w1", usage(30, 0, 0, 0)),
    );
    writeFileSync(
      join(dir, "abc", "subagents", "workflows", "run-1", "journal.jsonl"),
      '{"type":"step"}',
    );
    expect(summarizeTranscript(file).tokens.input).toBe(31);
  });

  it("ignores negative, fractional and unsafe counts, other subagent files, and subagent times", () => {
    const dir = temp();
    const file = join(dir, "abc.jsonl");
    writeFileSync(
      file,
      [
        assistant("m1", usage(-5, 2.5, Number.MAX_SAFE_INTEGER + 2, 4), "2026-01-01T00:00:10.000Z"),
        assistant("m2", usage(3, 0, 0, 0)),
      ].join("\n"),
    );
    mkdirSync(join(dir, "abc", "subagents"), { recursive: true });
    const sub = join(dir, "abc", "subagents");
    writeFileSync(
      join(sub, "agent-1.jsonl"),
      assistant("s1", usage(1, 0, 0, 0), "2025-01-01T00:00:00.000Z"),
    );
    writeFileSync(join(sub, "notes.jsonl"), assistant("x1", usage(1000, 0, 0, 0)));
    mkdirSync(join(sub, "agent-dir.jsonl"));
    const s = summarizeTranscript(file);
    expect(s.tokens).toEqual({ input: 4, output: 0, cache_creation: 0, cache_read: 4, total: 8 });
    expect(s.startedMs).toBe(Date.parse("2026-01-01T00:00:10.000Z"));
  });

  it("skips a subagent file over the size cap, keeping the rest and the start time", () => {
    const { file, sub } = withSubagents();
    sparse(join(sub, "agent-big.jsonl"), assistant("b1", usage(1000, 0, 0, 0)), 300 * MB);
    writeFileSync(join(sub, "agent-small.jsonl"), assistant("s1", usage(20, 0, 0, 0)));
    const s = summarizeTranscript(file);
    expect(s.tokens.input).toBe(21);
    expect(s.startedMs).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
  });

  it("stops reading subagent files once their shared byte budget is spent", () => {
    const { file, sub } = withSubagents();
    sparse(join(sub, "agent-a.jsonl"), assistant("a1", usage(10, 0, 0, 0)), 200 * MB);
    sparse(join(sub, "agent-b.jsonl"), assistant("b1", usage(100, 0, 0, 0)), 100 * MB);
    const s = summarizeTranscript(file);
    expect(s.tokens.input).toBe(11);
    expect(s.startedMs).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
  });

  it("throws when the transcript cannot be read", () => {
    expect(() => summarizeTranscript(join(temp(), "missing.jsonl"))).toThrow();
  });
});

describe("appendLedgerLine", () => {
  const line: LedgerLine = {
    session_id: "s",
    story: null,
    reason: "other",
    ended_at: "2026-01-01T00:00:00.000Z",
    duration_s: 1,
    tokens: null,
  };

  it("creates the file with one line, then appends", () => {
    const file = join(temp(), "ledger.jsonl");
    appendLedgerLine(file, line);
    appendLedgerLine(file, { ...line, session_id: "t" });
    const lines = readFileSync(file, "utf8").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    expect(JSON.parse(lines[0] ?? "")).toEqual(line);
    expect(JSON.parse(lines[1] ?? "").session_id).toBe("t");
  });

  it("refuses a ledger that is a symbolic link, and leaves its target alone", () => {
    const dir = temp();
    writeFileSync(join(dir, "target.txt"), "locked\n");
    symlinkSync(join(dir, "target.txt"), join(dir, "ledger.jsonl"));
    expect(() => appendLedgerLine(join(dir, "ledger.jsonl"), line)).toThrow();
    expect(readFileSync(join(dir, "target.txt"), "utf8")).toBe("locked\n");
    symlinkSync(join(dir, "missing.txt"), join(dir, "dangling.jsonl"));
    expect(() => appendLedgerLine(join(dir, "dangling.jsonl"), line)).toThrow();
    expect(() => readFileSync(join(dir, "missing.txt"))).toThrow();
  });

  it("refuses a ledger with a second hard link", () => {
    const dir = temp();
    writeFileSync(join(dir, "target.txt"), "locked\n");
    linkSync(join(dir, "target.txt"), join(dir, "ledger.jsonl"));
    expect(() => appendLedgerLine(join(dir, "ledger.jsonl"), line)).toThrow();
    expect(readFileSync(join(dir, "target.txt"), "utf8")).toBe("locked\n");
  });

  it("starts a new line when the file does not end with one", () => {
    const file = join(temp(), "ledger.jsonl");
    writeFileSync(file, '{"a":1}');
    appendLedgerLine(file, line);
    expect(readFileSync(file, "utf8")).toBe(`{"a":1}\n${JSON.stringify(line)}\n`);
  });
});

const MB = 1024 * 1024;

/** A main transcript (one message, a start time) with an empty subagents folder. */
function withSubagents(): { file: string; sub: string } {
  const dir = temp();
  const file = join(dir, "abc.jsonl");
  writeFileSync(file, assistant("m1", usage(1, 0, 0, 0), "2026-01-01T00:00:00.000Z"));
  const sub = join(dir, "abc", "subagents");
  mkdirSync(sub, { recursive: true });
  return { file, sub };
}

/** A sparse file: `line` and a newline, then zeros up to `size` bytes. */
function sparse(path: string, line: string, size: number): void {
  const fd = openSync(path, "w");
  writeSync(fd, `${line}\n`);
  ftruncateSync(fd, size);
  closeSync(fd);
}

describe("summarizeSubagents", () => {
  function session(agents: Record<string, { models: unknown[]; type?: string }>): string {
    const dir = temp();
    const main = join(dir, "s.jsonl");
    writeFileSync(main, "");
    const sub = join(dir, "s", "subagents");
    mkdirSync(sub, { recursive: true });
    for (const [id, a] of Object.entries(agents)) {
      const lines = a.models.map((model, n) =>
        JSON.stringify({
          type: "assistant",
          message: { id: `${id}-${n}`, model, usage: usage(1, 1, 0, 0) },
        }),
      );
      writeFileSync(join(sub, `agent-${id}.jsonl`), `${lines.join("\n")}\n`);
      if (a.type !== undefined) {
        writeFileSync(join(sub, `agent-${id}.meta.json`), JSON.stringify({ agentType: a.type }));
      }
    }
    return main;
  }

  it("keys models safely: built-in names are ordinary keys and nothing reaches the prototype", () => {
    const main = session({ a: { models: ["constructor", "__proto__", "toString", "model-a"] } });
    const [agent] = summarizeSubagents(main);
    expect(Object.keys(agent?.models ?? {}).sort()).toEqual(
      ["__proto__", "constructor", "model-a", "toString"].sort(),
    );
    expect(Object.values(agent?.models ?? {}).reduce((n, t) => n + t.total, 0)).toBe(8);
    expect(({} as Record<string, unknown>).total).toBeUndefined();
  });

  it("skips an agent with an empty id and caps long names", () => {
    const long = "x".repeat(201);
    const main = session({ "": { models: ["model-a"] }, b: { models: [long], type: long } });
    const agents = summarizeSubagents(main);
    expect(agents.map((a) => a.agentId)).toEqual(["b"]);
    expect(agents[0]?.agentType).toBeNull();
    expect(Object.keys(agents[0]?.models ?? {})).toEqual(["unknown"]);
  });

  it("records at most 1000 agents", () => {
    const many: Record<string, { models: unknown[] }> = {};
    for (let i = 0; i < 1005; i++) many[String(i).padStart(4, "0")] = { models: [] };
    expect(summarizeSubagents(session(many))).toHaveLength(1000);
  });

  it("caps the models of one agent at 50, the rest under unknown", () => {
    const names = Array.from({ length: 60 }, (_, i) => `model-${i}`);
    const [agent] = summarizeSubagents(session({ a: { models: [...names, "__proto__"] } }));
    const keys = Object.keys(agent?.models ?? {});
    expect(keys).toHaveLength(51);
    expect(keys).toContain("unknown");
    expect(keys).not.toContain("__proto__");
    expect(agent?.models.unknown?.total).toBe(22);
    expect(agent?.tokens.total).toBe(122);
  });

  it("does not follow a symlinked meta file or read a hard-linked transcript", () => {
    const main = session({ a: { models: ["model-a"] }, b: { models: ["model-b"] } });
    const sub = join(main.slice(0, -".jsonl".length), "subagents");
    const outside = join(temp(), "other.json");
    writeFileSync(outside, JSON.stringify({ agentType: "from-outside" }));
    symlinkSync(outside, join(sub, "agent-a.meta.json"));
    const shared = join(temp(), "shared.jsonl");
    linkSync(join(sub, "agent-b.jsonl"), shared);
    const agents = summarizeSubagents(main);
    expect(agents.map((x) => [x.agentId, x.agentType])).toEqual([["a", null]]);
  });

  it("reads no agents through a session folder that is a symlink", () => {
    const real = session({ a: { models: ["model-a"] } });
    const dir = temp();
    const main = join(dir, "s.jsonl");
    writeFileSync(main, readFileSync(real));
    symlinkSync(real.slice(0, -".jsonl".length), join(dir, "s"));
    expect(summarizeSubagents(real)).toHaveLength(1);
    expect(summarizeSubagents(main)).toEqual([]);
  });
});
