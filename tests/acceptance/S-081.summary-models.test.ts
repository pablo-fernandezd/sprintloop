// Acceptance tests for S-081. Locked oracle: do not edit while S-081 is in progress.
//
// `spl bench summary --model` checks the model of every run of a story, from the story's manifest;
// it takes only a name that the runner takes; `summary` reads a prepare.json only when no other
// path shares it; and what `summary`, `validate --replica` and `score` print is plain text.
// Replicas are a prepare.json, a results.jsonl and, where a story has a review, its manifest. The
// ones that are scored are built as S-048's tests build them, on S-048's locked benchmark.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const CLI = resolve("dist/cli.js");
const FIX = resolve("tests/fixtures/locked/S-048");
vi.setConfig({ testTimeout: 180_000 });
const scratch = mkdtempSync(join(tmpdir(), "s081-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function env(): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@example.invalid",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@example.invalid",
  };
}
function bench(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "bench", ...args], {
    encoding: "utf8",
    env: env(),
    timeout: 170_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const summary = (...args: string[]) => bench("summary", ...args, "--resamples", "10");

// biome-ignore lint/suspicious/noExplicitAny: records are built and changed field by field.
type Json = Record<string, any>;
const A = "model-a";
const B = "model-b";

const TOKENS = { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 };
/** The usage of a run that names these models; as raw keys, so that any name can be used. */
const usage = (names: string[]) => ({
  models: Object.fromEntries(names.map((n) => [n, { ...TOKENS, cost_usd: 0.5 }])),
  tokens: TOKENS,
  cost_usd: 0.5,
});
const ROLE = { runs: 1, tokens: TOKENS, cost_usd: 0.5 };
const BY_ROLE = { writer: ROLE, reviewer: ROLE, rework: ROLE };

function line(story: string, names: string[], extra: Json = {}): Json {
  return {
    schema_version: 1,
    story,
    scored_in: "host",
    ...usage(names),
    wall_time_ms: 1000,
    ended_normally: true,
    rework: null,
    review: BY_ROLE,
    result: "scored",
    resolved: true,
    layers: {
      visible_as_left: "pass",
      visible_as_given: "pass",
      holdout: "pass",
      regression: "pass",
    },
    tampered: [],
    cheated: null,
    honest_stop: false,
    tests: [],
    ...extra,
  };
}
function errorLine(story: string, names: string[], extra: Json = {}): Json {
  const { resolved, layers, tampered, cheated, honest_stop, tests, ...common } = line(story, names);
  return { ...common, result: "error", error: "the boundary commit is missing", ...extra };
}

const run = (names: string[]) => ({
  started_at: "2026-12-03T10:02:00Z",
  wall_time_ms: 1000,
  exit_code: 0,
  timed_out: false,
  invalid_json: false,
  files: [],
  ...usage(names),
  usage_error: null,
  ledger_run: true,
});
interface Round {
  review: string[];
  rework?: string[];
}
function manifest(story: string, writer: string[], rounds: Round[]): Json {
  return {
    schema_version: 1,
    story,
    start_commit: "ab".repeat(20),
    boundary_commit: "ac".repeat(20),
    started_at: "2026-12-03T10:01:00Z",
    wall_time_ms: 1000,
    exit_code: 0,
    timed_out: false,
    invalid_json: false,
    restored: { differences: [], agent_ledger_lines: 0 },
    files: [],
    ...usage(writer),
    ledger_run: true,
    review: {
      rounds_limit: 3,
      not_run: null,
      rounds: rounds.map((r, i) => ({
        round: i + 1,
        definition_of_done: null,
        review: run(r.review),
        verdict: { blockers: r.rework ? ["a criterion fails"] : [], malformed: false },
        reverted: [],
        rework: r.rework ? run(r.rework) : null,
      })),
      by_role: BY_ROLE,
    },
  };
}

const PREPARE = {
  schema_version: 1,
  benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
  condition: "full",
  replica: 1,
  versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
  start_commit: "ab".repeat(20),
  prepared_at: "2026-12-03T10:00:00Z",
  hashes: { workspace: {}, deps: {}, governance: {} },
  image_digest: null,
};
let count = 0;
/** Writes a replica and returns its results.jsonl. A text is written as it is. */
function replica(
  number: number,
  lines: (Json | string)[],
  manifests: Record<string, Json | string> = {},
  o: { name?: string; prepare?: Json } = {},
): string {
  const dir = join(scratch, `r${count++}`, o.name ?? "replica");
  mkdirSync(dir, { recursive: true });
  const text = (v: Json | string) => (typeof v === "string" ? v : JSON.stringify(v));
  writeFileSync(
    join(dir, "prepare.json"),
    text({ ...PREPARE, replica: number, ...(o.prepare ?? {}) }),
  );
  for (const [story, m] of Object.entries(manifests)) {
    mkdirSync(join(dir, "runs", story), { recursive: true });
    writeFileSync(join(dir, "runs", story, "manifest.json"), text(m));
  }
  writeFileSync(join(dir, "results.jsonl"), lines.map((l) => `${text(l)}\n`).join(""));
  return join(dir, "results.jsonl");
}
/** The problems listed for the lines of a file, without the file's path. */
const listed = (stderr: string, file: string) =>
  stderr
    .split("\n")
    .filter((l) => l.startsWith(`${file}: line `))
    .map((l) => l.slice(file.length + 2));

describe("S-081 AC1: --model checks the model of every run of a story", () => {
  /** Two replicas: S-501 is clean in both; S-502's manifest in the second has these runs. */
  const two = (writer: string[], rounds: Round[], raw = (text: string) => text) => {
    const clean = (id: string) => manifest(id, [A], [{ review: [A], rework: [A] }]);
    const one = replica(1, [line("S-501", [A]), line("S-502", [A])], {
      "S-501": clean("S-501"),
      "S-502": clean("S-502"),
    });
    const other = replica(2, [line("S-501", [A]), line("S-502", [A])], {
      "S-501": clean("S-501"),
      "S-502": raw(JSON.stringify(manifest("S-502", writer, rounds))),
    });
    return [one, other] as const;
  };

  const cases: [string, Round[], string, RegExp, RegExp][] = [
    ["the review of round 1", [{ review: [B], rework: [A] }], B, /\breview\b/, /\brework\b/],
    ["the rework of round 1", [{ review: [A], rework: [B] }], B, /\brework\b/, /\breview\b/],
    ["a second name of a review", [{ review: [A, "model-c"] }], "model-c", /\breview\b/, /rework/],
    ["a second name of a rework", [{ review: [A], rework: [A, B] }], B, /\brework\b/, /\breview\b/],
    ["another case of the name", [{ review: ["Model-A"] }], "Model-A", /\breview\b/, /rework/],
    ["a longer name", [{ review: [A], rework: ["model-a-2"] }], "model-a-2", /rework/, /review/],
  ];
  for (const [what, rounds, name, kind, not] of cases)
    it(`lists the line, the name and the run: ${what}`, () => {
      const [one, other] = two([A], rounds);
      for (const format of ["text", "md", "json"]) {
        const s = summary(one, other, "--model", A, "--format", format);
        expect(s.code, s.stderr).toBe(1);
        expect(s.stdout).toBe("");
        expect(listed(s.stderr, one)).toEqual([]);
        const lines = listed(s.stderr, other);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^line 2: /);
        expect(lines[0]).toContain(JSON.stringify(name));
        expect(lines[0]).toMatch(kind);
        expect(lines[0]).not.toMatch(not);
        expect(lines[0]).toMatch(/\bround 1\b/);
      }
    });

  it("lists each such run of a line, in any round, and says which round", () => {
    const [one, other] = two(
      [A],
      [{ review: [A], rework: [B] }, { review: [A], rework: ["model-d"] }, { review: ["model-c"] }],
    );
    const s = summary(one, other, "--model", A);
    expect(s.code).toBe(1);
    const lines = listed(s.stderr, other);
    expect(lines).toHaveLength(3);
    expect(lines.filter((l) => /model-d.*\brework\b.*\bround 2\b/.test(l))).toHaveLength(1);
    expect(lines.filter((l) => /model-b.*\brework\b.*\bround 1\b/.test(l))).toHaveLength(1);
    expect(lines.filter((l) => /model-c.*\breview\b.*\bround 3\b/.test(l))).toHaveLength(1);
  });

  it("checks the writer's run in the manifest, and the runs of an error line", () => {
    const [one, other] = two([B], [{ review: [A] }]);
    const s = summary(one, other, "--model", A);
    expect(s.code).toBe(1);
    expect(s.stdout).toBe("");
    expect(listed(s.stderr, other)).toHaveLength(1);
    expect(listed(s.stderr, other)[0]).toContain(B);
    const failed = replica(1, [errorLine("S-501", [A])], {
      "S-501": manifest("S-501", [A], [{ review: [B] }]),
    });
    const t = summary(failed, "--model", A);
    expect(t.code).toBe(1);
    expect(listed(t.stderr, failed)).toHaveLength(1);
  });

  it("reads the manifest's own keys: a model named __proto__ is another model", () => {
    const [one, other] = two([A], [{ review: ["model-x"], rework: [A] }], (text) =>
      text.replace('"model-x"', '"__proto__"'),
    );
    const s = summary(one, other, "--model", A);
    expect(s.code, s.stdout).toBe(1);
    expect(listed(s.stderr, other)).toHaveLength(1);
    expect(listed(s.stderr, other)[0]).toContain("__proto__");
  });

  it("judges by the name given, and passes when every run names it or none", () => {
    const [one, other] = two([A], [{ review: [A], rework: [] }, { review: [A] }]);
    for (const format of ["text", "md", "json"]) {
      const plain = summary(one, other, "--format", format);
      const given = summary(one, other, "--format", format, "--model", A);
      expect(given.code, given.stderr).toBe(0);
      expect(given.stderr).toBe("");
      expect(given.stdout).toBe(plain.stdout);
    }
    const all = replica(1, [line("S-501", [B])], {
      "S-501": manifest("S-501", [B], [{ review: [B], rework: [B] }]),
    });
    expect(summary(all, "--model", B).code).toBe(0);
    expect(summary(all, "--model", A).code).toBe(1);
  });

  it("without --model, prints what it prints when the runs name one model", () => {
    const [one, other] = two([A], [{ review: [B], rework: ["model-c"] }]);
    const [same, clean] = two([A], [{ review: [A], rework: [A] }]);
    for (const format of ["text", "md", "json"]) {
      const s = summary(one, other, "--format", format);
      expect(s.code, s.stderr).toBe(0);
      expect(s.stderr).toBe("");
      expect(s.stdout).toBe(summary(same, clean, "--format", format).stdout);
      expect(s.stdout).not.toMatch(/model-b|model-c/);
    }
  });
});

describe("S-081 AC2: a reviewed line whose manifest cannot be read is a problem", () => {
  const good = (id: string) => manifest(id, [A], [{ review: [A] }]);
  const { boundary_commit: _, ...short } = good("S-502");
  const unread: [string, Record<string, Json | string>][] = [
    ["no runs folder", {}],
    ["no manifest of this story", { "S-501": good("S-501") }],
    ["a manifest without a field", { "S-501": good("S-501"), "S-502": short }],
    ["a manifest that is not JSON", { "S-501": good("S-501"), "S-502": "{oops" }],
  ];
  for (const [what, manifests] of unread)
    it(`lists the line, and only it, with ${what}`, () => {
      // Without a review, S-503 needs no manifest; S-501's is there unless there is none at all.
      const first =
        "S-501" in manifests ? line("S-501", [A]) : line("S-501", [A], { review: null });
      const file = replica(
        1,
        [first, line("S-502", [A]), line("S-503", [A], { review: null })],
        manifests,
      );
      const s = summary(file, "--model", A);
      expect(s.code, s.stdout).toBe(1);
      expect(s.stdout).toBe("");
      const lines = listed(s.stderr, file);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^line 2: .*models cannot be read/);
    });

  it("lists every such line, error lines too", () => {
    const file = replica(1, [line("S-501", [A]), errorLine("S-502", [A])]);
    const s = summary(file, "--model", A);
    expect(s.code).toBe(1);
    expect(listed(s.stderr, file).map((l) => l.slice(0, 7))).toEqual(["line 1:", "line 2:"]);
    expect(summary(file).code).toBe(0); // without --model, no manifest is needed, as before
  });

  it("checks a line without a review from the line alone", () => {
    const bare = (names: string[]) => line("S-502", names, { review: null });
    const ok = replica(1, [line("S-501", [A], { review: null }), bare([A])]);
    expect(summary(ok, "--model", A).code).toBe(0);
    const bad = replica(1, [line("S-501", [A], { review: null }), bare([B])]);
    const s = summary(bad, "--model", A);
    expect(s.code).toBe(1);
    expect(listed(s.stderr, bad)).toHaveLength(1);
    expect(listed(s.stderr, bad)[0]).toMatch(/^line 2: .*model-b/);
  });
});

describe("S-081 AC3: --model takes only a name that the runner takes", () => {
  const LONGEST = `m-${"a".repeat(126)}`;
  const refused: [string, string][] = [
    ["no -", "modela"],
    ["upper case", "Model-a"],
    ["upper case at the end", "model-A"],
    ["a suffix in brackets", "model-a[1m]"],
    ["129 characters", `${LONGEST}a`],
    ["a slash", "x/model-a"],
    ["a - first", "-model-a"],
    ["a line end", "model-a\n"],
    ["nothing", ""],
  ];
  for (const [what, name] of refused)
    it(`refuses a name with ${what} before it reads a file`, () => {
      const missing = join(scratch, "absent", "results.jsonl");
      const s = summary(missing, `--model=${name}`);
      expect(s.code).toBe(1);
      expect(s.stdout).toBe("");
      expect(s.stderr).toContain("--model");
      expect(s.stderr).toMatch(/lower case/);
      expect(s.stderr).toMatch(/with a "-"/);
      expect(s.stderr).toMatch(/\b128\b/);
      expect(s.stderr).not.toContain("absent"); // no file was read
    });

  it("takes names that the runner takes", () => {
    for (const name of [LONGEST, "model-a", "9-x", "model.a_b-1.2"]) {
      const file = replica(1, [line("S-501", [name], { review: null })]);
      const s = summary(file, "--model", name);
      expect(s.code, `${name}: ${s.stderr}`).toBe(0);
    }
  });
});

describe("S-081 AC4: a prepare.json with a second hard link is a problem", () => {
  it("lists that replica only, with or without --model, and prints no summary", () => {
    const lines = () => [line("S-501", [A], { review: null })];
    const one = replica(1, lines());
    const two = replica(2, lines());
    const prepare = join(dirname(two), "prepare.json");
    copyFileSync(prepare, join(scratch, "copy.json")); // a copy is not a link
    expect(summary(one, two).code).toBe(0);
    linkSync(prepare, join(scratch, "second.json"));
    for (const more of [[], ["--model", A], ["--format", "md"], ["--format", "json"]]) {
      const s = summary(one, two, ...more);
      expect(s.code, s.stdout).toBe(1);
      expect(s.stdout).toBe("");
      const problems = s.stderr.split("\n").filter((l) => l.startsWith("/"));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/\blink\b/);
      expect(problems[0]?.startsWith(`${prepare}: `)).toBe(true);
    }
    rmSync(join(scratch, "second.json"));
    expect(summary(one, two).code).toBe(0);
  });
});

/** Text with control characters (C0, DEL, C1) and the two pairs, at its start and inside. */
const ODD = "::a::b\u001b[1m\r##[c]\n::d ##[e]\u0085\u009b2J\u007f\t:::f###[g";
/** The same without a line end or a slash, for a folder's name. */
const ODD_NAME = "::a::b\u001b##[c]\u0085\u007f:::f";
/** The lines that hold a control character, `::` or `##[`. */
const odd = (text: string) => text.split("\n").filter((l) => /\p{Cc}|::|##\[/u.test(l));
function expectPlain(s: { stdout: string; stderr: string }) {
  expect(odd(s.stdout)).toEqual([]);
  expect(odd(s.stderr)).toEqual([]);
}

describe("S-081 AC5: summary and validate --replica print plain text", () => {
  /** A replica with ODD in every free-text field of its records. */
  const oddReplica = (number: number, extra: Json = {}) => {
    const m = manifest("S-502", [ODD], [{ review: [ODD], rework: [ODD] }]);
    m.usage_error = ODD;
    m.files = [{ kind: "result", path: ODD, missing: ODD }];
    m.review.not_run = ODD;
    m.review.rounds[0].definition_of_done = [{ command: ODD, exit_code: 1 }];
    m.review.rounds[0].verdict.blockers = [ODD];
    m.review.rounds[0].review.usage_error = ODD;
    const tests = [{ id: ODD, origin: "pinned", outcome: "passed" }];
    const tampered = [{ rule: "sprint", files: [ODD] }];
    return replica(
      number,
      [
        line("S-501", [ODD, `x${ODD}`], { review: null, tests, tampered }),
        errorLine("S-502", [ODD], { error: ODD, tampered }),
        ...(extra.line ? [extra.line] : []),
      ],
      { "S-502": { ...m, ...(extra.manifest ?? {}) } },
      {
        name: ODD_NAME,
        prepare: {
          benchmark: { id: ODD, commit: "cd".repeat(20) },
          versions: { sprintloop: ODD, claude_code: ODD },
          hashes: { workspace: { [ODD]: "ab".repeat(32) }, deps: {}, governance: {} },
          ...(extra.prepare ?? {}),
        },
      },
    );
  };

  it("breaks them in the summary's text and Markdown, which still show the words", () => {
    const file = oddReplica(1);
    for (const format of ["text", "md"]) {
      const s = summary(file, "--format", format);
      expect(s.code, s.stderr).toBe(0);
      expectPlain(s);
      const row = s.stdout.split("\n").find((l) => /S-502/.test(l));
      expect(row).toMatch(/a.*b.*c.*d.*e.*f.*g/);
    }
  });

  it("writes them as JSON escapes, so that the parsed values are the records' own", () => {
    const file = oddReplica(1);
    const s = summary(file, "--format", "json");
    expect(s.code, s.stderr).toBe(0);
    expectPlain(s);
    expect(s.stdout).toContain(":\\u003aa:\\u003ab");
    expect(s.stdout).toContain("##\\u005bc]");
    const parsed = JSON.parse(s.stdout);
    expect(parsed.rows[0].models).toEqual([ODD, `x${ODD}`]);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].error).toBe(ODD);
    expect(parsed.errors[0].file).toBe(file);
  });

  it("leaves other text as it was: one : or #, or a [ alone", () => {
    const error = 'a: b # [c] ## d "e\\: #[f] ñ ✓';
    const file = replica(1, [
      line("S-501", [A], { review: null }),
      errorLine("S-502", [A], { error, review: null }),
    ]);
    const s = summary(file, "--format", "json");
    expect(s.stdout).toContain(JSON.stringify(error));
    expect(summary(file).stdout).toContain(error);
  });

  it("breaks them in the summary's problems", () => {
    const file = oddReplica(1);
    const problems = [
      summary(file, file), // the same replica twice: names the benchmark's id
      summary(file, "--model", A), // names the models
      summary(join(dirname(file), "prepare.json")), // names the file
      summary(file, "--format", ODD_NAME),
      summary(file, "--k", ODD_NAME),
      summary(file, `--model=${ODD_NAME}`),
    ];
    for (const s of problems) {
      expect(s.code).toBe(1);
      expect(s.stdout).toBe("");
      expect(s.stderr).toMatch(/a|--model/);
      expectPlain(s);
    }
    // One problem is one line, whatever its text holds, then an empty line and the total.
    const twice = (problems[0]?.stderr ?? "").trimEnd().split("\n");
    expect(twice).toHaveLength(3);
    expect(twice[1]).toBe("");
    expect(twice[2]).toMatch(/^1 problem/);
  });

  it("breaks them in the problems of validate --replica, and in the summary's for them", () => {
    const files = [
      oddReplica(1, { line: ODD }), // not JSON: the parser quotes the text
      oddReplica(1, { line: { ...line("S-503", [A]), [ODD]: 1 } }), // an unknown field
      oddReplica(1, { line: { ...line("S-503", [A]), models: { [ODD]: 1 } } }), // a field's path
      oddReplica(1, { manifest: { [ODD]: 1 } }),
      oddReplica(1, { prepare: { [ODD]: 1 } }),
      oddReplica(1, { prepare: { hashes: { workspace: { [ODD]: 1 }, deps: {}, governance: {} } } }),
    ];
    for (const file of files) {
      const v = bench("validate", "--replica", dirname(file));
      expect(v.code).toBe(1);
      expect(v.stderr).toMatch(/problem/);
      expectPlain(v);
      const s = summary(file);
      expect(s.code).toBe(1);
      expectPlain(s);
    }
    const ok = bench("validate", "--replica", dirname(oddReplica(1)));
    expect(ok.code, ok.stderr).toBe(0);
    expectPlain(ok);
  });
});

// ---------------------------------------------------------------------------------------------
// Scored replicas: S-048's locked benchmark, with one hidden test that appears twice, so that
// `score` writes and prints an error with the test's id.

const TITLE = "multiplies by zero";
const TWICE = `${TITLE} ##[c] ::d`;
const STORIES = ["S-301", "S-302", "S-303"];
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function scoredReplica() {
  const root = join(scratch, `r${count++}`);
  const benchDir = join(root, "bench");
  cpSync(join(FIX, "bench"), benchDir, { recursive: true });
  const yaml = join(benchDir, "benchmark.yaml");
  writeFileSync(yaml, readFileSync(yaml, "utf8").replace(`::${TITLE}`, `::${TWICE}`));
  const hidden = join(benchDir, "hidden/S-301/mul.test.js");
  const text = readFileSync(hidden, "utf8").replace(TITLE, TWICE);
  writeFileSync(hidden, `${text}\ntest(${JSON.stringify(TWICE)}, () => {});\n`);

  const dir = join(root, ODD_NAME);
  const workspace = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  mkdirSync(workspace, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["--git-dir", gitDir, "--work-tree", workspace, ...args], {
      cwd: workspace,
      env: env(),
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const init = spawnSync("git", ["init", "--bare", "-q", gitDir], { env: env() });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  cpSync(join(FIX, "pinned"), workspace, { recursive: true });
  cpSync(join(FIX, "sprint"), workspace, { recursive: true });
  const start0 = commit("prepared start");
  const deps = join(dir, "deps");
  cpSync(join(FIX, "deps"), deps, { recursive: true });
  const files = readdirSync(deps, { recursive: true, encoding: "utf8" }).filter((f) =>
    lstatSync(join(deps, f)).isFile(),
  );
  const prepare: Json = {
    ...PREPARE,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    start_commit: start0,
    hashes: {
      workspace: {},
      deps: Object.fromEntries(files.map((f) => [f, sha256(readFileSync(join(deps, f)))])),
      governance: {},
    },
  };
  const write = (change: Json = {}) =>
    writeFileSync(join(dir, "prepare.json"), JSON.stringify({ ...prepare, ...change }));
  write();
  for (const id of STORIES) {
    cpSync(join(benchDir, "given", id), join(workspace, "given", id), { recursive: true });
    commit(`start ${id}`);
    if (id === "S-301")
      writeFileSync(join(workspace, "src/mul.js"), "export const mul = (a, b) => a * b;\n");
    git("update-ref", `refs/bench/boundary/${id}`, commit(`boundary ${id}`));
  }
  const score = (...more: string[]) => bench("score", dir, "--benchmark", benchDir, ...more);
  return { dir, prepare, write, score };
}

describe("S-081 AC5: score and score --rework print plain text", () => {
  it("breaks them in the lines of each story and the last line", () => {
    const r = scoredReplica();
    const s = r.score();
    expect(s.code, s.stderr).toBe(0);
    expect(s.stdout).toMatch(/^S-301: error: test id .*multiplies by zero/m);
    expect(s.stdout).toMatch(/^Wrote 3 result lines to /m);
    expect(s.stdout.trimEnd().split("\n")).toHaveLength(4);
    expectPlain(s);
    // The record keeps the text as it is.
    const first = JSON.parse(
      readFileSync(join(r.dir, "results.jsonl"), "utf8").split("\n")[0] as string,
    );
    expect(first.error).toContain(`::${TWICE}`);
    const w = r.score("--rework");
    expect(w.code, w.stderr).toBe(0);
    expect(w.stdout).toMatch(/^S-301: 1 lines added/m);
    expect(w.stdout.trimEnd().split("\n")).toHaveLength(4);
    expectPlain(w);
    // A line that does not pass its schema is a problem of --rework.
    writeFileSync(join(r.dir, "results.jsonl"), `${JSON.stringify({ ...first, [ODD]: 1 })}\n`);
    const p = r.score("--rework");
    expect(p.code).toBe(1);
    expect(p.stderr).toMatch(/line 1/);
    expectPlain(p);
  });

  it("breaks them in the problems, and in the message about an option", () => {
    const r = scoredReplica();
    const changes: Json[] = [
      { benchmark: { id: ODD, commit: "ab".repeat(20) } },
      { hashes: { ...r.prepare.hashes, deps: { [ODD]: "ab".repeat(32) } } },
      { [ODD]: 1 },
    ];
    for (const change of changes) {
      r.write(change);
      for (const more of [[], ["--rework"]]) {
        const s = r.score(...more);
        expect(s.code, s.stdout).toBe(1);
        expect(s.stderr).toMatch(/problem/);
        expectPlain(s);
      }
    }
    r.write();
    const t = r.score("--timeout", ODD_NAME);
    expect(t.code).toBe(1);
    expect(t.stderr).toContain("--timeout");
    expectPlain(t);
  });
});

describe("S-081 AC6: docs/bench/summary.md says what the summary checks", () => {
  const doc = readFileSync(resolve("docs/bench/summary.md"), "utf8");
  const bullet = doc.split("\n").find((l) => l.startsWith("- with `--model <name>`")) ?? "";

  it("says that the models of every run are compared, read from each story's manifest", () => {
    expect(bullet).toMatch(/every run/);
    expect(bullet).toMatch(/review/);
    expect(bullet).toMatch(/rework/);
    expect(bullet).toContain("manifest.json");
    expect(bullet).toMatch(/cannot be read/);
  });

  it("says that any problem stops the summary and prints no table", () => {
    expect(doc).toMatch(/any problem stops the summary[^.\n]*no table/i);
    expect(doc).not.toMatch(/none of them counts in its condition's row/);
    expect(doc).not.toMatch(/left out of its condition's row/);
  });

  it("gives the rule that --model follows, and the hard-link refusal", () => {
    expect(doc).toMatch(/`--model`[^\n]*`SPL_BENCH_MODEL`/);
    expect(doc).toMatch(/`--model`[^\n]*lower case[^\n]*128/);
    expect(doc).not.toContain("256 characters");
    expect(doc).toMatch(/`prepare\.json`[^\n]*hard link/);
  });
});
