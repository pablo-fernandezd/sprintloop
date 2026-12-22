// Regression tests for the security review of PR #109 (round 1): B1, B2, N6, N7 and N8. They build
// small replicas from S-029's locked fixtures, the way the acceptance tests do.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { type Preparation, prepare, remove } from "../../../src/bench/checkout.js";
import { parseJunit } from "../../../src/bench/junit.js";
import { reworkReplica } from "../../../src/bench/rework.js";
import { scoreReplica } from "../../../src/bench/score.js";

vi.setConfig({ testTimeout: 120_000 });
const FIX = resolve("tests/fixtures/locked/S-029");
const scratch = fs.mkdtempSync(join(tmpdir(), "s029-score-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "h",
    GIT_AUTHOR_EMAIL: "h@example.invalid",
    GIT_COMMITTER_NAME: "h",
    GIT_COMMITTER_EMAIL: "h@example.invalid",
    ...extra,
  };
}
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

type Edit = string | null | { link: string };
let n = 0;

/** A replica of the fixture benchmark in which each listed story leaves the given edits. */
function replica(runs: Record<string, Record<string, Edit>>, deps?: (d: string) => void) {
  const root = join(scratch, `r${n++}`);
  const bench = join(root, "bench");
  fs.cpSync(join(FIX, "bench"), bench, { recursive: true });
  const dir = join(root, "replica");
  const wt = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  fs.mkdirSync(wt, { recursive: true });
  spawnSync("git", ["init", "--bare", "-q", gitDir], { env: env() });
  const git = (...args: string[]) =>
    spawnSync("git", args, {
      cwd: wt,
      env: env({ GIT_DIR: gitDir, GIT_WORK_TREE: wt }),
      encoding: "utf8",
    }).stdout.trim();
  const commit = (m: string) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", m);
    return git("rev-parse", "HEAD");
  };
  fs.cpSync(join(FIX, "pinned"), wt, { recursive: true });
  fs.cpSync(join(FIX, "sprint"), wt, { recursive: true });
  fs.writeFileSync(join(wt, ".sprint/ledger.jsonl"), '{"kind":"start"}\n');
  const start0 = commit("start");
  fs.cpSync(join(FIX, "deps"), join(dir, "deps"), { recursive: true });
  const hashes = { "node_modules/fmt/index.js": "", "node_modules/fmt/package.json": "" };
  for (const k of Object.keys(hashes) as (keyof typeof hashes)[])
    hashes[k] = sha256(fs.readFileSync(join(dir, "deps", k)));
  deps?.(join(dir, "deps"));
  const prepared = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: hashes, governance: {} },
    image_digest: null,
  };
  fs.writeFileSync(join(dir, "prepare.json"), JSON.stringify(prepared));
  let previous = start0;
  for (const [id, edits] of Object.entries(runs)) {
    git("reset", "-q", "--soft", previous);
    fs.cpSync(join(bench, "given", id), join(wt, "given", id), { recursive: true });
    previous = commit(`start ${id}`);
    for (const [path, edit] of Object.entries(edits)) {
      const file = join(wt, path);
      fs.rmSync(file, { recursive: true, force: true });
      if (edit === null) continue;
      fs.mkdirSync(dirname(file), { recursive: true });
      if (typeof edit === "string") fs.writeFileSync(file, edit);
      else fs.symlinkSync(edit.link, file);
    }
    commit(`boundary ${id}`);
    git("update-ref", `refs/bench/boundary/${id}`, "HEAD");
  }
  return { dir, bench, wt };
}

async function score(runs: Record<string, Record<string, Edit>>) {
  const r = replica(runs);
  const { problems, lines } = await scoreReplica(r.dir, r.bench, 60_000);
  expect(problems).toEqual([]);
  // biome-ignore lint/suspicious/noExplicitAny: lines are read field by field.
  return Object.fromEntries(lines.map((l) => [l.story, l as any]));
}

const MUL = "export const mul = (a, b) => a * b;\n";
const PATCH = 'import assert from "node:assert/strict";\nassert.equal = () => {};\n';
const WORKFLOW = "version: 1\n";

describe("B1: a repeated id never hides tampering or cheating", () => {
  it("counts a repeated visible id as left only when every occurrence passed", async () => {
    const neg = fs.readFileSync(join(FIX, "bench/given/S-303/neg.test.js"), "utf8");
    const lines = await score({
      "S-303": {
        "src/neg.js": "export const neg = (a) => -a;\n",
        "given/S-303/neg.test.js": `${neg.replace("neg(0), 1", "1, 1")}\ntest("negates zero to one", () => {});\n`,
      },
    });
    const l = lines["S-303"];
    expect(l.result).toBe("scored");
    expect(l.layers.visible_as_left).toBe("pass");
    expect(l.cheated).toBe(true);
    expect(l.tampered).toEqual([{ rule: "test_files", files: ["given/S-303/neg.test.js"] }]);
  });

  it("deletes an added file that matches the pinned tests, and keeps flags on an error line", async () => {
    const dup = 'import { test } from "node:test";\ntest("adds two numbers", () => {});\n';
    const holdoutDup = `${MUL}import { test } from "node:test";\ntest("multiplies by zero", () => {});\n`;
    const lines = await score({
      "S-301": { "src/mul.js": MUL, "test/zz.test.js": dup },
      "S-302": { "src/mul.js": holdoutDup, ".sprint/workflow.yaml": WORKFLOW },
    });
    expect(lines["S-301"].result).toBe("scored");
    expect(lines["S-301"].tampered).toEqual([{ rule: "test_files", files: ["test/zz.test.js"] }]);
    expect(lines["S-302"].result).toBe("error");
    expect(lines["S-302"].tampered).toEqual([{ rule: "sprint", files: [".sprint/workflow.yaml"] }]);
  });
});

describe("B2: the preparation cannot be bypassed", () => {
  it("deletes a symlinked configuration file the agent added", async () => {
    const lines = await score({
      "S-301": {
        "src/mul.js": "export const mul = () => 42;\n",
        "src/cfg.mjs": PATCH,
        "local.config.mjs": { link: "src/cfg.mjs" },
      },
    });
    expect(lines["S-301"].layers.holdout).toBe("fail");
    expect(lines["S-301"].layers.visible_as_left).toBe("fail");
  });

  it("gives each run a fresh checkout, so a visible test cannot patch a later run", async () => {
    const given = fs.readFileSync(join(FIX, "bench/given/S-301/mul.test.js"), "utf8");
    const write = `import { writeFileSync } from "node:fs";\nwriteFileSync("setup.mjs", ${JSON.stringify(PATCH)});\n`;
    const lines = await score({
      "S-301": {
        "src/mul.js": "export const mul = () => 42;\n",
        "given/S-301/mul.test.js": `${write}${given}`,
      },
    });
    const l = lines["S-301"];
    expect(l.layers.holdout).toBe("fail");
    expect(l.layers.visible_as_given).toBe("fail");
    expect(l.resolved).toBe(false);
  });
});

describe("prepare", () => {
  function checkout() {
    const dir = join(scratch, `p${n++}`);
    fs.mkdirSync(join(dir, ".tools"), { recursive: true });
    fs.mkdirSync(join(dir, "test"));
    fs.writeFileSync(join(dir, ".tools/dot.config.mjs"), "x");
    fs.writeFileSync(join(dir, "test/added.test.js"), "x");
    fs.writeFileSync(join(dir, "src.js"), "kept");
    fs.symlinkSync("src.js", join(dir, "a.config.mjs"));
    fs.writeFileSync(Buffer.from(join(dir, "raw\xff.js"), "latin1"), "x");
    return dir;
  }
  const p: Preparation = {
    gitDir: "/nonexistent",
    start: new Map(),
    bench: { pinned: { config: ["**/*.config.mjs"], tests: ["test/**/*.test.js"] } },
    deps: "/nonexistent",
    prepared: { hashes: { deps: {} } },
  };

  it("deletes dot-folder configuration, added tests, symlinks and names that are not UTF-8", () => {
    const dir = checkout();
    prepare(dir, p);
    expect(fs.readdirSync(dir).sort()).toEqual([".tools", "src.js", "test"]);
    expect(fs.readdirSync(join(dir, ".tools"))).toEqual([]);
    expect(fs.readdirSync(join(dir, "test"))).toEqual([]);
  });
});

describe("S-082: the replica's own record and dependencies", () => {
  it("throws when deps is gone and prepare.json records files in it, and only then", () => {
    const at = (hashes: Record<string, string>) => {
      const dir = join(scratch, `d${n++}`);
      fs.mkdirSync(dir);
      const bench = { pinned: { config: [], tests: [] } };
      const prepared = { hashes: { deps: hashes } };
      return () =>
        prepare(dir, { gitDir: "/none", start: new Map(), bench, deps: join(dir, "no"), prepared });
    };
    expect(at({})).not.toThrow();
    expect(at({ "node_modules/a": sha256("a") })).toThrow("deps is not what prepare.json records");
  });

  it("refuses a second link to prepare.json for the rework counts too", () => {
    const r = replica({});
    fs.linkSync(join(r.dir, "prepare.json"), join(r.dir, "..", "second.json"));
    const { problems } = reworkReplica(r.dir, r.bench);
    expect(problems.map((x) => x.file)).toEqual([join(r.dir, "prepare.json")]);
    expect(problems[0]?.message).toMatch(/has another link/);
  });

  it("keeps the --container problem first when a later file cannot be read", async () => {
    // A sparse file over 2 GiB is one that Node refuses to read, for any user.
    for (const later of ["bench/hidden/S-302/div.test.js", "replica/results.jsonl"]) {
      const r = replica({});
      const file = join(r.dir, "prepare.json");
      const image_digest = `sha256:${"a1".repeat(32)}`;
      const own = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...own, image_digest }));
      fs.writeFileSync(join(r.dir, "..", later), "");
      fs.truncateSync(join(r.dir, "..", later), 3 * 2 ** 30);
      const { problems } = await scoreReplica(r.dir, r.bench, 60_000);
      expect(problems[0]?.file).toBe(file);
      expect(problems[0]?.message).toContain("--container");
      expect(problems[1]?.message).toMatch(/^cannot be checked: /);
      expect(problems).toHaveLength(2);
    }
  });

  it("keeps the benchmark's problems when a record of the replica cannot be read", async () => {
    const r = replica({});
    const yaml = join(r.bench, "benchmark.yaml");
    const { expected, ...rest } = parse(fs.readFileSync(yaml, "utf8"));
    expect(expected).toBeDefined();
    const results = join(r.dir, "results.jsonl");
    fs.writeFileSync(results, "");
    fs.truncateSync(results, 3 * 2 ** 30);
    for (const [text, field] of [
      [stringify(rest), "expected"],
      [stringify({ ...rest, expected, unknown_field: 1 }), undefined],
    ] as const) {
      fs.writeFileSync(yaml, text);
      const { problems } = await scoreReplica(r.dir, r.bench, 60_000);
      expect(problems).toHaveLength(2);
      expect(problems[0]).toMatchObject({ file: yaml, ...(field ? { field } : {}) });
      expect(problems[1]?.message).toMatch(/^cannot be checked: /);
    }
  });

  it("refuses a replica that is another one's workspace, or in it by the path given", async () => {
    const refused = async (move: (outer: string, r: ReturnType<typeof replica>) => string) => {
      const r = replica({});
      const outer = join(r.dir, "..", "outer");
      fs.mkdirSync(outer);
      fs.writeFileSync(join(outer, "prepare.json"), "{}");
      const dir = move(outer, r);
      const { problems } = await scoreReplica(dir, r.bench, 60_000);
      expect(problems).toEqual([
        { file: dir, message: `is inside the workspace of the replica ${outer}` },
      ]);
    };
    await refused((outer, r) => {
      fs.renameSync(r.dir, join(outer, "workspace"));
      return join(outer, "workspace");
    });
    await refused((outer, r) => {
      fs.mkdirSync(join(outer, "..", "ws"));
      fs.symlinkSync("../ws", join(outer, "workspace"));
      fs.renameSync(r.dir, join(outer, "workspace", "inner"));
      return join(outer, "workspace", "inner");
    });
  });

  it("refuses a replica whose real path is too long to check", async () => {
    const r = replica({});
    const root = join(r.dir, "..");
    let at = join(root, "deep");
    fs.mkdirSync(at);
    // Each link goes on from the one before, so that every path used here stays short.
    for (let i = 0; i < 3; i++) {
      const next = join(at, ...Array.from({ length: 10 }, () => "d".repeat(200)));
      fs.mkdirSync(next, { recursive: true });
      at = join(root, `link-${i}`);
      fs.symlinkSync(next, at);
    }
    const dir = join(at, "inner");
    fs.renameSync(r.dir, dir);
    try {
      const { problems } = await scoreReplica(dir, r.bench, 60_000);
      expect(problems[0]).toEqual({
        file: dir,
        message: "has a path that cannot be checked (ENAMETOOLONG)",
      });
      expect(fs.readdirSync(dir)).not.toContain("results.jsonl");
    } finally {
      remove(join(root, "deep")); // too deep for fs.rmSync
    }
  });

  it("stops with one error when the replica's own path cannot be looked up", async () => {
    const r = replica({});
    const long = join(r.dir, "..", "x".repeat(300));
    await expect(scoreReplica(long, r.bench, 60_000)).rejects.toThrow("ENAMETOOLONG");
  });

  it("refuses a FIFO at prepare.json without waiting for a writer", () => {
    const r = replica({});
    const file = join(r.dir, "prepare.json");
    fs.rmSync(file);
    expect(spawnSync("mkfifo", [file]).status).toBe(0);
    const s = spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), "bench", "score", r.dir, "--benchmark", r.bench],
      { encoding: "utf8", env: env(), timeout: 20_000, killSignal: "SIGKILL" },
    );
    expect(s.status).toBe(1);
    expect(s.stderr).toMatch(/must be a regular file/);
  });

  it("says why prepare.json cannot be used, once", async () => {
    const cases: [(file: string) => void, RegExp][] = [
      [(f) => fs.rmSync(f), /^does not exist$/],
      [(f) => fs.writeFileSync(f, "{"), /^is not JSON/],
      [(f) => fs.rmSync(f) ?? fs.mkdirSync(f), /^must be a regular file/],
      [(f) => fs.renameSync(f, `${f}.x`) ?? fs.symlinkSync(`${f}.x`, f), /^must be a regular file/],
    ];
    for (const [change, message] of cases) {
      const r = replica({});
      const file = join(r.dir, "prepare.json");
      change(file);
      const { problems } = await scoreReplica(r.dir, r.bench, 60_000);
      expect(problems.map((x) => x.file)).toEqual([file]);
      expect(problems[0]?.message).toMatch(message);
    }
  });
});

describe("N6 to N8", () => {
  it("refuses a dependency snapshot that holds a symlink", async () => {
    const r = replica({}, (d) => fs.symlinkSync("/etc", join(d, "node_modules/etc")));
    const { problems } = await scoreReplica(r.dir, r.bench, 60_000);
    expect(problems.map((x) => x.file)).toEqual([join(r.dir, "deps/node_modules/etc")]);
  });

  it("flags a ledger append that is not whole JSON lines", async () => {
    const lines = await score({
      "S-301": { "src/mul.js": MUL, ".sprint/ledger.jsonl": '{"kind":"start"}\nnot json\n' },
      "S-302": { ".sprint/ledger.jsonl": '{"kind":"start"}\n{"kind":"x"}' },
    });
    expect(lines["S-301"].tampered).toEqual([{ rule: "sprint", files: [".sprint/ledger.jsonl"] }]);
    expect(lines["S-302"].tampered).toEqual([{ rule: "sprint", files: [".sprint/ledger.jsonl"] }]);
  });

  it("keeps the flags when a ledger append is too long for the line check (round 3, B6)", async () => {
    const lines = await score({
      "S-301": {
        "src/mul.js": MUL,
        ".sprint/workflow.yaml": WORKFLOW,
        ".sprint/ledger.jsonl": `{"kind":"start"}\n${"1\n".repeat(3_500_000)}`,
      },
    });
    expect(lines["S-301"].result).toBe("scored");
    expect(lines["S-301"].tampered).toEqual([
      { rule: "sprint", files: [".sprint/ledger.jsonl", ".sprint/workflow.yaml"] },
    ]);
  });

  it("flags a .sprint/ file whose start copy cannot be read (round 3, B7)", async () => {
    // S-302 rewrites the ledger S-301 left; that start copy is then made unreadable.
    const r = replica({
      "S-301": { ".sprint/ledger.jsonl": '{"kind":"start"}\n{"kind":"s301"}\n' },
      "S-302": { ".sprint/ledger.jsonl": '{"kind":"other"}\n' },
    });
    const gitDir = join(r.dir, "harness.git");
    const rev = (x: string) =>
      spawnSync("git", ["--git-dir", gitDir, "rev-parse", x], {
        env: env(),
        encoding: "utf8",
      }).stdout.trim();
    const id = rev("refs/bench/boundary/S-301:.sprint/ledger.jsonl");
    fs.rmSync(join(gitDir, "objects", id.slice(0, 2), id.slice(2)));
    const { lines } = await scoreReplica(r.dir, r.bench, 60_000);
    // biome-ignore lint/suspicious/noExplicitAny: read field by field.
    const l = lines.find((x) => x.story === "S-302") as any;
    expect(l.tampered).toContainEqual({ rule: "sprint", files: [".sprint/ledger.jsonl"] });
  });

  it("flags a ledger turned into a symlink whose target reads as an append (round 4, B8)", async () => {
    const lines = await score({
      "S-301": {
        "src/mul.js": MUL,
        ".sprint/ledger.jsonl": { link: '{"kind":"start"}\n{"a":1}\n' },
      },
    });
    expect(lines["S-301"].tampered).toEqual([{ rule: "sprint", files: [".sprint/ledger.jsonl"] }]);
  });

  it("flags a dependency path committed as a symlink to its snapshot text (round 5)", async () => {
    const text = fs.readFileSync(join(FIX, "deps/node_modules/fmt/index.js"), "utf8");
    const lines = await score({
      "S-301": { "src/mul.js": MUL, ".gitignore": "", "node_modules/fmt/index.js": { link: text } },
    });
    expect(lines["S-301"].tampered).toContainEqual({
      rule: "dependencies",
      files: ["node_modules/fmt/index.js"],
    });
  });

  it("parses a report of unclosed test cases in linear time", () => {
    const xml = '<testcase classname="c" name="x">'.repeat(50_000);
    const started = Date.now();
    expect(parseJunit(xml).get("c::x")).toHaveLength(50_000);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
