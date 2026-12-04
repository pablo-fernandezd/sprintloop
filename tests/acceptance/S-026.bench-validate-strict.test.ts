// Stricter acceptance tests for S-026, written by the pull request's clean-context reviewer under
// docs/adr/0008-reviewers-may-strengthen-the-oracle.md. Locked from the commit that adds them.
// They assert only what S-026's acceptance criteria and its refinement decisions already require.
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
import { afterAll, describe, expect, it } from "vitest";

const FIXTURES = resolve("tests/fixtures/locked/S-026");
const CLI = resolve("dist/cli.js");
const COMMIT = "3a538c9ddfea46e1c299c1301409d7916a4bdafd";
const scratch = mkdtempSync(join(tmpdir(), "s026-strict-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function spl(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

function linesWith(out: string, ...fragments: string[]): string[] {
  return out.split("\n").filter((line) => fragments.every((f) => line.includes(f)));
}

/** Expects at least one output line to hold all the fragments. */
function expectSome(out: string, ...fragments: string[]) {
  expect(
    linesWith(out, ...fragments).length,
    `a line with ${fragments.join(" + ")}\n${out}`,
  ).toBeGreaterThan(0);
}

let copies = 0;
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

const yaml = (d: string) => join(d, "benchmark.yaml");

/** Runs validate on a copy of the valid benchmark after one edit, and expects it to fail. */
function failsAfter(edit: (dir: string) => void) {
  const r = spl(["bench", "validate", variant("valid", edit)]);
  expect(r.code, r.out).toBe(1);
  return r;
}

/** Edits one JSON record of a copy of the valid replica. */
function editJson(file: string, edit: (value: Record<string, unknown>) => void) {
  const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  edit(value);
  writeFileSync(file, JSON.stringify(value, null, 2));
}

/** Edits one line (1-based) of results.jsonl in a copy of the valid replica. */
function editLine(dir: string, n: number, edit: (value: Record<string, unknown>) => void) {
  const file = join(dir, "results.jsonl");
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  const value = JSON.parse(lines[n - 1] ?? "{}") as Record<string, unknown>;
  edit(value);
  lines[n - 1] = JSON.stringify(value);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function replicaFails(edit: (dir: string) => void) {
  const r = spl(["bench", "validate", "--replica", variant("replica", edit)]);
  expect(r.code, r.out).toBe(1);
  return r;
}

describe("S-026 AC1 (strict): the story lines and the format of benchmark.yaml", () => {
  it("names every dependency of a story that has two", () => {
    const dir = variant("valid", (d) =>
      editText(join(d, "stories/S-103.md"), "depends_on: [S-101]", "depends_on: [S-101, S-102]"),
    );
    const r = spl(["bench", "validate", dir]);
    expect(r.code, r.out).toBe(0);
    const line = r.stdout.split("\n").filter((l) => l.startsWith("S-103"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("S-101");
    expect(line[0]).toContain("S-102");
  });

  it("refuses a test command without {files}, and a regression command with {files} or without {report}", () => {
    const tests = failsAfter((d) =>
      editText(yaml(d), "destination={report} {files}", "destination={report} given/"),
    );
    expectSome(tests.out, "benchmark.yaml", "test_command");
    const withFiles = failsAfter((d) =>
      editText(yaml(d), "destination={report} test/", "destination={report} {files}"),
    );
    expectSome(withFiles.out, "benchmark.yaml", "regression_command");
    const noReport = failsAfter((d) =>
      editText(yaml(d), "--test-reporter-destination={report} test/", "test/"),
    );
    expectSome(noReport.out, "benchmark.yaml", "regression_command");
  });

  it("refuses an expected block with an unknown field, a missing or unknown story, or no pinned ids", () => {
    const unknown = failsAfter((d) =>
      editText(
        yaml(d),
        '      holdout: ["test::multiplies by zero"]\n',
        '      holdout: ["test::multiplies by zero"]\n      flaky: ["test::multiplies"]\n',
      ),
    );
    expectSome(unknown.out, "benchmark.yaml", "expected", "flaky");
    const missing = failsAfter((d) =>
      editText(
        yaml(d),
        '    S-102:\n      visible: ["test::raises"]\n      holdout: ["test::raises to zero", "test::raises to one"]\n',
        "",
      ),
    );
    expectSome(missing.out, "benchmark.yaml", "expected", "S-102");
    const extra = failsAfter((d) =>
      editText(
        yaml(d),
        "  stories:\n    S-101:\n",
        '  stories:\n    S-199: { visible: ["t::a"], holdout: ["t::b"] }\n    S-101:\n',
      ),
    );
    expectSome(extra.out, "benchmark.yaml", "expected", "S-199");
    const noPinned = failsAfter((d) =>
      editText(yaml(d), '  pinned: ["test::adds", "test::subtracts"]\n', ""),
    );
    expectSome(noPinned.out, "benchmark.yaml", "expected", "pinned");
  });
});

describe("S-026 AC2 (strict): listed paths", () => {
  it("refuses an absolute glob and a glob with a '..' component in pinned", () => {
    const r = failsAfter((d) => {
      editText(yaml(d), "config: [package.json]", "config: [/etc/passwd]");
      editText(yaml(d), 'tests: ["test/**/*.test.js"]', 'tests: ["test/../../*.test.js"]');
    });
    expectSome(r.out, "benchmark.yaml", "pinned.config");
    expectSome(r.out, "benchmark.yaml", "pinned.tests");
  });

  it("refuses a test file in a folder whose name only starts with its story's id", () => {
    const r = failsAfter((d) => {
      mkdirSync(join(d, "given/S-1010"));
      cpSync(join(d, "given/S-101/mul-neg.test.js"), join(d, "given/S-1010/mul-neg.test.js"));
      mkdirSync(join(d, "hidden/S-1020"));
      cpSync(join(d, "hidden/S-102/pow-one.test.js"), join(d, "hidden/S-1020/pow-one.test.js"));
      editText(yaml(d), "given/S-101/mul-neg.test.js", "given/S-1010/mul-neg.test.js");
      editText(yaml(d), "hidden/S-102/pow-one.test.js", "hidden/S-1020/pow-one.test.js");
    });
    expectSome(r.out, "stories.0.visible.1", "given/S-1010/mul-neg.test.js");
    expectSome(r.out, "stories.1.holdout.1", "hidden/S-1020/pow-one.test.js");
  });

  it("refuses a story entry whose story file holds another story's id", () => {
    const r = failsAfter((d) =>
      editText(yaml(d), "file: stories/S-102.md", "file: stories/S-103.md"),
    );
    expectSome(r.out, "S-103.md", "S-102");
  });
});

describe("S-026 AC3 (strict): the tree of the pinned commit", () => {
  const isolated = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  function git(cwd: string, ...args: string[]): string {
    const r = spawnSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8", env: isolated },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  }

  // A repository whose HEAD is newer than the pinned commit: lib/old.js changes and lib/new.js
  // appears only after it.
  const repo = join(scratch, "two-commits");
  const OLD = "export const old = 'pinned bytes';\n";
  const NEW = "export const fresh = 'bytes that appear upstream later';\n";
  mkdirSync(join(repo, "lib"), { recursive: true });
  git(repo, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(repo, "lib/old.js"), OLD);
  git(repo, "add", "lib/old.js");
  git(repo, "commit", "--quiet", "-m", "pinned");
  const pinned = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "lib/old.js"), "export const old = 'changed later';\n");
  writeFileSync(join(repo, "lib/new.js"), NEW);
  git(repo, "add", "lib/old.js", "lib/new.js");
  git(repo, "commit", "--quiet", "-m", "later");

  function pinnedTo(holdout: string) {
    return variant("valid", (d) => {
      editText(yaml(d), COMMIT, pinned);
      writeFileSync(join(d, "hidden/S-102/pow-one.test.js"), holdout);
    });
  }

  it("names a holdout file with the bytes of a file of the pinned commit, read from a local repository", () => {
    const r = spl(["bench", "validate", pinnedTo(OLD), "--repo", repo]);
    expect(r.code, r.out).toBe(1);
    expectSome(r.out, "hidden/S-102/pow-one.test.js", "lib/old.js");
  });

  it("does not compare holdout files with a newer commit's tree", () => {
    const r = spl(["bench", "validate", pinnedTo(NEW), "--repo", repo]);
    expect(r.code, r.out).toBe(0);
    expect(linesWith(r.out, "lib/new.js")).toEqual([]);
  });

  it("runs git with the system and global configuration ignored", () => {
    const bin = join(scratch, "bin");
    mkdirSync(bin, { recursive: true });
    const log = join(scratch, "git-env.log");
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    expect(real).not.toBe("");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\necho "NOSYSTEM=\${GIT_CONFIG_NOSYSTEM-} SYSTEM=\${GIT_CONFIG_SYSTEM-} GLOBAL=\${GIT_CONFIG_GLOBAL-}" >> '${log}'\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
    const systemConfig = join(scratch, "system.gitconfig");
    writeFileSync(systemConfig, '[url "/nonexistent/"]\n\tinsteadOf = /\n');
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` };
    delete env.GIT_CONFIG_NOSYSTEM;
    delete env.GIT_CONFIG_GLOBAL;
    env.GIT_CONFIG_SYSTEM = systemConfig;
    const r = spl(["bench", "validate", join(FIXTURES, "valid")], env);
    expect(r.code, r.out).toBe(0);
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    for (const call of calls) {
      expect(call).toMatch(/NOSYSTEM=(1|true|yes|on) |SYSTEM=\/dev\/null /i);
      expect(call).toMatch(/GLOBAL=\/dev\/null$/);
    }
  });
});

describe("S-026 AC5 (strict): every story file has the same front matter and only the two sections", () => {
  it("refuses an issue that only one story has, or that differs between stories", () => {
    const one = failsAfter((d) =>
      editText(join(d, "stories/S-102.md"), "sprint: 1\n", "sprint: 1\nissue: 7\n"),
    );
    expectSome(one.out, "S-102.md", "issue");
    const each = failsAfter((d) => {
      editText(join(d, "stories/S-101.md"), "sprint: 1\n", "sprint: 1\nissue: 7\n");
      editText(join(d, "stories/S-102.md"), "sprint: 1\n", "sprint: 1\nissue: 8\n");
      editText(join(d, "stories/S-103.md"), "sprint: 1\n", "sprint: 1\nissue: 9\n");
    });
    expectSome(each.out, "issue");
  });

  it("refuses a scope other than include [**], even when every story has the same one", () => {
    const r = failsAfter((d) => {
      for (const id of ["S-101", "S-102", "S-103"])
        editText(join(d, `stories/${id}.md`), 'include: ["**"]', 'include: ["src/**"]');
    });
    for (const id of ["S-101", "S-102", "S-103"]) expectSome(r.out, `${id}.md`, "scope");
    const exclude = failsAfter((d) =>
      editText(
        join(d, "stories/S-102.md"),
        'include: ["**"]',
        'include: ["**"]\n  exclude: ["src/calc.js"]',
      ),
    );
    expectSome(exclude.out, "S-102.md", "scope");
  });

  it("refuses a Notes section written as a setext heading, and a level-1 Hints section", () => {
    const r = failsAfter((d) => {
      const s102 = join(d, "stories/S-102.md");
      writeFileSync(
        s102,
        `${readFileSync(s102, "utf8")}\nNotes\n-----\n\nThe answer is in src/calc.js.\n`,
      );
      const s103 = join(d, "stories/S-103.md");
      writeFileSync(s103, `${readFileSync(s103, "utf8")}\n# Hints\n\nUse a loop.\n`);
    });
    expectSome(r.out, "S-102.md");
    expectSome(r.out, "S-103.md");
    expect(linesWith(r.out, "S-101.md")).toEqual([]);
  });

  it("refuses text before the Story section in a story file whose front matter is right", () => {
    const r = failsAfter((d) => {
      editText(join(d, "stories/S-102.md"), "## Story", "Read src/calc.js first.\n\n## Story");
      editText(join(d, "stories/S-103.md"), "## Story", "> Hint: 1 / 0 is Infinity.\n\n## Story");
    });
    expectSome(r.out, "S-102.md");
    expectSome(r.out, "S-103.md");
    expect(linesWith(r.out, "S-101.md")).toEqual([]);
  });
});

describe("S-026 AC6 (strict): provenance", () => {
  it("refuses an empty author name", () => {
    const empty = failsAfter((d) =>
      editText(yaml(d), "test_authors: [Fixture Author]", 'test_authors: [""]'),
    );
    expectSome(empty.out, "benchmark.yaml", "provenance.test_authors");
    const blank = failsAfter((d) =>
      editText(yaml(d), "test_authors: [Fixture Author]", 'test_authors: [Fixture Author, "  "]'),
    );
    expectSome(blank.out, "benchmark.yaml", "provenance.test_authors");
  });

  it("refuses a missing cutoff and a cutoff that is not a date", () => {
    const missing = failsAfter((d) => editText(yaml(d), '  cutoff: "2026-01-15"\n', ""));
    expectSome(missing.out, "benchmark.yaml", "provenance.cutoff");
    const notDate = failsAfter((d) => editText(yaml(d), 'cutoff: "2026-01-15"', 'cutoff: "soon"'));
    expectSome(notDate.out, "benchmark.yaml", "provenance.cutoff");
  });
});

describe("S-026 AC7 (strict): every field of every record is checked", () => {
  it("refuses unknown fields inside nested objects", () => {
    const r = replicaFails((d) => {
      editJson(join(d, "runs/S-101/manifest.json"), (m) => {
        (m.tokens as Record<string, unknown>).reasoning = 5;
      });
      editLine(d, 1, (v) => {
        (v.layers as Record<string, unknown>).lint = "pass";
      });
      editJson(join(d, "prepare.json"), (p) => {
        (p.versions as Record<string, unknown>).node = "22.0.0";
      });
    });
    expectSome(r.out, "S-101/manifest.json", "reasoning");
    expectSome(r.out, "results.jsonl", "line 1", "lint");
    expectSome(r.out, "prepare.json", "node");
  });

  it("refuses an unknown condition and an image digest before S-030", () => {
    const r = replicaFails((d) =>
      editJson(join(d, "prepare.json"), (p) => {
        p.condition = "turbo";
        p.image_digest = "sha256:0000";
      }),
    );
    expectSome(r.out, "prepare.json", "condition");
    expectSome(r.out, "prepare.json", "image_digest");
  });

  it("refuses an error line without its error, and a run file with neither a sha256 nor a reason", () => {
    const r = replicaFails((d) => {
      editLine(d, 2, (v) => {
        delete v.error;
      });
      editJson(join(d, "runs/S-102/manifest.json"), (m) => {
        const files = m.files as Record<string, unknown>[];
        delete files[0]?.missing;
      });
    });
    expectSome(r.out, "results.jsonl", "line 2");
    expectSome(r.out, "S-102/manifest.json", "files");
  });

  it("refuses an unknown test outcome and another schema version", () => {
    const r = replicaFails((d) => {
      editLine(d, 1, (v) => {
        const tests = v.tests as Record<string, unknown>[];
        if (tests[1]) tests[1].outcome = "flaky";
      });
      editLine(d, 3, (v) => {
        v.schema_version = 2;
      });
    });
    expectSome(r.out, "results.jsonl", "line 1", "outcome");
    expectSome(r.out, "results.jsonl", "line 3", "schema_version");
  });

  it("refuses a symlinked prepare.json and a symlinked results.jsonl, without following them", () => {
    const r = replicaFails((d) => {
      for (const name of ["prepare.json", "results.jsonl"]) {
        cpSync(join(d, name), join(d, "..", name));
        rmSync(join(d, name));
        symlinkSync(join(d, "..", name), join(d, name));
      }
    });
    expectSome(r.out, "prepare.json");
    expectSome(r.out, "results.jsonl");
  });

  it("refuses a hashed path that leaves its folder, and a run folder without its manifest", () => {
    const r = replicaFails((d) => {
      editJson(join(d, "prepare.json"), (p) => {
        const hashes = p.hashes as Record<string, Record<string, string>>;
        if (hashes.workspace) hashes.workspace["../outside.js"] = "a".repeat(64);
      });
      mkdirSync(join(d, "runs/S-103"));
      writeFileSync(join(d, "runs/S-103/result.json"), "{}\n");
    });
    expectSome(r.out, "prepare.json", "hashes");
    expectSome(r.out, "S-103");
  });
});
