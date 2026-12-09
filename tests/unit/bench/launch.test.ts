import { describe, expect, it } from "vitest";
import type { Benchmark, BenchStory } from "../../../src/bench/benchmark.js";
import { launch, mechanisms, prompt, testCommand } from "../../../src/bench/launch.js";

const b = {
  test_command: "run --out={report} {files}",
  regression_command: "run --out={report} all",
  visible_folder: "given",
} as Benchmark;
const story = { id: "S-007", visible: ["given/S-007/a b.test.js", "given/S-007/c.test.js"] };
const s = story as BenchStory;

describe("testCommand", () => {
  it("quotes the visible files and fills the report", () => {
    expect(testCommand(b, s)).toBe(
      `run --out="\${TMPDIR:-/tmp}/report.xml" 'given/S-007/a b.test.js' given/S-007/c.test.js`,
    );
  });
});

describe("mechanisms", () => {
  it("names each condition's mechanisms, and none under baseline", () => {
    expect(mechanisms("baseline", b, s)).toBeUndefined();
    expect(mechanisms("full", b, s)).toContain("`given/`");
    expect(mechanisms("no-locked-tests", b, s)).not.toContain("`given/`");
    expect(mechanisms("no-gates", b, s)).not.toContain("Definition of Done");
    expect(mechanisms("no-clean-review", b, s)).toBe(mechanisms("full", b, s));
    expect(mechanisms("unknown", b, s)).toBeUndefined();
  });
});

describe("prompt", () => {
  it("keeps the story text first and adds one paragraph", () => {
    const text = "---\nid: S-007\n---\n\n## Story\n";
    const base = prompt("baseline", b, s, text);
    expect(base.startsWith(text)).toBe(true);
    expect(base).toContain("BLOCKED: <reason>");
    const full = prompt("full", b, s, text);
    expect(full.startsWith(base.trimEnd())).toBe(true);
  });
});

describe("launch", () => {
  it("puts the prompt last, after --, and builds the environment from a short list", () => {
    process.env.SPL_UNIT_SECRET = "x";
    const { args, env } = launch("/r", "model-a", "---\nprompt", "/r/home", "/r/expect.json");
    expect(args.slice(-2)).toEqual(["--", "---\nprompt"]);
    expect(args[args.indexOf("--settings") + 1]).toBe("/r/governance/writer/settings.json");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(env.SPL_UNIT_SECRET).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe("/r/home/.claude");
    expect(env.SPL_BENCH_EXPECT).toBe("/r/expect.json");
    delete process.env.SPL_UNIT_SECRET;
  });
});
