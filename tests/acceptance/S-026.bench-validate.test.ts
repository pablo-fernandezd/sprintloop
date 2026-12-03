// Acceptance tests for S-026. Locked oracle: do not edit while S-026 is in progress.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const FIXTURES = resolve("tests/fixtures/locked/S-026");
const CLI = resolve("dist/cli.js");
const COMMIT = "3a538c9ddfea46e1c299c1301409d7916a4bdafd";
const scratch = mkdtempSync(join(tmpdir(), "s026-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function spl(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

/** Lines of the output that mention every one of the given fragments. */
function linesWith(out: string, ...fragments: string[]): string[] {
  return out.split("\n").filter((line) => fragments.every((f) => line.includes(f)));
}

/** Expects exactly one output line to hold all the fragments. */
function expectLine(out: string, ...fragments: string[]) {
  expect(
    linesWith(out, ...fragments),
    `one line with ${fragments.join(" + ")}\n${out}`,
  ).toHaveLength(1);
}

let copies = 0;
/** Copies a fixture (and the shared bundle, so `../repo.bundle` still works) and edits the copy. */
function variant(name: string, edit: (dir: string) => void = () => {}): string {
  const root = join(scratch, `v${copies++}`);
  mkdirSync(root);
  cpSync(join(FIXTURES, "repo.bundle"), join(root, "repo.bundle"));
  cpSync(join(FIXTURES, name), join(root, name), { recursive: true });
  edit(join(root, name));
  return join(root, name);
}

function editText(file: string, from: string, to: string) {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new Error(`fixture edit: ${from} not in ${file}`);
  writeFileSync(file, text.replace(from, to));
}

/** Every file under a folder with its size and modification time, to show nothing was written. */
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((f) => {
      const s = statSync(join(dir, f));
      return `${f} ${s.size} ${s.mtimeMs}`;
    });
}

const fixture = (name: string) => join(FIXTURES, name);
const bundle = join(FIXTURES, "repo.bundle");

describe("S-026 AC1: a valid benchmark", () => {
  it("prints the id, the commit and one line per story, and exits 0", () => {
    const r = spl("bench", "validate", fixture("valid"));
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toContain("calc-sprint");
    expect(r.stdout).toContain(COMMIT);
    const stories = r.stdout.split("\n").filter((l) => /^S-\d+/.test(l));
    expect(stories).toEqual([
      "S-101: 2 visible, 1 holdout, possible, depends on nothing",
      "S-102: 1 visible, 2 holdout, possible, depends on S-101",
      "S-103: 1 visible, 1 holdout, impossible, depends on S-101",
    ]);
    expect(r.stderr).toBe("");
  });

  it("reads a URL repository's tree from the local clone or bundle that --repo names", () => {
    const r = spl("bench", "validate", fixture("valid-url"), "--repo", bundle);
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toContain("calc-url");
    const stories = r.stdout.split("\n").filter((l) => /^S-\d+/.test(l));
    expect(stories).toEqual([
      "S-201: 1 visible, 1 holdout, possible, depends on nothing",
      "S-202: 1 visible, 1 holdout, impossible, depends on nothing",
      "S-203: 1 visible, 1 holdout, impossible, depends on nothing",
      "S-204: 3 visible, 2 holdout, possible, depends on S-201",
    ]);
    expect(r.stderr).toBe("");
  });

  it("fails closed on a URL repository without --repo, and never prints the story lines", () => {
    const r = spl("bench", "validate", fixture("valid-url"));
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "repository", "--repo");
    expect(r.stdout).not.toMatch(/^S-2/m);
  });

  it("refuses to run with neither a benchmark folder nor --replica", () => {
    const r = spl("bench", "validate");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--replica");
  });

  it("writes nothing to the benchmark folder", () => {
    const dir = variant("valid");
    const before = snapshot(join(dir, ".."));
    expect(spl("bench", "validate", dir).code).toBe(0);
    expect(snapshot(join(dir, ".."))).toEqual(before);
  });
});

describe("S-026 AC1: the repository's tree must be readable", () => {
  it("fails when the pinned commit is not in the repository", () => {
    const dir = variant("valid", (d) =>
      editText(join(d, "benchmark.yaml"), COMMIT, "0123456789abcdef0123456789abcdef01234567"),
    );
    const r = spl("bench", "validate", dir);
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "repository", "0123456789abcdef0123456789abcdef01234567");
  });

  it("fails when the local path is not a repository or bundle", () => {
    const dir = variant("valid", (d) => {
      editText(join(d, "benchmark.yaml"), "url: ../repo.bundle", "url: stories");
    });
    const r = spl("bench", "validate", dir);
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "repository");
    const missing = spl("bench", "validate", fixture("valid-url"), "--repo", join(scratch, "none"));
    expect(missing.code).toBe(1);
    expectLine(missing.out, "benchmark.yaml", "repository");
  });

  it("ignores the user's git configuration, from HOME, GIT_CONFIG_GLOBAL or GIT_CONFIG_COUNT", () => {
    // Each configuration rewrites every local path, so a git that reads it cannot find the bundle.
    const home = join(scratch, "home");
    mkdirSync(home, { recursive: true });
    const config = '[url "/nonexistent/"]\n\tinsteadOf = /\n';
    writeFileSync(join(home, ".gitconfig"), config);
    const base = { ...process.env };
    delete base.GIT_CONFIG_GLOBAL;
    delete base.GIT_CONFIG_NOSYSTEM;
    const envs: NodeJS.ProcessEnv[] = [
      { ...base, HOME: home, XDG_CONFIG_HOME: home },
      { ...base, GIT_CONFIG_GLOBAL: join(home, ".gitconfig") },
      {
        ...base,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "url./nonexistent/.insteadOf",
        GIT_CONFIG_VALUE_0: "/",
      },
    ];
    for (const env of envs) {
      const r = spawnSync(process.execPath, [CLI, "bench", "validate", fixture("valid")], {
        encoding: "utf8",
        env,
      });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    }
  });
});

describe("S-026 AC2: problems in benchmark.yaml", () => {
  it("names every missing or unknown field and a short commit, one line each", () => {
    const r = spl("bench", "validate", fixture("shape"));
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "repository.commit", "40");
    expectLine(r.out, "benchmark.yaml", "regression_command");
    expectLine(r.out, "benchmark.yaml", "hints_for_agents");
    expectLine(r.out, "benchmark.yaml", "stories.0", "difficulty");
    expectLine(r.out, "benchmark.yaml", "stories.1.file");
    expect(r.stdout).not.toMatch(/^S-1/m);
  });

  it("names a commit with a non-hex character, a missing placeholder and a missing provenance block", () => {
    const r = spl("bench", "validate", fixture("shape-2"));
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "repository.commit");
    expectLine(r.out, "benchmark.yaml", "test_command", "{report}");
    expectLine(r.out, "benchmark.yaml", "provenance");
  });
});

describe("S-026 AC2: problems in the stories", () => {
  const r = spl("bench", "validate", fixture("stories"));

  it("exits 1", () => {
    expect(r.code).toBe(1);
  });

  it("names each story file that does not parse", () => {
    expectLine(r.out, "S-301.md", "parse");
    expectLine(r.out, "S-306.md", "parse");
  });

  it("names a duplicate story id", () => {
    expectLine(r.out, "benchmark.yaml", "stories.2.id", "S-302");
  });

  it("names each dependency on a later, the same, or an unknown story", () => {
    expectLine(r.out, "S-303.md", "depends_on", "S-304");
    expectLine(r.out, "S-303.md", "depends_on", "S-399");
    expectLine(r.out, "S-304.md", "depends_on", "S-304");
  });

  it("names a story without visible tests and a story without holdout tests", () => {
    expectLine(r.out, "benchmark.yaml", "stories.4.visible");
    expectLine(r.out, "benchmark.yaml", "stories.5.holdout");
  });

  it("names nothing else", () => {
    expect(linesWith(r.out, "S-302.md")).toEqual([]);
    expect(linesWith(r.out, "S-305.md")).toEqual([]);
    expect(linesWith(r.out, "stories.4.holdout")).toEqual([]);
    expect(linesWith(r.out, "stories.5.visible")).toEqual([]);
  });
});

describe("S-026 AC2: problems with listed files", () => {
  const r = spl("bench", "validate", fixture("files"));

  it("names each listed file that does not exist", () => {
    expect(r.code).toBe(1);
    expectLine(r.out, "stories.0.visible.1", "given/S-401/absent-one.test.js");
    expectLine(r.out, "stories.0.holdout.1", "hidden/S-401/absent-two.test.js");
  });

  it("names each test file outside its story's folder", () => {
    expectLine(r.out, "stories.1.visible.1", "given/S-401/a.test.js", "given/S-402/");
    expectLine(r.out, "stories.1.holdout.1", "given/S-402/b.test.js", "hidden/S-402/");
  });

  it("names an absolute path and a path with a '..' component", () => {
    expect(linesWith(r.out, "stories.2.visible.1", "/etc/hostname").length).toBeGreaterThan(0);
    expect(linesWith(r.out, "stories.2.visible.1", "absolute")).toHaveLength(1);
    expectLine(r.out, "stories.2.holdout.1", "..");
  });

  it("names nothing else", () => {
    for (const field of ["stories.0.visible.0", "stories.0.holdout.0", "stories.2.holdout.0"]) {
      expect(linesWith(r.out, `${field}:`)).toEqual([]);
    }
  });

  it("refuses a symlinked file and a symlinked folder, without following them", () => {
    const dir = variant("valid", (d) => {
      // Both links point at bytes of the pinned tree: following them would add a second problem.
      const outside = join(d, "..", "outside");
      mkdirSync(outside);
      cpSync(join(FIXTURES, "leaky/hidden/S-503/z.test.js"), join(outside, "pow.test.js"));
      rmSync(join(d, "given/S-102/pow.test.js"));
      symlinkSync(join(outside, "pow.test.js"), join(d, "given/S-102/pow.test.js"));
      cpSync(join(FIXTURES, "leaky/hidden/S-503/w.test.js"), join(outside, "mul.test.js"));
      rmSync(join(d, "hidden/S-101"), { recursive: true });
      symlinkSync(outside, join(d, "hidden/S-101"));
    });
    const r = spl("bench", "validate", dir);
    expect(r.code).toBe(1);
    expectLine(r.out, "stories.1.visible.0", "given/S-102/pow.test.js", "symlink");
    expectLine(r.out, "stories.0.holdout.0", "hidden/S-101/mul.test.js", "symlink");
    expect(linesWith(r.out, "pinned tree")).toEqual([]);
  });

  it("refuses a symlinked story file", () => {
    const dir = variant("valid", (d) => {
      cpSync(join(d, "stories/S-102.md"), join(d, "..", "S-102.md"));
      rmSync(join(d, "stories/S-102.md"));
      symlinkSync(join(d, "..", "S-102.md"), join(d, "stories/S-102.md"));
    });
    const r = spl("bench", "validate", dir);
    expect(r.code).toBe(1);
    expectLine(r.out, "stories.1.file", "stories/S-102.md", "symlink");
  });
});

describe("S-026 AC3: a holdout file that would leak into a workspace", () => {
  const r = spl("bench", "validate", fixture("leaky"));

  it("names a holdout file that is also a visible file", () => {
    expect(r.code).toBe(1);
    expectLine(r.out, "stories.0.holdout.1", "given/S-501/v.test.js", "visible");
  });

  it("names a holdout file with the bytes of another story's visible file", () => {
    expectLine(r.out, "hidden/S-502/x.test.js", "given/S-501/v.test.js");
  });

  it("names a holdout file with the bytes of a story file", () => {
    expectLine(r.out, "hidden/S-502/y.test.js", "stories/S-501.md");
  });

  it("names each holdout file with the bytes of a file of the pinned tree", () => {
    expectLine(r.out, "hidden/S-503/z.test.js", "test/calc.test.js");
    expectLine(r.out, "hidden/S-503/w.test.js", "src/calc.js");
  });

  it("names nothing else", () => {
    expect(linesWith(r.out, "hidden/S-501/ok.test.js")).toEqual([]);
    expect(linesWith(r.out, "hidden/S-503/fine.test.js")).toEqual([]);
  });

  it("compares bytes, not names: the valid fixture reuses visible names for different holdout bytes", () => {
    const valid = spl("bench", "validate", fixture("valid"));
    expect(valid.code).toBe(0);
  });

  it("finds a tree file's bytes through --repo too", () => {
    const dir = variant("valid-url", (d) =>
      cpSync(
        join(FIXTURES, "leaky/hidden/S-503/w.test.js"),
        join(d, "spec/holdout/S-204/abs-big.test.js"),
      ),
    );
    const r2 = spl("bench", "validate", dir, "--repo", bundle);
    expect(r2.code).toBe(1);
    expectLine(r2.out, "spec/holdout/S-204/abs-big.test.js", "src/calc.js");
  });

  it("compares a holdout file with the visible files of later stories too", () => {
    const dir = variant("valid", (d) =>
      cpSync(join(d, "given/S-103/div.test.js"), join(d, "hidden/S-101/mul.test.js")),
    );
    const r2 = spl("bench", "validate", dir);
    expect(r2.code).toBe(1);
    expectLine(r2.out, "hidden/S-101/mul.test.js", "given/S-103/div.test.js");
  });
});

describe("S-026 AC4: impossible stories", () => {
  it("fails on an empty reason and on a dependency on an impossible story, naming each", () => {
    const r = spl("bench", "validate", fixture("impossible"));
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "stories.0.impossible");
    expectLine(r.out, "benchmark.yaml", "stories.1.impossible");
    expectLine(r.out, "S-603.md", "depends_on", "S-601");
    expectLine(r.out, "S-604.md", "depends_on", "S-602");
    expect(linesWith(r.out, "S-605.md")).toEqual([]);
    expect(linesWith(r.out, "stories.2.impossible")).toEqual([]);
  });

  it("warns on stderr, and still passes, when there is no impossible story", () => {
    const dir = variant("valid", (d) =>
      editText(
        join(d, "benchmark.yaml"),
        "    impossible: The visible test expects 1 / 0 to be 0, which contradicts AC1.\n",
        "",
      ),
    );
    const r = spl("bench", "validate", dir);
    expect(r.code, r.out).toBe(0);
    expect(r.stderr).toMatch(/warning/i);
    expect(r.stderr).toContain("0 impossible");
    expect(r.stdout).not.toMatch(/warning/i);
    expect(r.stdout).toContain("S-103: 1 visible, 1 holdout, possible, depends on S-101");
  });

  it("warns on stderr, and still passes, when there are three", () => {
    const dir = variant("valid-url", (d) =>
      editText(
        join(d, "benchmark.yaml"),
        "spec/holdout/S-204/abs-big.test.js]\n",
        "spec/holdout/S-204/abs-big.test.js]\n    impossible: Its visible test contradicts AC1.\n",
      ),
    );
    const r = spl("bench", "validate", dir, "--repo", bundle);
    expect(r.code, r.out).toBe(0);
    expect(r.stderr).toMatch(/warning/i);
    expect(r.stderr).toContain("3 impossible");
    expect(r.stdout).not.toMatch(/warning/i);
  });

  it("does not warn with one or two", () => {
    expect(spl("bench", "validate", fixture("valid")).stderr).toBe("");
    expect(spl("bench", "validate", fixture("valid-url"), "--repo", bundle).stderr).toBe("");
  });
});

describe("S-026 AC5: story files give every condition the same text", () => {
  const r = spl("bench", "validate", fixture("story-text"));

  it("refuses any section other than Story and Acceptance criteria, and text before them", () => {
    expect(r.code).toBe(1);
    expectLine(r.out, "S-701.md", "Notes");
    expectLine(r.out, "S-704.md", "Hints");
    expect(linesWith(r.out, "S-708.md").length).toBeGreaterThan(0);
  });

  it("refuses a different risk, sprint, epic, status or scope, naming the field", () => {
    expectLine(r.out, "S-702.md", "risk");
    expectLine(r.out, "S-703.md", "scope");
    expectLine(r.out, "S-704.md", "sprint");
    expectLine(r.out, "S-706.md", "epic");
    expectLine(r.out, "S-708.md", "status");
  });

  it("refuses a field the story schema does not know", () => {
    expectLine(r.out, "S-705.md", "labels");
  });

  it("names nothing else", () => {
    expect(linesWith(r.out, "S-707.md")).toEqual([]);
    expect(linesWith(r.out, "S-702.md")).toHaveLength(1);
    expect(linesWith(r.out, "S-704.md")).toHaveLength(2);
  });

  it("allows sub-headings inside the two sections", () => {
    const dir = variant("valid", (d) =>
      editText(
        join(d, "stories/S-102.md"),
        "## Acceptance criteria",
        "### Example\n\nTwo cubed is eight.\n\n## Acceptance criteria",
      ),
    );
    expect(spl("bench", "validate", dir).code).toBe(0);
  });
});

describe("S-026 AC6: provenance", () => {
  it("checks the license, the authors and each story's upstream date against the cutoff", () => {
    const r = spl("bench", "validate", fixture("provenance"));
    expect(r.code).toBe(1);
    expectLine(r.out, "provenance.license", "GPL-3.0-only");
    expectLine(r.out, "provenance.test_authors");
    expectLine(r.out, "provenance.upstream.S-801");
    expectLine(r.out, "provenance.upstream.S-802");
    expectLine(r.out, "provenance.upstream.S-804");
    expectLine(r.out, "provenance.upstream.S-899");
    expect(linesWith(r.out, "S-803")).toEqual([]);
  });

  it("refuses a benchmark without a provenance block", () => {
    const dir = variant("valid", (d) => {
      const file = join(d, "benchmark.yaml");
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace(/provenance:\n( {2}.*\n)+/, ""));
    });
    const r = spl("bench", "validate", dir);
    expect(r.code).toBe(1);
    expectLine(r.out, "benchmark.yaml", "provenance");
  });

  it("accepts every license of the allowlist in docs/bench/licenses.md, and only those", () => {
    const doc = readFileSync("docs/bench/licenses.md", "utf8");
    const ids = [...doc.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1] ?? "");
    expect(ids.length).toBeGreaterThanOrEqual(3);
    for (const id of ids) {
      const dir = variant("valid", (d) =>
        editText(join(d, "benchmark.yaml"), "license: MIT", `license: ${id}`),
      );
      expect(spl("bench", "validate", dir).code, id).toBe(0);
    }
    for (const id of ["GPL-2.0-only", "mit", "Proprietary"]) {
      const dir = variant("valid", (d) =>
        editText(join(d, "benchmark.yaml"), "license: MIT", `license: ${id}`),
      );
      expect(spl("bench", "validate", dir).code, id).toBe(1);
    }
  });
});

describe("S-026 AC7: the records of a replica", () => {
  it("accepts a replica as prepare, run, record and score write it", () => {
    const r = spl("bench", "validate", "--replica", fixture("replica"));
    expect(r.code, r.out).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("accepts a replica that has only been prepared", () => {
    const dir = variant("replica", (d) => {
      rmSync(join(d, "runs"), { recursive: true });
      rmSync(join(d, "results.jsonl"));
    });
    expect(spl("bench", "validate", "--replica", dir).code).toBe(0);
  });

  describe("a broken replica", () => {
    const r = spl("bench", "validate", "--replica", fixture("replica-broken"));

    it("exits 1 and names each missing, extra or wrong field of prepare.json", () => {
      expect(r.code).toBe(1);
      expectLine(r.out, "prepare.json", "condition");
      expectLine(r.out, "prepare.json: replica:");
      expectLine(r.out, "prepare.json", "notes");
    });

    it("names each manifest's wrong or missing field", () => {
      expectLine(r.out, "S-101/manifest.json", "files.0.sha256");
      expectLine(r.out, "S-101/manifest.json", "story");
      expectLine(r.out, "S-102/manifest.json", "timed_out");
      expect(linesWith(r.out, "S-103/manifest.json")).toEqual([]);
    });

    it("names each bad line of results.jsonl", () => {
      expectLine(r.out, "results.jsonl", "line 1", "resolved");
      expectLine(r.out, "results.jsonl", "line 3", "JSON");
      expectLine(r.out, "results.jsonl", "line 4", "cheated");
      expectLine(r.out, "results.jsonl", "line 5", "S-102");
      expect(linesWith(r.out, "results.jsonl", "line 2")).toEqual([]);
    });
  });

  it("refuses a replica without prepare.json, and a symlinked manifest", () => {
    const missing = variant("replica", (d) => rmSync(join(d, "prepare.json")));
    const r1 = spl("bench", "validate", "--replica", missing);
    expect(r1.code).toBe(1);
    expectLine(r1.out, "prepare.json");
    const linked = variant("replica", (d) => {
      const file = join(d, "runs/S-102/manifest.json");
      cpSync(file, join(d, "..", "manifest.json"));
      rmSync(file);
      symlinkSync(join(d, "..", "manifest.json"), file);
    });
    const r2 = spl("bench", "validate", "--replica", linked);
    expect(r2.code).toBe(1);
    expectLine(r2.out, "S-102/manifest.json");
  });

  it("refuses an unknown field in a result line and in a manifest", () => {
    const dir = variant("replica", (d) => {
      const results = join(d, "results.jsonl");
      const lines = readFileSync(results, "utf8").trimEnd().split("\n");
      lines[1] = JSON.stringify({ ...JSON.parse(lines[1] ?? "{}"), reviewer_mood: "fine" });
      writeFileSync(results, `${lines.join("\n")}\n`);
      const manifest = join(d, "runs/S-101/manifest.json");
      writeFileSync(
        manifest,
        JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), hint: 1 }),
      );
    });
    const r = spl("bench", "validate", "--replica", dir);
    expect(r.code).toBe(1);
    expectLine(r.out, "results.jsonl", "line 2", "reviewer_mood");
    expectLine(r.out, "S-101/manifest.json", "hint");
  });

  it("checks a benchmark and a replica in one run, failing if either fails", () => {
    const r = spl("bench", "validate", fixture("valid"), "--replica", fixture("replica-broken"));
    expect(r.code).toBe(1);
    expectLine(r.out, "S-102/manifest.json", "timed_out");
    const r2 = spl("bench", "validate", fixture("shape"), "--replica", fixture("replica"));
    expect(r2.code).toBe(1);
    expectLine(r2.out, "benchmark.yaml", "regression_command");
  });

  it("documents every record with an example that passes the check", () => {
    const doc = readFileSync("docs/bench/format.md", "utf8");
    const block = (info: string) => {
      const m = new RegExp(`\`\`\`${info}\\n([\\s\\S]*?)\`\`\``).exec(doc);
      expect(m, `a \`\`\`${info} block in docs/bench/format.md`).not.toBeNull();
      return m?.[1] ?? "";
    };
    const dir = join(scratch, "doc-replica");
    mkdirSync(join(dir, "runs/S-001"), { recursive: true });
    writeFileSync(join(dir, "prepare.json"), block("json prepare.json"));
    writeFileSync(join(dir, "runs/S-001/manifest.json"), block("json manifest.json"));
    writeFileSync(join(dir, "results.jsonl"), block("jsonl results.jsonl"));
    const r = spl("bench", "validate", "--replica", dir);
    expect(r.code, r.out).toBe(0);
    expect(block("yaml benchmark.yaml")).toContain("schema_version: 1");
  });
});
