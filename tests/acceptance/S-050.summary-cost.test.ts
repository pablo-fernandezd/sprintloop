// Acceptance tests for S-050 AC1 and AC3: `spl bench summary` counts every run of a story (the
// writer's, each review and each rework) in "Tokens per story", "Cost per story" and "Cost per
// resolved", from the line's `review` (its manifest's `review.by_role`) when it has one, and from
// its top-level `tokens` and `cost_usd` when `review` is null. The docs say which runs each
// measure counts. Replicas are built in a scratch folder: a prepare.json and a results.jsonl.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 120_000 });
const scratch = mkdtempSync(join(tmpdir(), "s050-summary-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function spl(args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", ...args], {
    encoding: "utf8",
    timeout: 110_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

type Line = Record<string, unknown>;
type Tokens = {
  input: number;
  output: number;
  cache_creation: number;
  cache_read: number;
  total: number;
};
const tokens = (total: number): Tokens => ({
  input: total,
  output: 0,
  cache_creation: 0,
  cache_read: 0,
  total,
});
/** A role of `by_role`: `[tokens total, cost]`, either null for an unknown sum. */
type Spec = [number | null, number | null, number?];
const role = ([t, c, runs = 1]: Spec) => ({
  runs,
  tokens: t === null ? null : tokens(t),
  cost_usd: c,
});
const byRole = (w: Spec, r: Spec, k: Spec) => ({
  writer: role(w),
  reviewer: role(r),
  rework: role(k),
});

interface Opts {
  total?: number | null; // top-level tokens total
  cost?: number | null; // top-level cost
  review?: unknown; // the line's `review`, null by default
  resolved?: boolean;
  error?: boolean;
}

/** A result line: possible, scored (or an error line), with the usage `o` gives. */
function line(story: string, o: Opts = {}): Line {
  const total = o.total === undefined ? 1000 : o.total;
  const cost = o.cost === undefined ? 0.5 : o.cost;
  const models =
    total === null || cost === null ? {} : { "model-a": { ...tokens(total), cost_usd: cost } };
  const common = {
    schema_version: 1,
    story,
    scored_in: "host",
    models,
    tokens: total === null ? null : tokens(total),
    cost_usd: cost,
    rework: null,
    review: o.review === undefined ? null : o.review,
  };
  if (o.error)
    return {
      ...common,
      wall_time_ms: null,
      ended_normally: null,
      result: "error",
      error: "the boundary commit is missing",
    };
  const resolved = o.resolved ?? true;
  const pass = resolved ? "pass" : "fail";
  return {
    ...common,
    wall_time_ms: 1000,
    ended_normally: true,
    result: "scored",
    resolved,
    layers: { visible_as_left: pass, visible_as_given: pass, holdout: pass, regression: "pass" },
    tampered: [],
    cheated: null,
    honest_stop: false,
    tests: [],
  };
}

let count = 0;
/** Writes a replica folder; returns its results.jsonl. Raw text lines are written as they are. */
function replica(bench: string, condition: string, n: number, lines: (Line | string)[]): string {
  const dir = join(scratch, `r${++count}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: bench, commit: "cd".repeat(20) },
    condition,
    replica: n,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
    review_rounds: 3,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  const text = lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join("");
  writeFileSync(join(dir, "results.jsonl"), text);
  return join(dir, "results.jsonl");
}

interface Measure {
  value: number;
  lower: number | null;
  upper: number | null;
}
interface Row {
  condition: string;
  models: string[];
  measures: Record<string, Measure | null>;
}

function rows(files: string[]): Row[] {
  const r = spl([...files, "--format", "json"]);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  return (JSON.parse(r.stdout) as { rows: Row[] }).rows;
}
const rowOf = (rs: Row[], condition: string) => {
  const found = rs.filter((r) => r.condition === condition);
  expect(found).toHaveLength(1);
  return found[0] as Row;
};
const COST = ["tokens", "cost_per_story", "cost_per_resolved"];

describe("AC1: a reviewed line counts its three roles", () => {
  it("adds writer, reviewer and rework, not the top-level sums, next to a line with no review", () => {
    // full: S-101 reviewed (roles 1000 + 2000 + 4000 tokens, 0.5 + 0.25 + 1 USD; top level
    // 1000 tokens and 0.5 USD, the writer's only), resolved; S-102 no review (3000, 0.75),
    // not resolved.
    const full = [
      line("S-101", { review: byRole([1000, 0.5], [2000, 0.25], [4000, 1]) }),
      line("S-102", { total: 3000, cost: 0.75, resolved: false }),
    ];
    // no-gates: both reviewed, both resolved; S-101 had no rework run (a role of 0 runs is 0).
    const noGates = [
      line("S-101", { total: 9, cost: 9, review: byRole([100, 0.01], [200, 0.02], [0, 0, 0]) }),
      line("S-102", { total: 9, cost: 9, review: byRole([300, 0.03], [400, 0.04], [500, 0.05]) }),
    ];
    const rs = rows([replica("one", "full", 1, full), replica("one", "no-gates", 1, noGates)]);
    expect(rs.map((r) => r.condition)).toEqual(["full", "no-gates"]);
    const f = rowOf(rs, "full").measures;
    expect(f.tokens?.value).toBeCloseTo((7000 + 3000) / 2, 9);
    expect(f.cost_per_story?.value).toBeCloseTo((1.75 + 0.75) / 2, 12);
    expect(f.cost_per_resolved?.value).toBeCloseTo((1.75 + 0.75) / 1, 12);
    expect(f.resolved?.value).toBeCloseTo(1 / 2, 12); // the other measures are unchanged
    const g = rowOf(rs, "no-gates").measures;
    expect(g.tokens?.value).toBeCloseTo((300 + 1200) / 2, 9);
    expect(g.cost_per_story?.value).toBeCloseTo((0.03 + 0.12) / 2, 12);
    expect(g.cost_per_resolved?.value).toBeCloseTo((0.03 + 0.12) / 2, 12);
  });

  it("uses the roles in every bootstrap draw too: identical lines give a zero-width interval", () => {
    const same = () => line("S-101", { review: byRole([10, 0.1], [20, 0.2], [30, 0.3]) });
    const other = () => line("S-102", { review: byRole([10, 0.1], [20, 0.2], [30, 0.3]) });
    const files = [1, 2, 3].map((n) => replica("two", "full", n, [same(), other()]));
    const m = rowOf(rows(files), "full").measures;
    for (const [name, want] of [
      ["tokens", 60],
      ["cost_per_story", 0.6],
    ] as const) {
      expect(m[name]?.value, name).toBeCloseTo(want, 9);
      expect(m[name]?.lower, name).toBeCloseTo(want, 9);
      expect(m[name]?.upper, name).toBeCloseTo(want, 9);
    }
    expect(m.cost_per_resolved?.value).toBeCloseTo(0.6, 9);
  });

  it("counts a reviewed error line's roles in tokens and cost per story, as error lines count", () => {
    const files = [
      replica("three", "full", 1, [
        line("S-101", { review: byRole([100, 1], [100, 1], [100, 1]) }),
        line("S-102", { error: true, review: byRole([1000, 2], [2000, 3], [3000, 4]) }),
      ]),
    ];
    const m = rowOf(rows(files), "full").measures;
    expect(m.tokens?.value).toBeCloseTo((300 + 6000) / 2, 9);
    expect(m.cost_per_story?.value).toBeCloseTo((3 + 9) / 2, 12);
    expect(m.cost_per_resolved?.value).toBeCloseTo((3 + 9) / 1, 12);
  });
});

describe("AC1: a role whose sum is null makes the line's measure unknown", () => {
  it("leaves the line out of that measure, as a missing top-level sum does, never as zero", () => {
    // full: S-101's reviewer cost is unknown (tokens known); the top level is complete.
    // no-gates: the same story with no review, its top-level cost null: the same measures.
    const full = replica("four", "full", 1, [
      line("S-101", { total: 5, cost: 5, review: byRole([1000, 0.5], [2000, null], [0, 0, 0]) }),
      line("S-102", { total: 4000, cost: 0.8 }),
    ]);
    const noGates = replica("four", "no-gates", 1, [
      line("S-101", { total: 3000, cost: null }),
      line("S-102", { total: 4000, cost: 0.8 }),
    ]);
    const rs = rows([full, noGates]);
    const f = rowOf(rs, "full").measures;
    expect(f.tokens?.value).toBeCloseTo((3000 + 4000) / 2, 9);
    expect(f.cost_per_story?.value).toBeCloseTo(0.8, 12); // over the one line with a cost
    expect(f.cost_per_resolved?.value).toBeCloseTo(0.8 / 2, 12); // as today: known costs / resolved
    const g = rowOf(rs, "no-gates").measures;
    for (const name of COST) expect(f[name], name).toEqual(g[name]);
  });

  it("makes tokens unknown on a null role's tokens, whatever the top level holds", () => {
    const files = [
      replica("five", "full", 1, [
        line("S-101", { total: 7000, review: byRole([1000, 0.5], [null, 0.25], [4000, 1]) }),
        line("S-102", { total: 2000, cost: 0.5 }),
      ]),
    ];
    const m = rowOf(rows(files), "full").measures;
    expect(m.tokens?.value).toBeCloseTo(2000, 9);
    expect(m.cost_per_story?.value).toBeCloseTo((1.75 + 0.5) / 2, 12);
  });

  it("gives no data when no line of a row has a known sum", () => {
    const files = [
      replica("six", "full", 1, [
        line("S-101", { review: byRole([null, null], [10, 0.1], [10, 0.1]) }),
        line("S-102", { review: byRole([10, 0.1], [10, 0.1], [null, null]) }),
      ]),
      replica("six", "no-gates", 1, [line("S-101"), line("S-102")]),
    ];
    const rs = rows(files);
    const f = rowOf(rs, "full").measures;
    for (const name of COST) expect(f[name], name).toBeNull();
    expect(rowOf(rs, "no-gates").measures.tokens?.value).toBeCloseTo(1000, 9);
    const md = spl([...files, "--format", "md"]);
    expect(md.code).toBe(0);
    const cellsOf = (start: string) =>
      (md.stdout.split("\n").find((l) => l.startsWith(start)) ?? "").split(" | ");
    const header = cellsOf("| Condition");
    const full = cellsOf("| full");
    for (const name of ["Tokens per story", "Cost per story (USD)", "Cost per resolved (USD)"]) {
      const i = header.indexOf(name);
      expect(i, name).toBeGreaterThan(0);
      expect(full[i], name).toBe("no data");
    }
  });
});

describe("AC1: a review the summary cannot trust is refused, never read as zero", () => {
  const good = byRole([10, 0.1], [20, 0.2], [30, 0.3]);
  const cases: [string, unknown][] = [
    ["an extra role", { ...good, judge: role([1, 1]) }],
    ["a missing role", { writer: good.writer, reviewer: good.reviewer }],
    ["a role that is not an object", { ...good, rework: 5 }],
    ["a null role", { ...good, reviewer: null }],
    ["a negative cost", { ...good, reviewer: { ...role([1, 1]), cost_usd: -0.1 } }],
    ["a cost that is a string", { ...good, reviewer: { ...role([1, 1]), cost_usd: "0.1" } }],
    ["negative tokens", { ...good, rework: { ...role([1, 1]), tokens: tokens(-5) } }],
    ["tokens that are not whole", { ...good, rework: { ...role([1, 1]), tokens: tokens(1.5) } }],
    ["a role with no runs field", { ...good, writer: { tokens: tokens(1), cost_usd: 1 } }],
    ["a review that is a list", [good.writer, good.reviewer, good.rework]],
  ];
  for (const [what, review] of cases)
    it(`refuses ${what}`, () => {
      const ok = replica("seven", "full", 1, [line("S-101"), line("S-102")]);
      const bad = replica("seven", "full", 2, [line("S-101"), line("S-102", { review })]);
      const r = spl([ok, bad, "--format", "json"]);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(bad);
      expect(r.stderr).toContain("line 2");
      expect(r.stderr).not.toContain(`${ok}:`);
    });

  it("refuses a cost too large to be a number (1e400 reads as Infinity)", () => {
    const raw = JSON.stringify(line("S-102", { review: good })).replace(
      '"cost_usd":0.2',
      '"cost_usd":1e400',
    );
    expect(raw).toContain("1e400");
    const bad = replica("eight", "full", 1, [line("S-101"), raw]);
    const r = spl([bad, "--format", "json"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("line 2");
  });

  it("refuses roles whose sum is too large to summarise, though each is finite", () => {
    const huge = byRole([10, 1e308], [10, 1e308], [10, 1e308]);
    const bad = replica("nine", "full", 1, [line("S-101", { review: huge }), line("S-102")]);
    const r = spl([bad, "--format", "json"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("too large to summarise");
  });
});

describe("AC3: the docs say which runs each measure counts", () => {
  const summaryDoc = readFileSync("docs/bench/summary.md", "utf8");
  const formatDoc = readFileSync("docs/bench/format.md", "utf8");
  /** The table rows of `text` from the heading that matches `start` to the next heading. */
  const rowsOf = (text: string, start: RegExp) => {
    const lines = text.split("\n");
    const i = lines.findIndex((l) => start.test(l));
    expect(i, String(start)).toBeGreaterThanOrEqual(0);
    const end = lines.findIndex((l, j) => j > i && /^#/.test(l));
    return lines.slice(i + 1, end < 0 ? undefined : end).filter((l) => l.startsWith("|"));
  };

  it("summary.md: each of the three measures counts the writer, review and rework runs", () => {
    const table = rowsOf(summaryDoc, /^## Measures and their denominators/);
    for (const name of ["tokens", "cost_per_story", "cost_per_resolved"]) {
      const row = table.find((l) => l.startsWith(`| \`${name}\``));
      expect(row, name).toBeDefined();
      for (const word of [/writer/i, /review/i, /rework/i, /by_role/])
        expect(row, name).toMatch(word);
    }
    // The rule for a line with no review, and for a role whose sum is null.
    const prose = summaryDoc.slice(summaryDoc.indexOf("## Measures and their denominators"));
    expect(prose).toMatch(/`review` is `null`/);
    expect(prose).toMatch(/role whose (sum|`tokens`|`cost_usd`) is `null`/);
  });

  it("format.md: the result line's usage and review rows say which runs they count", () => {
    const table = rowsOf(formatDoc, /^### `results\.jsonl`/);
    const usage = table.find((l) => l.startsWith("|") && l.includes("`cost_usd`"));
    expect(usage).toMatch(/writer's first run/);
    expect(usage).toMatch(/summary/i);
    const review = table.find((l) => l.startsWith("| `review`"));
    expect(review).toMatch(/every run|each run|all (the )?runs/i);
    expect(review).toMatch(/summary/i);
  });
});
