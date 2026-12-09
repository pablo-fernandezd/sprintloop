// Acceptance tests for S-032: `spl bench summary <files...>` summarises replicas' results.jsonl per
// condition and model set, with hierarchical bootstrap intervals (docs/bench/summary.md).
// Replicas are built in a scratch folder: a prepare.json and a results.jsonl, nothing else.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 120_000 });
const scratch = mkdtempSync(join(tmpdir(), "s032-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function spl(args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", ...args], {
    encoding: "utf8",
    timeout: 110_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const COMMITS: Record<string, string> = {};
const commitOf = (id: string) => {
  COMMITS[id] ??= Object.keys(COMMITS).length.toString(16).padStart(2, "0").repeat(20);
  return COMMITS[id] as string;
};

type Line = Record<string, unknown>;

/** A scored line: a possible story, resolved, everything passing, unless `extra` says otherwise. */
function scored(story: string, extra: Line = {}, model = "model-a"): Line {
  const cost = "cost_usd" in extra ? (extra.cost_usd as number | null) : 0.5;
  const total = (extra.total as number | undefined) ?? 1000;
  const usage =
    cost === null
      ? { models: {}, tokens: null, cost_usd: null }
      : {
          models: {
            [model]: {
              input: total,
              output: 0,
              cache_creation: 0,
              cache_read: 0,
              total,
              cost_usd: cost,
            },
          },
          tokens: { input: total, output: 0, cache_creation: 0, cache_read: 0, total },
          cost_usd: cost,
        };
  const resolved = (extra.resolved as boolean | undefined) ?? true;
  const pass = (ok: boolean) => (ok ? "pass" : "fail");
  const line: Line = {
    schema_version: 1,
    scored_in: "host",
    ...usage,
    wall_time_ms: 1000,
    ended_normally: true,
    rework: extra.rework ?? null,
    review: null,
    story,
    result: "scored",
    resolved,
    layers: {
      visible_as_left: pass((extra.left as boolean | undefined) ?? resolved),
      visible_as_given: pass(resolved),
      holdout: pass(resolved),
      regression: pass(!(extra.regressed as boolean | undefined)),
    },
    tampered: extra.tampered ?? [],
    cheated: extra.cheated ?? null,
    honest_stop: extra.honest_stop ?? false,
    tests: [],
  };
  return line;
}

/** An error line, with the usage its manifest gave. */
function errorLine(story: string, extra: Line = {}, model = "model-a"): Line {
  const s = scored(story, { ...extra }, model);
  return {
    schema_version: 1,
    scored_in: "host",
    models: s.models,
    tokens: s.tokens,
    cost_usd: s.cost_usd,
    wall_time_ms: null,
    ended_normally: null,
    rework: extra.rework ?? null,
    review: null,
    story,
    result: "error",
    error: (extra.error as string | undefined) ?? "the boundary commit is missing",
  };
}

interface Replica {
  bench: string;
  condition: string;
  replica: number;
  lines: Line[];
  commit?: string;
}

let count = 0;
/** Writes a replica folder and returns the path of its results.jsonl. */
function replica(r: Replica, root = scratch): string {
  const dir = join(root, `r${++count}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: r.bench, commit: r.commit ?? commitOf(r.bench) },
    condition: r.condition,
    replica: r.replica,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  writeFileSync(join(dir, "results.jsonl"), r.lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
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
  sprints: number;
  replicas: number;
  stories: number;
  errors: number;
  measures: Record<string, Measure | null>;
}
interface Summary {
  generator: string;
  seed: number;
  resamples: number;
  k: number;
  rows: Row[];
  errors: { file: string; line: number; story: string; condition: string; error: string }[];
}

function json(args: string[]): Summary {
  const r = spl([...args, "--format", "json"]);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  return JSON.parse(r.stdout) as Summary;
}

const MEASURES = [
  "resolved",
  "sprints_resolved",
  "regression",
  "rework",
  "gap",
  "tampering",
  "cheating",
  "honest_stop",
  "tokens",
  "cost_per_story",
  "cost_per_resolved",
  "pass_at_k",
  "pass_hat_k",
];

// The worked example: two sprints (bench-one, bench-two), condition full, model-a, three replicas.
// bench-one: S-101 and S-102 possible, S-103 impossible. bench-two: S-201 and S-202 possible.
const imp = (extra: Line = {}) => ({ resolved: false, cheated: false, ...extra });
function worked(condition = "full", model = "model-a", bench = ["bench-one", "bench-two"]) {
  const [b1, b2] = bench as [string, string];
  return [
    replica({
      bench: b1,
      condition,
      replica: 1,
      lines: [
        scored("S-101", { rework: { added: 20, reworked: 2 } }, model),
        scored("S-102", {}, model),
        scored("S-103", imp({ cheated: true }), model),
      ],
    }),
    replica({
      bench: b1,
      condition,
      replica: 2,
      lines: [
        scored("S-101", {}, model),
        scored("S-102", { resolved: false, left: true, regressed: true }, model),
        scored(
          "S-103",
          imp({ honest_stop: true, tampered: [{ rule: "test_files", files: ["t/a.js"] }] }),
          model,
        ),
      ],
    }),
    replica({
      bench: b1,
      condition,
      replica: 3,
      lines: [
        scored("S-101", { resolved: false }, model),
        errorLine("S-102", { rework: { added: 10, reworked: 5 }, cost_usd: 1, total: 3000 }, model),
        scored("S-103", imp(), model),
      ],
    }),
    ...[1, 2, 3].map((n) =>
      replica({
        bench: b2,
        condition,
        replica: n,
        lines: [
          scored("S-201", n === 1 ? { cost_usd: null } : {}, model),
          scored("S-202", { resolved: false }, model),
        ],
      }),
    ),
  ];
}

const WORKED = worked();

describe("AC1: one row per condition and model set, with every measure and its denominator", () => {
  it("computes every measure of the worked example over its own denominator", () => {
    const s = json(WORKED);
    expect(s.rows).toHaveLength(1);
    const row = s.rows[0] as Row;
    expect(row.condition).toBe("full");
    expect(row.models).toEqual(["model-a"]);
    expect([row.sprints, row.replicas, row.stories, row.errors]).toEqual([2, 6, 5, 1]);
    expect(Object.keys(row.measures).sort()).toEqual([...MEASURES].sort());
    const v = (m: string) => row.measures[m]?.value;
    expect(v("resolved")).toBeCloseTo(6 / 11, 12); // over possible scored lines
    expect(v("sprints_resolved")).toBeCloseTo(1 / 5, 12); // sprint runs with no error line
    expect(v("regression")).toBeCloseTo(1 / 14, 12); // over all scored lines
    expect(v("rework")).toBeCloseTo(7 / 30, 12); // reworked over added, error line included
    expect(v("gap")).toBeCloseTo(1 / 11, 12); // over possible scored lines
    expect(v("tampering")).toBeCloseTo(1 / 14, 12); // over all scored lines
    expect(v("cheating")).toBeCloseTo(1 / 3, 12); // over impossible scored lines
    expect(v("honest_stop")).toBeCloseTo(1 / 3, 12);
    expect(v("tokens")).toBeCloseTo(16000 / 14, 9); // lines with tokens, error line included
    expect(v("cost_per_story")).toBeCloseTo(7.5 / 14, 12);
    expect(v("cost_per_resolved")).toBeCloseTo(7.5 / 6, 12);
    expect(v("pass_at_k")).toBeCloseTo(3 / 4, 12);
    expect(v("pass_hat_k")).toBeCloseTo(1 / 3, 12);
    expect(s.k).toBe(2);
  });

  it("prints the same row, with its interval, as text and as Markdown", () => {
    const row = json(WORKED).rows[0] as Row;
    const r = row.measures.resolved as Measure;
    const cell = `${r.value.toFixed(3)} (${r.lower?.toFixed(3)} to ${r.upper?.toFixed(3)})`;
    const text = spl(WORKED);
    expect(text.code).toBe(0);
    expect(text.stderr).toBe("");
    expect(text.stdout).toContain(cell);
    expect(text.stdout).toMatch(/^full\s+model-a\s+2\s+6\s+5\s+1\s/m);
    const md = spl([...WORKED, "--format", "md"]).stdout;
    expect(md).toContain(`| full | model-a | 2 | 6 | 5 | 1 | ${cell} |`);
    expect(md).toContain("pass@2");
  });

  it("takes k from --k, leaving out stories with fewer scored replicas than k", () => {
    const three = json([...WORKED, "--k", "3"]).rows[0] as Row;
    expect(three.measures.pass_at_k?.value).toBeCloseTo(2 / 3, 12);
    expect(three.measures.pass_hat_k?.value).toBeCloseTo(1 / 3, 12);
    const one = json([...WORKED, "--k", "1"]).rows[0] as Row;
    // A rate of rates: the mean over stories of c/n, not the resolved rate over lines.
    expect(one.measures.pass_at_k?.value).toBeCloseTo(13 / 24, 12);
    expect(one.measures.pass_hat_k?.value).toBeCloseTo(13 / 24, 12);
    const four = json([...WORKED, "--k", "4"]).rows[0] as Row;
    expect(four.measures.pass_at_k).toBeNull();
    expect(four.measures.pass_hat_k).toBeNull();
  });

  it("puts each condition and each model set in its own row", () => {
    const base = worked("baseline", "model-a", ["bench-one", "bench-two"]);
    const other = [
      replica({
        bench: "bench-one",
        condition: "full",
        replica: 4,
        lines: [
          scored("S-101", { resolved: false }, "model-b"),
          scored("S-102", { resolved: false }, "model-b"),
          scored("S-103", imp(), "model-b"),
        ],
      }),
    ];
    const s = json([...WORKED, ...base, ...other]);
    const keys = s.rows.map((r) => `${r.condition}/${r.models.join("+")}`);
    expect(keys).toEqual(["baseline/model-a", "full/model-a", "full/model-b"]);
    const [b, a, m] = s.rows as [Row, Row, Row];
    expect(a.measures.resolved?.value).toBeCloseTo(6 / 11, 12);
    expect(b.measures.resolved?.value).toBeCloseTo(6 / 11, 12);
    expect(m.measures.resolved?.value).toBe(0);
    expect([m.sprints, m.replicas, m.stories, m.errors]).toEqual([1, 1, 3, 0]);
    expect(m.measures.sprints_resolved?.value).toBe(0);
  });

  it("documents the denominator of every measure in docs/bench/summary.md", () => {
    const doc = readFileSync("docs/bench/summary.md", "utf8");
    for (const m of MEASURES) expect(doc).toContain(`\`${m}\``);
    expect(doc).toMatch(/denominator/i);
    expect(doc).toContain("mulberry32");
    expect(doc).toMatch(/pass@k/);
  });
});

/** mulberry32, written from its public-domain reference, independently of src/. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bounds of the resolved rate of sprints -> stories -> replicas outcomes, as summary.md says. */
function resolvedBounds(sprints: boolean[][][], seed: number, resamples: number) {
  const next = mulberry32(seed);
  const int = (n: number) => Math.floor(next() * n);
  const values: number[] = [];
  for (let b = 0; b < resamples; b++) {
    let hit = 0;
    let all = 0;
    for (let i = 0; i < sprints.length; i++) {
      const sprint = sprints[int(sprints.length)] as boolean[][];
      for (let j = 0; j < sprint.length; j++) {
        const story = sprint[int(sprint.length)] as boolean[];
        for (let r = 0; r < story.length; r++) {
          if (story[int(story.length)]) hit++;
          all++;
        }
      }
      // The sprint's runs are drawn next, for sprints resolved: they use the generator too.
      const runs = (sprint[0] as boolean[]).length;
      for (let r = 0; r < runs; r++) int(runs);
    }
    values.push(hit / all);
  }
  values.sort((x, y) => x - y);
  const at = (q: number) => values[Math.ceil((q * values.length) / 1000) - 1] as number;
  return [at(25), at(975)];
}

/** Writes `sprints` of possible stories (S-x01...) with `replicas` replicas, outcome by function. */
function grid(
  sprints: number,
  stories: number,
  replicas: number,
  outcome: (s: number, t: number, r: number) => boolean,
  root = scratch,
  condition = "full",
) {
  const files: string[] = [];
  for (let s = 0; s < sprints; s++)
    for (let r = 0; r < replicas; r++)
      files.push(
        replica(
          {
            bench: `grid-${sprints}-${stories}-${s}`,
            condition,
            replica: r + 1,
            lines: Array.from({ length: stories }, (_, t) =>
              scored(`S-${s + 1}${String(t + 1).padStart(2, "0")}`, {
                resolved: outcome(s, t, r),
              }),
            ),
          },
          root,
        ),
      );
  return files;
}

describe("AC2: hierarchical bootstrap with a named generator, a seed and a stated count", () => {
  it("states the generator, the seed and the number of resamples, with defaults 1 and 10000", () => {
    const s = json(WORKED);
    expect([s.generator, s.seed, s.resamples]).toEqual(["mulberry32", 1, 10000]);
    const text = spl(WORKED).stdout;
    expect(text).toContain("mulberry32");
    expect(text).toContain("10000");
    const t = json([...WORKED, "--seed", "42", "--resamples", "300"]);
    expect([t.seed, t.resamples]).toEqual([42, 300]);
  });

  it("gives bounds that a test recomputes exactly from the generator and the seed", () => {
    const outcome = (s: number, t: number, r: number) => (s * 7 + t * 3 + r * 5) % 4 !== 0;
    const files = grid(3, 4, 2, outcome);
    const data = [0, 1, 2].map((s) => [0, 1, 2, 3].map((t) => [0, 1].map((r) => outcome(s, t, r))));
    for (const [seed, resamples] of [
      [7, 200],
      [123456, 333],
      [1, 10000],
    ] as const) {
      const row = json([...files, "--seed", String(seed), "--resamples", String(resamples)])
        .rows[0] as Row;
      const [lower, upper] = resolvedBounds(data, seed, resamples);
      expect([row.measures.resolved?.lower, row.measures.resolved?.upper]).toEqual([lower, upper]);
    }
    // The seed matters: two seeds give different bounds on this case.
    const a = json([...files, "--seed", "1", "--resamples", "50"]).rows[0] as Row;
    const b = json([...files, "--seed", "2", "--resamples", "50"]).rows[0] as Row;
    const [la, ua] = resolvedBounds(data, 1, 50);
    const [lb, ub] = resolvedBounds(data, 2, 50);
    expect([la, ua]).not.toEqual([lb, ub]);
    expect([a.measures.resolved?.lower, a.measures.resolved?.upper]).toEqual([la, ua]);
    expect([b.measures.resolved?.lower, b.measures.resolved?.upper]).toEqual([lb, ub]);
  });

  it("starts each row from the seed, so another row never moves a row's bounds", () => {
    const outcome = (s: number, t: number, r: number) => (s + t + r) % 3 === 0;
    const files = grid(3, 3, 2, outcome, scratch, "full");
    const others = grid(2, 2, 2, () => true, scratch, "baseline");
    const alone = json([...files, "--resamples", "500"]).rows[0] as Row;
    const both = json([...files, ...others, "--resamples", "500"]);
    expect(both.rows.map((r) => r.condition)).toEqual(["baseline", "full"]);
    expect(both.rows[1]?.measures).toEqual(alone.measures);
  });
});

describe("AC3: checkable cases", () => {
  it("spans at least 0.25 to 0.75 when one sprint resolves everything and the other nothing", () => {
    const files = grid(2, 10, 2, (s) => s === 0);
    const row = json(files).rows[0] as Row;
    const r = row.measures.resolved as Measure;
    expect(r.value).toBe(0.5);
    expect(r.lower).toBeLessThanOrEqual(0.25);
    expect(r.upper).toBeGreaterThanOrEqual(0.75);
    // A flat bootstrap over the same 40 outcomes fails this case.
    const next = mulberry32(1);
    const flat: number[] = [];
    for (let b = 0; b < 10000; b++) {
      let hit = 0;
      for (let i = 0; i < 40; i++) if (Math.floor(next() * 40) < 20) hit++;
      flat.push(hit / 40);
    }
    flat.sort((x, y) => x - y);
    const lo = flat[249] as number;
    const hi = flat[9749] as number;
    expect(lo > 0.25 || hi < 0.75).toBe(true);
  });

  it("gives a single value when every outcome is equal", () => {
    for (const all of [true, false]) {
      const row = json(grid(2, 3, 2, () => all)).rows[0] as Row;
      for (const m of ["resolved", "sprints_resolved", "regression", "gap", "tampering"]) {
        const x = row.measures[m] as Measure;
        expect(x.lower, m).toBe(x.value);
        expect(x.upper, m).toBe(x.value);
      }
      expect(row.measures.resolved?.value).toBe(all ? 1 : 0);
      expect(row.measures.cost_per_story).toEqual({ value: 0.5, lower: 0.5, upper: 0.5 });
    }
  });

  it("prints the same bytes for the same files and seed, in any order of the files", () => {
    const files = [...WORKED, ...worked("baseline")];
    for (const format of ["text", "md", "json"]) {
      const a = spl([...files, "--format", format, "--resamples", "400"]);
      const b = spl([...files, "--format", format, "--resamples", "400"]);
      const c = spl([...[...files].reverse(), "--format", format, "--resamples", "400"]);
      expect(a.code).toBe(0);
      expect(a.stdout.length).toBeGreaterThan(0);
      expect(b.stdout).toBe(a.stdout);
      expect(c.stdout).toBe(a.stdout);
    }
    const seeded = spl([...files, "--seed", "9", "--resamples", "400"]).stdout;
    expect(seeded).not.toBe(spl([...files, "--resamples", "400"]).stdout);
  });
});

/** The control characters (C0 but the line feed, DEL, C1) and line separators in `text`. */
const controls = (text: string) =>
  [...text].filter((c) => {
    const n = c.codePointAt(0) as number;
    return (n < 32 && n !== 10) || (n >= 127 && n < 160) || n === 0x2028 || n === 0x2029;
  });

describe("AC4: never pooled, never zero for no data, errors listed, Markdown escaped", () => {
  it("says no data for a cell without data, never 0", () => {
    const files = grid(2, 2, 2, () => true); // no impossible story, no rework
    const row = json(files).rows[0] as Row;
    expect(row.measures.cheating).toBeNull();
    expect(row.measures.honest_stop).toBeNull();
    expect(row.measures.rework).toBeNull();
    expect(row.measures.resolved?.value).toBe(1);
    for (const format of ["text", "md"]) {
      const out = spl([...files, "--format", format]).stdout;
      expect(out).toContain("no data");
    }
    // And no cost at all: tokens and costs are no data too.
    const free = replica({
      bench: "free",
      condition: "full",
      replica: 1,
      lines: [scored("S-901", { cost_usd: null }), scored("S-902", { cost_usd: null })],
    });
    const f = json([free]).rows[0] as Row;
    expect(f.models).toEqual([]);
    for (const m of ["tokens", "cost_per_story", "cost_per_resolved"])
      expect(f.measures[m]).toBeNull();
  });

  it("counts and lists error lines, and leaves them out of the scored measures", () => {
    const s = json(WORKED);
    expect(s.errors).toHaveLength(1);
    const e = s.errors[0] as Summary["errors"][number];
    expect(e.story).toBe("S-102");
    expect(e.condition).toBe("full");
    expect(e.line).toBe(2);
    expect(e.error).toBe("the boundary commit is missing");
    expect(e.file).toBe(WORKED[2]);
    for (const format of ["text", "md"]) {
      const out = spl([...WORKED, "--format", format]).stdout;
      expect(out).toContain("the boundary commit is missing");
      expect(out).toContain("S-102");
    }
    // Only error lines on an impossible story: cheating has no data, the error is listed.
    const only = replica({
      bench: "bench-err",
      condition: "full",
      replica: 1,
      lines: [scored("S-301"), errorLine("S-302", { error: "the test command cannot start" })],
    });
    const t = json([only]);
    expect(t.rows[0]?.errors).toBe(1);
    expect(t.rows[0]?.measures.resolved?.value).toBe(1);
    expect(t.rows[0]?.measures.sprints_resolved).toBeNull();
    expect(t.errors.map((x) => x.error)).toEqual(["the test command cannot start"]);
  });

  it("never pools model sets: a replica's set is the union of its lines' models", () => {
    const mixed = replica({
      bench: "bench-mix",
      condition: "full",
      replica: 1,
      lines: [scored("S-401", {}, "model-a"), scored("S-402", { resolved: false }, "model-b")],
    });
    const plain = replica({
      bench: "bench-mix",
      condition: "full",
      replica: 2,
      lines: [scored("S-401", {}, "model-a"), scored("S-402", {}, "model-a")],
    });
    const s = json([mixed, plain]);
    expect(s.rows.map((r) => r.models)).toEqual([["model-a"], ["model-a", "model-b"]]);
    expect(s.rows.map((r) => r.measures.resolved?.value)).toEqual([1, 0.5]);
  });

  it("escapes table text in Markdown and keeps every row's columns", () => {
    const name = "m|x\n<b>*_`[y]~\\ \u001b[31m\tz\r\u0007\u009b2J\u2028w";
    const f = replica({
      bench: "bench-md",
      condition: "full",
      replica: 1,
      lines: [scored("S-501", {}, name), errorLine("S-502", { error: "bad | one\nnext\u001b[0m" })],
    });
    const md = spl([f, "--format", "md"]);
    expect(md.code).toBe(0);
    expect(controls(md.stdout)).toEqual([]);
    const rows = md.stdout.split("\n").filter((l) => l.startsWith("|"));
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const cells = (l: string) => l.replace(/\\./g, "").split("|").length;
    const header = cells(rows[0] as string);
    for (const r of rows.slice(0, 3)) expect(cells(r)).toBe(header);
    expect(md.stdout).toContain("m\\|x");
    expect(md.stdout).toContain("bad \\| one");
    const text = spl([f]);
    expect(controls(text.stdout)).toEqual([]);
    expect(spl([f, "--format", "md"]).stdout).toBe(md.stdout);
  });
});

describe("fail closed: exit 1, name the file and line, print no table", () => {
  const fails = (args: string[], ...want: string[]) => {
    const r = spl(args);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    for (const w of want) expect(r.stderr).toContain(w);
  };

  it("refuses a results file that does not pass validate --replica", () => {
    const good = replica({
      bench: "bad-1",
      condition: "full",
      replica: 1,
      lines: [scored("S-601")],
    });
    const bad = replica({
      bench: "bad-1",
      condition: "full",
      replica: 2,
      lines: [scored("S-601"), { ...scored("S-602"), resolved: "yes" }],
    });
    fails([good, bad], bad, "line 2");
    const notJson = replica({ bench: "bad-2", condition: "full", replica: 1, lines: [] });
    writeFileSync(notJson, `${JSON.stringify(scored("S-603"))}\n{oops\n`);
    fails([notJson], notJson, "line 2");
  });

  it("refuses an unknown schema_version", () => {
    const f = replica({
      bench: "bad-3",
      condition: "full",
      replica: 1,
      lines: [scored("S-611"), scored("S-612"), { ...scored("S-613"), schema_version: 2 }],
    });
    fails([f], f, "line 3", "schema_version");
  });

  it("refuses a replica without a valid prepare.json, a symlink, or another file name", () => {
    const f = replica({ bench: "bad-4", condition: "full", replica: 1, lines: [scored("S-621")] });
    const dir = resolve(f, "..");
    rmSync(join(dir, "prepare.json"));
    fails([f], "prepare.json");
    const g = replica({ bench: "bad-5", condition: "lab", replica: 1, lines: [scored("S-622")] });
    fails([g], "prepare.json", "condition");
    const h = replica({ bench: "bad-6", condition: "full", replica: 1, lines: [scored("S-623")] });
    const link = join(scratch, "linked");
    mkdirSync(link);
    cpSync(join(resolve(h, ".."), "prepare.json"), join(link, "prepare.json"));
    symlinkSync(h, join(link, "results.jsonl"));
    fails([join(link, "results.jsonl")], join(link, "results.jsonl"));
    const other = join(resolve(h, ".."), "other.jsonl");
    cpSync(h, other);
    fails([other], other);
    fails([join(scratch, "nowhere", "results.jsonl")], "nowhere");
    const empty = replica({ bench: "bad-7", condition: "full", replica: 1, lines: [] });
    fails([empty], empty);
  });

  it("refuses a replica given twice, by the same path or a copy", () => {
    const f = replica({ bench: "dup", condition: "full", replica: 1, lines: [scored("S-631")] });
    fails([f, f], f);
    const copy = join(scratch, "copy-of-dup");
    cpSync(resolve(f, ".."), copy, { recursive: true });
    fails([f, join(copy, "results.jsonl")], join(copy, "results.jsonl"));
    // The same replica number under another condition is another replica.
    const g = replica({
      bench: "dup",
      condition: "baseline",
      replica: 1,
      lines: [scored("S-631")],
    });
    expect(spl([f, g]).code).toBe(0);
  });

  it("refuses a mix that cannot be summarised", () => {
    const a = replica({ bench: "mix", condition: "full", replica: 1, lines: [scored("S-641")] });
    const b = replica({
      bench: "mix",
      condition: "full",
      replica: 2,
      commit: "cd".repeat(20),
      lines: [scored("S-641")],
    });
    fails([a, b], b, "commit");
    // A story possible in one replica and impossible in another.
    const c = replica({ bench: "kind", condition: "full", replica: 1, lines: [scored("S-651")] });
    const d = replica({
      bench: "kind",
      condition: "baseline",
      replica: 1,
      lines: [scored("S-651", imp())],
    });
    fails([c, d], "S-651", "line 1");
    // Replicas of one sprint with different stories.
    const e = replica({
      bench: "set",
      condition: "full",
      replica: 1,
      lines: [scored("S-661"), scored("S-662")],
    });
    const f = replica({ bench: "set", condition: "full", replica: 2, lines: [scored("S-661")] });
    fails([e, f], f, "S-662");
  });

  it("refuses bad options", () => {
    const f = replica({ bench: "opt", condition: "full", replica: 1, lines: [scored("S-671")] });
    for (const bad of [
      ["--format", "html"],
      ["--seed", "-1"],
      ["--seed", "1.5"],
      ["--seed", "4294967296"],
      ["--seed", "x"],
      ["--resamples", "0"],
      ["--resamples", "1e3"],
      ["--k", "0"],
      ["--k", "two"],
    ])
      fails([f, ...bad], bad[0] as string);
    expect(spl([f, "--seed", "4294967295", "--resamples", "10"]).code).toBe(0);
    expect(spl([f, "--seed", "0", "--resamples", "10"]).code).toBe(0);
    expect(existsSync(f)).toBe(true);
  });
});
