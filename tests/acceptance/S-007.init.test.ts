// Acceptance tests for S-007. Locked oracle: do not edit while S-007 is in progress.
// The checks rest on outcomes (exit codes, the files on disk byte for byte, what `spl validate`
// says about the result, and which paths the output names), not on the wording of a message.
// Fixture and temp dir names avoid the words the tests look for in the output.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const CLI = resolve("dist/cli.js");
const FIXTURES = "tests/fixtures/locked/S-007";
/** The default workflow that `spl init` copies: this repository's own. */
const DEFAULT_WORKFLOW = ".sprint/workflow.yaml";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir, empty or holding a copy of a fixture. */
function project(fixture?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s007-"));
  dirs.push(dir);
  if (fixture) cpSync(join(FIXTURES, fixture), dir, { recursive: true });
  return dir;
}

interface Run {
  code: number | null;
  out: string;
  lines: string[];
}

function run(args: string[], cwd?: string): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    ...(cwd ? { cwd } : {}),
  });
  const out = `${r.stdout}${r.stderr}`;
  const lines = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return { code: r.status, out, lines };
}

/** `spl <args> --dir <dir>`, run from the repository root. */
const spl = (dir: string, ...args: string[]) => run([...args, "--dir", dir]);

/** Every entry under `root`: files by content (latin1, one char per byte), dirs as "<dir>". */
function tree(root: string, prefix = ""): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(join(root, rel)).isDirectory()) {
      entries[rel] = "<dir>";
      Object.assign(entries, tree(root, rel));
    } else {
      entries[rel] = readFileSync(join(root, rel), "latin1");
    }
  }
  return entries;
}

/** Paths under `.sprint/` that the output names, without a trailing slash or punctuation. */
function namedPaths(out: string): Set<string> {
  const found = out.match(/\.sprint(?:\/[\w.-]+)*\/?/g) ?? [];
  return new Set(found.map((p) => p.replace(/\/$/, "")));
}

function expectValid(dir: string) {
  const r = spl(dir, "validate");
  expect(r.out).toMatch(/^OK: 1 epic, 1 story\.$/m);
  expect(r.code).toBe(0);
}

describe("S-007 AC1: init in a repository without .sprint/", () => {
  it("creates the workflow, the three folders and a sample that passes spl validate", () => {
    const dir = project();
    const r = spl(dir, "init");
    expect(r.code).toBe(0);

    const created = tree(dir);
    expect(readdirSync(dir)).toEqual([".sprint"]);
    for (const folder of ["epics", "stories", "sprints"]) {
      expect(created[`.sprint/${folder}`]).toBe("<dir>");
    }
    const workflow = created[".sprint/workflow.yaml"];
    expect(workflow).toBeTypeOf("string");
    expect(parse(workflow ?? "")).toEqual(parse(readFileSync(DEFAULT_WORKFLOW, "utf8")));
    const md = (folder: string) =>
      Object.keys(created).filter((p) => p.startsWith(`.sprint/${folder}/`) && p.endsWith(".md"));
    expect(md("epics")).toHaveLength(1);
    expect(md("stories")).toHaveLength(1);
    expectValid(dir);
  });

  it("defaults to the current directory, leaves other files alone and writes the same files", () => {
    const reference = project();
    expect(spl(reference, "init").code).toBe(0);

    const dir = project("partial");
    rmSync(join(dir, ".sprint"), { recursive: true });
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/index.ts"), "export const answer = 42;\n");
    const before = tree(dir);

    const r = run(["init"], dir);
    expect(r.code).toBe(0);
    const after = tree(dir);
    for (const [path, content] of Object.entries(before)) expect(after[path]).toBe(content);
    const added = Object.keys(after).filter((p) => !(p in before));
    expect(added.every((p) => p === ".sprint" || p.startsWith(".sprint/"))).toBe(true);
    expect(added.sort()).toEqual(Object.keys(tree(reference)).sort());
    for (const path of added) expect(after[path]).toBe(tree(reference)[path]);
    expectValid(dir);
  });
});

describe("S-007 AC2: init in a repository that already has .sprint/", () => {
  const cases: [string, () => string][] = [
    ["a hand-written workflow only", () => project("partial")],
    ["epics, stories and sprints", () => project("populated")],
    [
      "an empty .sprint/ folder",
      () => {
        const dir = project();
        mkdirSync(join(dir, ".sprint"));
        return dir;
      },
    ],
    [
      "a .sprint file instead of a folder",
      () => {
        const dir = project();
        writeFileSync(join(dir, ".sprint"), "not a folder\n");
        return dir;
      },
    ],
  ];

  for (const [name, make] of cases) {
    for (const args of [["init"], ["init", "--dry-run"]]) {
      it(`${name}: \`${args.join(" ")}\` exits 1, explains why and changes nothing`, () => {
        const dir = make();
        const before = tree(dir);
        const r = spl(dir, ...args);
        expect(r.code).toBe(1);
        const explanation = r.lines.filter((l) => l.includes(".sprint") && /exist/i.test(l));
        expect(explanation.length).toBeGreaterThan(0);
        expect(tree(dir)).toEqual(before);
      });
    }
  }
});

describe("S-007 AC3: init --dry-run", () => {
  it("names every path a real init creates, and only those, and writes nothing", () => {
    const reference = project();
    expect(spl(reference, "init").code).toBe(0);
    const created = Object.keys(tree(reference));

    const dir = project();
    const r = spl(dir, "init", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/dry.run|would/i);
    expect(readdirSync(dir)).toEqual([]);

    const named = namedPaths(r.out.split(basename(dir)).join("<dir>"));
    for (const path of created) {
      if (path === ".sprint") continue;
      expect(named, `dry run should name ${path}`).toContain(path);
    }
    for (const path of named) expect(created, `dry run named ${path}`).toContain(path);
  });

  it("writes nothing next to existing files either, when run from the current directory", () => {
    const dir = project("partial");
    rmSync(join(dir, ".sprint"), { recursive: true });
    const before = tree(dir);
    const r = run(["init", "--dry-run"], dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain(".sprint/workflow.yaml");
    expect(tree(dir)).toEqual(before);
  });
});
