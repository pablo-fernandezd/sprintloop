// Acceptance tests for S-065: the label `judge-change-approved` for every change to how the locked
// tests run: the CI workflow, the action, the attributes that checkout applies to the files the
// locked run reads, and each option of the Vitest configuration.
// Locked oracle: do not edit after the spec commit.
//
// Each case builds a temp git repository offline (main: the base commit; topic: the pull request)
// and runs `node dist/cli.js check pr` with a `pull_request` event payload. Assertions read exit
// codes and which paths, attributes, values and keys the `trusted` gate's own lines hold, so that
// S-022's notice, which names some of the same paths, cannot stand in for them. The wording is
// asserted only for S-022's notice, which the story keeps.
//
// Decisions pinned here:
//   - `oracle-change-approved` does not stand in for `judge-change-approved`;
//   - one line of the gate names one path, one file with its attributes, or one option;
//   - an option outside the story's list has the words "can load code" on its line, and an option
//     on the list does not;
//   - a file whose name is not UTF-8 is named with its readable part.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s065-"));
  dirs.push(dir);
  return dir;
}

function git(dir: string, args: string[], input: string | Buffer = ""): string {
  const r = spawnSync("git", args, { cwd: dir, env: GIT_ENV, input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString();
}

const sha = (dir: string, rev: string) => git(dir, ["rev-parse", rev]).trim();

/** A file's text or bytes; null deletes it. */
type Files = Record<string, string | Buffer | null>;

function commit(dir: string, files: Files, subject = "feat(S-901): a change") {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true, recursive: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", subject]);
}

const STORY = [
  "---",
  "id: S-901",
  'title: "Fixture S-901"',
  "epic: E1",
  "status: in_progress",
  "risk: low",
  "scope:",
  '  include: ["src/**"]',
  "---",
  "",
  "## Acceptance criteria",
  "",
  "- **AC1.** Given a, When b, Then c.",
  "",
].join("\n");

const workflow = (paths = ["tests/acceptance/**", "tests/fixtures/locked/**"], limit = 600) =>
  [
    "version: 1",
    "oracle:",
    "  protected_paths:",
    ...paths.map((p) => `    - "${p}"`),
    "limits:",
    `  max_pr_changed_lines: ${limit}`,
    "",
  ].join("\n");

const config = (...test: string[]) =>
  [
    'import { defineConfig } from "vitest/config";',
    "",
    "export default defineConfig({",
    "  test: {",
    ...test.map((line) => `    ${line}`),
    "  },",
    "});",
    "",
  ].join("\n");

const INCLUDE = 'include: ["tests/**/*.test.ts"],';
const SETUP = 'setupFiles: ["./tests/setup/alpha.ts"],';

const BASE: Files = {
  ".sprint/workflow.yaml": workflow(),
  ".sprint/stories/S-901.md": STORY,
  ".github/workflows/ci.yml": "name: ci\n",
  ".github/workflows/nightly.yml": "name: nightly\n",
  ".github/dependabot.yml": "version: 2\n",
  "action/action.yml": "name: gates\n",
  "action/lib/run.sh": "echo a first line that git can follow\n",
  ".nvmrc": "22\n",
  "package.json": '{ "name": "fixture" }\n',
  "package-lock.json": '{ "name": "fixture", "lockfileVersion": 3, "packages": {} }\n',
  "vitest.config.ts": config(INCLUDE, SETUP),
  "tests/setup/alpha.ts": "export const alpha = 1;\n",
  "tests/acceptance/S-901.kappa.test.ts": "export const kappa = 1;\n",
  "tests/fixtures/locked/S-901/lambda.txt": "lambda\n",
  "tests/unit/plain.test.ts": "export const plain = 1;\n",
  "src/code.ts": "export const one = 1;\n",
  "src/action/inner.ts": "export const inner = 1;\n",
};

/** main holds BASE with `base` on top; `topic` is checked out. */
function repo(base: Files = {}, prefix = ""): string {
  const dir = temp();
  git(dir, ["init", "-q", "-b", "main"]);
  const files = Object.entries({ ...BASE, ...base }).filter(([, content]) => content !== null);
  commit(dir, Object.fromEntries(files.map(([p, c]) => [`${prefix}${p}`, c])), "chore: base");
  git(dir, ["checkout", "-q", "-b", "topic"]);
  return dir;
}

interface Run {
  code: number;
  out: string;
  /** The lines of the `trusted` gate; none when it is not printed. */
  trusted: string[];
}

function section(out: string, gate: string): string[] {
  const lines: string[] = [];
  let inside = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inside = new RegExp(`^[✓✗!] ${gate}:`).test(line);
    if (inside && line.trim() !== "") lines.push(line);
  }
  return lines;
}

function checkPr(dir: string, labels: string[] = [], options: { dir?: string } = {}): Run {
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: labels.map((name) => ({ name })),
        base: { sha: sha(dir, "main") },
        head: { sha: sha(dir, "HEAD") },
      },
    }),
  );
  const target = join(dir, options.dir ?? ".");
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", target, "--event", event], {
    encoding: "utf8",
    env: { ...GIT_ENV, GITHUB_ACTIONS: "true" },
    maxBuffer: 1 << 28,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { code: r.status ?? 1, out, trusted: section(out, "trusted") };
}

/** The gate's lines that hold `text` in quotes, as every name is printed. */
const naming = (r: Run, text: string) => r.trusted.filter((l) => l.includes(JSON.stringify(text)));

/** Fails without the label, passes with it, and names the same both times. */
function needsLabel(dir: string): Run {
  const none = checkPr(dir);
  expect(none.code, none.out).toBe(1);
  expect(none.trusted.length, none.out).toBeGreaterThan(1);
  const labelled = checkPr(dir, [LABEL]);
  expect(labelled.code, labelled.out).toBe(0);
  expect(labelled.trusted.slice(1)).toEqual(none.trusted.slice(1));
  return none;
}

/** Fails with and without the label; returns the run with it. */
function failsClosed(dir: string): Run {
  expect(checkPr(dir).code).toBe(1);
  const r = checkPr(dir, [LABEL]);
  expect(r.code, r.out).toBe(1);
  return r;
}

/** Passes with no label, and the `trusted` gate prints nothing. */
function silent(dir: string, options: { dir?: string } = {}) {
  const r = checkPr(dir, [], options);
  expect(r.code, r.out).toBe(0);
  expect(r.trusted, r.out).toEqual([]);
  return r;
}

// ---------------------------------------------------------------------------------------------
// AC1
// ---------------------------------------------------------------------------------------------

describe("S-065 AC1: a change to .github/workflows/ or action/ needs the label", () => {
  it.each<[string, Files, string]>([
    [
      "a changed workflow",
      { ".github/workflows/ci.yml": "name: new\n" },
      ".github/workflows/ci.yml",
    ],
    [
      "an added workflow",
      { ".github/workflows/extra.yml": "x: 1\n" },
      ".github/workflows/extra.yml",
    ],
    [
      "a deleted workflow",
      { ".github/workflows/nightly.yml": null },
      ".github/workflows/nightly.yml",
    ],
    [
      "a nested workflow file",
      { ".github/workflows/sub/a.txt": "a\n" },
      ".github/workflows/sub/a.txt",
    ],
    ["a changed action file", { "action/action.yml": "name: new\n" }, "action/action.yml"],
    ["an added action file", { "action/new.mjs": "export {};\n" }, "action/new.mjs"],
    ["a deleted action file", { "action/lib/run.sh": null }, "action/lib/run.sh"],
  ])("%s is named and fails without the label", (_, files, path) => {
    const dir = repo();
    commit(dir, files);
    const r = needsLabel(dir);
    expect(naming(r, path).length).toBe(1);
    // The heading and that one path, nothing else.
    expect(r.trusted.length, r.out).toBe(2);
  });

  it.each([
    ["action/lib/run.sh", "action/lib/walk.sh"],
    [".github/workflows/nightly.yml", ".github/workflows/weekly.yml"],
  ])("a rename of %s names both paths", (from, to) => {
    const dir = repo();
    renameSync(join(dir, from), join(dir, to));
    commit(dir, {});
    const r = needsLabel(dir);
    expect(naming(r, from).length).toBe(1);
    expect(naming(r, to).length).toBe(1);
    expect(r.trusted.length, r.out).toBe(3);
  });

  it("names every such path of a pull request that changes several, and no other path", () => {
    const dir = repo();
    commit(dir, {
      ".github/workflows/ci.yml": "name: new\n",
      "action/action.yml": "name: new\n",
      "action/lib/run.sh": null,
      ".github/dependabot.yml": "version: 3\n",
      "src/action/inner.ts": "export const inner = 2;\n",
      "actions/a.yml": "a: 1\n",
    });
    const r = needsLabel(dir);
    for (const path of [".github/workflows/ci.yml", "action/action.yml", "action/lib/run.sh"]) {
      expect(naming(r, path).length, path).toBe(1);
    }
    expect(r.trusted.length, r.out).toBe(4);
  });

  it("still prints S-022's notice in the same words, with and without the label", () => {
    const dir = repo();
    commit(dir, { "action/action.yml": "name: new\n", ".github/workflows/ci.yml": "name: new\n" });
    for (const labels of [[], [LABEL]]) {
      const r = checkPr(dir, labels);
      expect(section(r.out, "workflow")).toEqual([
        "! workflow: the pull request changes the job that judges it; review these files with care:",
        '      ".github/workflows/ci.yml"',
        '      "action/action.yml"',
      ]);
      expect(r.out).toMatch(/^::warning /m);
    }
  });

  it("no other label stands in for it", () => {
    const dir = repo();
    commit(dir, { "action/action.yml": "name: new\n" });
    const r = checkPr(dir, ["oracle-change-approved", "no-story"]);
    expect(r.code, r.out).toBe(1);
    expect(naming(r, "action/action.yml").length).toBe(1);
  });

  it("the label does not cover another failing gate", () => {
    const dir = repo({ ".sprint/workflow.yaml": workflow(undefined, 3) });
    commit(dir, { "action/action.yml": "name: new\n", "src/code.ts": "a\nb\nc\nd\ne\n" });
    const r = checkPr(dir, [LABEL]);
    expect(r.code, r.out).toBe(1);
    expect(naming(r, "action/action.yml").length).toBe(1);
  });

  it("reads both folders at the repository top when the project is in a subfolder", () => {
    const dir = repo({}, "app/");
    commit(dir, {
      "app/action/action.yml": "name: new\n",
      "app/.github/workflows/ci.yml": "x: 1\n",
    });
    silent(dir, { dir: "app" });
    commit(dir, { "action/top.yml": "name: top\n" });
    const r = checkPr(dir, [], { dir: "app" });
    expect(r.code, r.out).toBe(1);
    expect(naming(r, "action/top.yml").length).toBe(1);
    expect(r.trusted.length, r.out).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2
// ---------------------------------------------------------------------------------------------

const KAPPA = "tests/acceptance/S-901.kappa.test.ts";
const LAMBDA = "tests/fixtures/locked/S-901/lambda.txt";

/** The one line that names `file` holds the attribute and both values, the base's first. */
function changed(r: Run, file: string, attr: string, was: string, is: string) {
  const lines = naming(r, file);
  expect(lines.length, r.out).toBe(1);
  const rest = (lines[0] ?? "").replace(JSON.stringify(file), "");
  expect(rest).toMatch(new RegExp(`\\b${attr}\\b.*\\b${was}\\b.*\\b${is}\\b`));
}

describe("S-065 AC2: a change to the attributes that checkout applies needs the label", () => {
  it.each<[string, string, string, string]>([
    [`${KAPPA} text`, KAPPA, "text", "set"],
    [`${LAMBDA} -text`, LAMBDA, "text", "unset"],
    ["package.json eol=crlf", "package.json", "eol", "crlf"],
    ["package-lock.json text=auto", "package-lock.json", "text", "auto"],
    [".nvmrc eol=lf", ".nvmrc", "eol", "lf"],
    ["action/lib/run.sh crlf", "action/lib/run.sh", "crlf", "set"],
    ["action/action.yml -crlf", "action/action.yml", "crlf", "unset"],
    ["vitest.config.ts eol=crlf", "vitest.config.ts", "eol", "crlf"],
    ["tests/setup/alpha.ts text", "tests/setup/alpha.ts", "text", "set"],
    [`${KAPPA} ident`, KAPPA, "ident", "set"],
    [`${LAMBDA} filter=omega`, LAMBDA, "filter", "omega"],
    [
      "package-lock.json working-tree-encoding=ISO-8859-1",
      "package-lock.json",
      "working-tree-encoding",
      "ISO-8859-1",
    ],
    ["package.json binary", "package.json", "text", "unset"],
    ["[attr]omega eol=crlf\npackage.json omega", "package.json", "eol", "crlf"],
  ])("%s names that file, the attribute and both values", (line, file, attr, value) => {
    const added = repo();
    commit(added, { ".gitattributes": `${line}\n` });
    const r = needsLabel(added);
    changed(r, file, attr, "unspecified", value);
    expect(r.trusted.length, r.out).toBe(2);
  });

  it("reads the values of both revisions, for a changed and for a removed attribute", () => {
    const dir = repo({ ".gitattributes": `${KAPPA} eol=lf\n.nvmrc text\n` });
    commit(dir, { ".gitattributes": `${KAPPA} eol=crlf\n` });
    const r = needsLabel(dir);
    changed(r, KAPPA, "eol", "lf", "crlf");
    changed(r, ".nvmrc", "text", "set", "unspecified");
    expect(r.trusted.length, r.out).toBe(3);
  });

  it("names two attributes of one file, and each file that a pattern reaches", () => {
    const two = repo();
    commit(two, { ".gitattributes": `${KAPPA} text eol=crlf\n` });
    const r = needsLabel(two);
    changed(r, KAPPA, "text", "unspecified", "set");
    changed(r, KAPPA, "eol", "unspecified", "crlf");

    const all = repo();
    commit(all, { ".gitattributes": "* text=auto\n" });
    const names = needsLabel(all);
    const files = [KAPPA, LAMBDA, "package.json", "package-lock.json", ".nvmrc"];
    files.push(
      "action/action.yml",
      "action/lib/run.sh",
      "vitest.config.ts",
      "tests/setup/alpha.ts",
    );
    for (const file of files) changed(names, file, "text", "unspecified", "auto");
    expect(names.trusted.length, names.out).toBe(files.length + 1);
  });

  it("reads a .gitattributes at any level, added, changed and deleted", () => {
    const added = repo();
    commit(added, { "tests/fixtures/locked/S-901/.gitattributes": "*.txt eol=crlf\n" });
    // The file itself is new under a locked path, so another gate fails too: only names count.
    changed(checkPr(added, [LABEL]), LAMBDA, "eol", "unspecified", "crlf");

    const middle = repo({ "tests/.gitattributes": "acceptance/*.ts eol=lf\n" });
    commit(middle, { "tests/.gitattributes": "acceptance/*.ts eol=crlf\n" });
    changed(needsLabel(middle), KAPPA, "eol", "lf", "crlf");

    const deleted = repo({ "tests/.gitattributes": "acceptance/*.ts -text\n" });
    commit(deleted, { "tests/.gitattributes": null });
    changed(needsLabel(deleted), KAPPA, "text", "unset", "unspecified");
  });

  it("names a file that the pull request adds", () => {
    const dir = repo();
    commit(dir, {
      "action/extra.sh": "echo extra\n",
      ".gitattributes": "action/extra.sh eol=crlf\n",
    });
    const r = needsLabel(dir);
    const lines = naming(r, "action/extra.sh");
    expect(lines.filter((l) => /\beol\b.*\bunspecified\b.*\bcrlf\b/.test(l)).length).toBe(1);
  });

  it("follows the protected paths of the workflow, and the setup files of the configuration", () => {
    const files = {
      ".sprint/workflow.yaml": workflow(["spec/locked/**"]),
      "spec/locked/S-901.mu.test.ts": "export const mu = 1;\n",
      "vitest.config.ts": config(INCLUDE, 'globalSetup: "tools/begin.ts",'),
      "tools/begin.ts": "export default () => {};\n",
    };
    const dir = repo(files);
    commit(dir, { ".gitattributes": "*.ts text\n" });
    const r = needsLabel(dir);
    for (const file of ["spec/locked/S-901.mu.test.ts", "tools/begin.ts", "vitest.config.ts"]) {
      changed(r, file, "text", "unspecified", "set");
    }
    expect(r.trusted.length, r.out).toBe(4);
  });

  it("reads the files of a project in a subfolder", () => {
    const dir = repo({}, "app/");
    commit(dir, { "app/.gitattributes": "* eol=lf\n" });
    const r = checkPr(dir, [], { dir: "app" });
    expect(r.code, r.out).toBe(1);
    for (const file of [KAPPA, "package.json", "package-lock.json", ".nvmrc", "vitest.config.ts"]) {
      changed(r, `app/${file}`, "eol", "unspecified", "lf");
    }
  });

  it.each<[string, string | null, string | null]>([
    ["a -diff line is added", null, "*.dat -diff\n"],
    ["a -diff line is removed", "*.dat -diff\n", null],
    ["a merge driver is set on every file", null, "* merge=union -diff\n"],
    ["only files the locked run does not read are reached", null, "src/** text eol=crlf\n"],
    ["a unit test is reached", null, "tests/unit/** ident\n"],
    ["the lines change but not what they say", "* text=auto\n", "# a comment\n*   text=auto\n"],
    ["a later line sets the value it had", null, `${KAPPA} text\n${KAPPA} !text\n`],
  ])("adds nothing when %s", (_, before, after) => {
    const dir = repo(before === null ? {} : { ".gitattributes": before });
    commit(dir, { ".gitattributes": after });
    silent(dir);
  });

  it("adds nothing when the attributes are there but the pull request leaves them alone", () => {
    const dir = repo({ ".gitattributes": "* text=auto\npackage.json eol=lf\n" });
    commit(dir, { "src/code.ts": "export const one = 2;\n" });
    silent(dir);
  });
});

// ---------------------------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------------------------

const MARK = /can load code/;

/** The options named beside the configuration file: key path → whether it is marked. */
function options(r: Run): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const line of r.trusted.slice(1)) {
    const quoted = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? "");
    const key = quoted.find((q) => !/^vitest\.config\.|^tests\//.test(q));
    if (key !== undefined) out[key] = MARK.test(line);
  }
  return out;
}

function configChange(before: string, after: string): Run {
  const dir = repo({ "vitest.config.ts": before });
  commit(dir, { "vitest.config.ts": after });
  const r = needsLabel(dir);
  expect(naming(r, "vitest.config.ts").length, r.out).toBeGreaterThan(0);
  return r;
}

describe("S-065 AC3: a changed Vitest configuration names each option that differs", () => {
  it("names the changed, added and removed options on the list, unmarked, and no other", () => {
    const r = configChange(
      config(INCLUDE, SETUP, "testTimeout: 5_000,", 'exclude: ["a"],', "retry: 1,"),
      config(
        'include: ["tests/*.ts"],',
        SETUP,
        "testTimeout: 6_000,",
        "hookTimeout: 7,",
        "retry: 1,",
      ),
    );
    expect(options(r)).toEqual({
      "test.include": false,
      "test.testTimeout": false,
      "test.exclude": false,
      "test.hookTimeout": false,
    });
  });

  it("names the setup keys unmarked", () => {
    const r = configChange(
      config(INCLUDE, SETUP),
      config(INCLUDE, "setupFiles: [],", 'globalSetup: "tests/setup/alpha.ts",'),
    );
    expect(options(r)).toEqual({ "test.setupFiles": false, "test.globalSetup": false });
  });

  it("marks every other option, at any depth, by its whole key path", () => {
    const r = configChange(
      config(INCLUDE, SETUP, 'environment: "node",', 'coverage: { provider: "v8", all: true },'),
      `export default {
  define: { alpha: "1" },
  include: ["x"],
  test: {
    ${INCLUDE}
    ${SETUP}
    environment: "dom",
    coverage: { provider: "custom", all: true },
    sequence: { hookTimeout: 3 },
    bail: null,
  },
};
`,
    );
    expect(options(r)).toEqual({
      "define.alpha": true,
      include: true,
      "test.environment": true,
      "test.coverage.provider": true,
      "test.sequence.hookTimeout": true,
      "test.bail": true,
    });
  });

  it("names a removed option, a list's change of order and a change of type", () => {
    const r = configChange(
      config(INCLUDE, SETUP, 'pool: "forks",', 'reporters: ["a", "b"],', "retry: 1,", "css: true,"),
      config(INCLUDE, SETUP, 'reporters: ["b", "a"],', 'retry: "1",', "css: { postcss: null },"),
    );
    expect(options(r)).toMatchObject({
      "test.pool": true,
      "test.reporters": true,
      "test.retry": true,
    });
    expect(Object.keys(options(r)).filter((k) => k.startsWith("test.css")).length).toBe(1);
    expect(Object.keys(options(r)).length).toBe(4);
  });

  it("names the file alone when only comments, quotes, number form or key order change", () => {
    const r = configChange(
      config(INCLUDE, SETUP, "testTimeout: 5_000,", 'environment: "node",'),
      config("// note", "environment: 'node',", SETUP, "testTimeout: 5000,", INCLUDE),
    );
    expect(options(r)).toEqual({});
    expect(r.trusted.length, r.out).toBe(2);
  });

  it("compares the options when the configuration moves to another name", () => {
    const dir = repo();
    commit(dir, {
      "vitest.config.ts": null,
      "vitest.config.mts": config(INCLUDE, SETUP, 'environment: "dom",'),
    });
    const r = needsLabel(dir);
    expect(naming(r, "vitest.config.ts").length, r.out).toBeGreaterThan(0);
    expect(naming(r, "vitest.config.mts").length, r.out).toBeGreaterThan(0);
    expect(options(r)).toEqual({ "test.environment": true });
  });

  it("names each option of a first configuration, and of one that goes away", () => {
    const text = config(INCLUDE, 'environment: "node",');
    const named = { "test.include": false, "test.environment": true };
    const first = repo({ "vitest.config.ts": null });
    commit(first, { "vitest.config.ts": text });
    expect(options(needsLabel(first))).toEqual(named);
    const last = repo({ "vitest.config.ts": text });
    commit(last, { "vitest.config.ts": null });
    expect(options(needsLabel(last))).toEqual(named);
  });

  it("names no change that main made after the pull request forked", () => {
    const dir = repo();
    git(dir, ["checkout", "-q", "main"]);
    const files = { "action/new.sh": "echo new\n", ".gitattributes": "package.json eol=lf\n" };
    commit(dir, { ...files, "vitest.config.ts": config(INCLUDE, "retry: 2,") }, "chore: main");
    git(dir, ["checkout", "-q", "topic"]);
    commit(dir, { "src/code.ts": "export const one = 2;\n" });
    silent(dir);
  });

  it("names no option when the configuration does not change", () => {
    const dir = repo({ "vitest.config.ts": config(INCLUDE, SETUP, 'environment: "node",') });
    commit(dir, { "tests/setup/alpha.ts": "export const alpha = 2;\n" });
    const r = needsLabel(dir);
    expect(naming(r, "tests/setup/alpha.ts").length).toBe(1);
    expect(r.trusted.length, r.out).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------
// AC4
// ---------------------------------------------------------------------------------------------

/** `text` with each `%` replaced by the byte 0xff, which is never part of UTF-8. */
const raw = (text: string) => Buffer.from(text.replaceAll("%", "\xff"), "latin1");

/** Adds a file under action/ whose name holds the byte 0xff to the index and the work tree. */
function addRaw(dir: string, name: string) {
  mkdirSync(join(dir, "action"), { recursive: true });
  writeFileSync(Buffer.concat([Buffer.from(`${dir}/action/`), raw(name)]), "x\n");
}

/** Commits `files` where the judge reads it: the merge base, main after the fork, or HEAD. */
function at(where: string, dir: string, change: () => void) {
  const trivial = { "src/code.ts": "export const one = 2;\n" };
  if (where === "HEAD") {
    change();
    commit(dir, {});
    return;
  }
  git(dir, ["checkout", "-q", "main"]);
  change();
  commit(dir, {}, "chore: main");
  if (where === "the merge base") {
    git(dir, ["checkout", "-q", "-B", "topic"]);
  } else git(dir, ["checkout", "-q", "topic"]);
  commit(dir, trivial);
}

const REVISIONS = ["the merge base", "the pull request's base", "HEAD"];

describe("S-065 AC4: the attribute check covers every file of action/", () => {
  it.each(REVISIONS)("a file whose name is not UTF-8, at %s", (where) => {
    const dir = repo();
    at(where, dir, () => {
      addRaw(dir, "nu%.sh");
      // Reaches that one file, by its bytes.
      writeFileSync(join(dir, ".gitattributes"), raw("action/nu%.sh ident\n"));
    });
    const r = failsClosed(dir);
    expect(r.trusted.join("\n")).toMatch(/action\/nu.*ident/);
  });

  it("two names that differ only in such a byte are two files", () => {
    const dir = repo();
    at("the merge base", dir, () => {
      addRaw(dir, "nu%.sh");
      writeFileSync(Buffer.concat([Buffer.from(`${dir}/action/nu`), Buffer.from([0xfe])]), "x\n");
      const line = Buffer.concat([
        Buffer.from("action/nu"),
        Buffer.from([0xfe]),
        Buffer.from(" filter=xi\n"),
      ]);
      writeFileSync(join(dir, ".gitattributes"), line);
    });
    expect(failsClosed(dir).trusted.join("\n")).toMatch(/action\/nu.*filter/);
  });

  it("such a name with none of the attributes passes", () => {
    const dir = repo();
    at("the merge base", dir, () => {
      addRaw(dir, "nu%.sh");
      writeFileSync(join(dir, ".gitattributes"), raw("action/other%.sh ident\n"));
    });
    silent(dir);
  });

  it("such a name gets AC2's comparison too", () => {
    const dir = repo();
    at("the merge base", dir, () => addRaw(dir, "nu%.sh"));
    commit(dir, { ".gitattributes": raw("action/nu%.sh eol=crlf\n") });
    const r = needsLabel(dir);
    expect(r.trusted.length, r.out).toBe(2);
    expect(r.trusted[1]).toMatch(/action\/nu.*eol.*unspecified.*crlf/);
  });

  it("checks 100,000 files like a few, and finds the one with an attribute", () => {
    const dir = repo();
    git(dir, ["checkout", "-q", "main"]);
    const last = "action/many/d99/file-with-a-rather-long-name-099999.txt";
    const lines = ["blob", "mark :1", "data 2", "x", ""];
    lines.push("commit refs/heads/main", "committer F <f@example.invalid> 1700000000 +0000");
    lines.push("data 5", "many", "", `from ${sha(dir, "main")}`);
    for (let i = 0; i < 100_000; i++) {
      const name = `file-with-a-rather-long-name-${String(i).padStart(6, "0")}.txt`;
      lines.push(`M 100644 :1 action/many/d${i % 100}/${name}`);
    }
    git(dir, ["fast-import", "--quiet"], `${lines.join("\n")}\n`);
    // The pull request's commits are made without a work tree of 100,000 files.
    const pull = (path: string, text: string) => {
      git(dir, ["read-tree", "main"]);
      const blob = git(dir, ["hash-object", "-w", "--stdin"], text).trim();
      git(dir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
      const tree = git(dir, ["write-tree"]).trim();
      const head = git(dir, ["commit-tree", tree, "-p", "main", "-m", "a change"]).trim();
      git(dir, ["update-ref", "refs/heads/topic", head]);
      git(dir, ["symbolic-ref", "HEAD", "refs/heads/topic"]);
    };
    pull("src/code.ts", "export const one = 2;\n");
    silent(dir);
    pull(".gitattributes", `${last} ident\n`);
    const r = checkPr(dir, [LABEL]);
    expect(r.code, r.out.slice(0, 2000)).toBe(1);
    expect(naming(r, last).length, r.out.slice(0, 2000)).toBe(1);
  }, 120_000);
});

describe("S-065 AC4: an action that is not a folder fails closed", () => {
  const kinds: [string, (dir: string) => void][] = [
    ["a symbolic link", (dir) => symlinkSync("src", join(dir, "action"))],
    ["a file", (dir) => writeFileSync(join(dir, "action"), "x\n")],
    [
      "a gitlink",
      (dir) => {
        const entry = `160000,${sha(dir, "HEAD")},action`;
        git(dir, ["update-index", "--add", "--cacheinfo", entry]);
      },
    ],
  ];
  const cases = kinds.flatMap(([kind, make]) =>
    REVISIONS.map((where) => [kind, where, make] as const),
  );
  it.each(cases)("%s at %s", (kind, where, make) => {
    const dir = repo();
    at(where, dir, () => {
      git(dir, ["rm", "-r", "-q", "action"]);
      make(dir);
      // `git add -A` would drop a gitlink that has no folder.
      if (kind === "a gitlink") mkdirSync(join(dir, "action"));
    });
    const rev = { HEAD: "HEAD", "the pull request's base": "main", "the merge base": "main" }[
      where
    ];
    const mode = { "a symbolic link": "120000", "a file": "100644", "a gitlink": "160000" }[kind];
    expect(git(dir, ["ls-tree", rev ?? "", "action"]).slice(0, 6)).toBe(mode);
    const r = failsClosed(dir);
    expect(r.trusted.join("\n")).toMatch(/\baction\b(?!\/)/);
  });

  it("a revision with no action is read as today", () => {
    const none = { "action/action.yml": null, "action/lib/run.sh": null };
    const dir = repo(none);
    commit(dir, { "src/code.ts": "export const one = 2;\n" });
    silent(dir);
    commit(dir, { "action/action.yml": "name: first\n" });
    expect(naming(needsLabel(dir), "action/action.yml").length).toBe(1);
    const gone = repo();
    commit(gone, none);
    expect(needsLabel(gone).trusted.length).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------
// AC5
// ---------------------------------------------------------------------------------------------

describe("S-065 AC5: the action and the threat model say what needs the label", () => {
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const description = () =>
    flat(String(parse(readFileSync(resolve("action/action.yml"), "utf8")).description));
  /** The threat model's list items and paragraphs that name the label. */
  const model = () =>
    readFileSync(resolve("docs/security/threat-model.md"), "utf8")
      .split(/\n(?=- |\n)/)
      .map(flat)
      .filter((p) => p.includes(LABEL));

  it("both name the folders, the attributes and the configuration beside the label", () => {
    for (const texts of [[description()], model()]) {
      const text = texts.find((t) => t.includes(".github/workflows/") && t.includes("action/"));
      expect(text).toBeDefined();
      for (const word of ["text", "eol", "crlf", "ident", "filter", "working-tree-encoding"]) {
        expect(text).toMatch(new RegExp(`\\b${word}\\b`));
      }
      expect(text).toContain(".gitattributes");
      expect(text).toContain("vitest.config");
      expect(text).toMatch(/option.{0,300}load code/);
    }
  });

  it("the threat model lists the plain options, and says that every file of action/ is checked", () => {
    const text = model().join(" ");
    for (const key of [
      "include",
      "exclude",
      "testTimeout",
      "hookTimeout",
      "setupFiles",
      "globalSetup",
    ]) {
      expect(text).toContain(`test.${key}`);
    }
    expect(text).toMatch(/every file (of|under) `action\/`[^.]*attribute/i);
  });
});

// ---------------------------------------------------------------------------------------------
// AC6
// ---------------------------------------------------------------------------------------------

describe("S-065 AC6: a pull request with none of these changes is judged as before", () => {
  it.each<[string, Files]>([
    ["code", { "src/code.ts": "export const one = 2;\n" }],
    [
      "paths that only look alike",
      { ".github/dependabot.yml": "a: 1\n", "src/action/inner.ts": "1;\n" },
    ],
    ["docs", { "docs/action/a.md": "a\n", "docs/.github/workflows/b.yml": "b: 1\n" }],
  ])("%s: the four gates pass, with no warning", (_, files) => {
    const dir = repo({ ".gitattributes": "* text=auto\n" });
    commit(dir, files);
    const r = silent(dir);
    const heads = r.out.split("\n").filter((l) => /^\S/.test(l));
    expect(heads.map((l) => l.split(":")[0])).toEqual([
      "✓ oracle",
      "✓ size",
      "✓ story",
      "✓ workflow",
    ]);
    expect(r.out).toContain("✓ workflow: no change to .github/workflows/ or action/");
    expect(r.out).not.toMatch(/::warning/);
  });
});
