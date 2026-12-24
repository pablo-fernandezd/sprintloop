// S-066: the judge's notice names every lockfile entry that the install filter refuses, and every
// change to the files that run with the pilot's key. AC1 runs action/registry-only.jq and
// `node dist/cli.js check pr` on the same files; AC2 and AC3 run `spl check pr` alone.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const FILTER = join(ROOT, "action/registry-only.jq");
const CLI = join(ROOT, "dist/cli.js");
const REG = "https://registry.npmjs.org/";
const SHA = `sha512-${"A".repeat(86)}==`;
const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s066-")));
  dirs.push(dir);
  return dir;
}

/** Files by path; null deletes one. */
type Files = Record<string, string | null>;
function write(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

type Json = Record<string, unknown>;
const entry = (path: string, extra: Json = {}): Json => ({
  version: "1.0.0",
  resolved: `${REG}${path}`,
  integrity: SHA,
  ...extra,
});
const pkg = (extra: Json = {}) =>
  JSON.stringify({ name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" }, ...extra });
const lock = (packages: Json, extra: Json = {}) =>
  JSON.stringify({
    name: "h",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } }, ...packages },
    ...extra,
  });

/** Entries that the filter accepts, close to what it refuses. */
const GOOD: Record<string, Json> = {
  "node_modules/a": entry("a/-/a-1.0.0.tgz"),
  "node_modules/@s/b": entry("@s/b/-/b-2.0.0.tgz", { name: "@s/b" }),
  "node_modules/x/node_modules/c": entry("c/-/c-3.0.0.tgz"),
  "node_modules/tar": entry("tar/-/tar-1.0.0.tgz"),
  "node_modules/k.tgzz": entry("k.tgzz/-/k-1.0.0.tgz"),
  "node_modules/every-key": entry("every-key/-/every-key-1.0.0.tgz", {
    dev: true,
    optional: true,
    devOptional: true,
    peer: true,
    dependencies: { l: "^1.0.0", m: "npm:@s/m@>=1 <2 || 3", n: "latest", o: "*", p: "" },
    optionalDependencies: { q: "~1.2.x" },
    peerDependencies: { r: "1 - 2" },
    peerDependenciesMeta: { r: { optional: true } },
    license: "MIT",
    engines: { node: ">=22" },
    os: ["linux"],
    cpu: ["x64"],
    libc: ["glibc"],
    bin: { e: "e.js" },
    funding: { url: "https://example.invalid/" },
    deprecated: "old",
    hasInstallScript: true,
  }),
};

function filterAccepts(lockText: string, pkgText = pkg()): boolean {
  const dir = temp();
  write(dir, { "package.json": pkgText, "package-lock.json": lockText });
  const files = ["--slurpfile", "pkg", join(dir, "package.json"), "-f", FILTER];
  const r = spawnSync("jq", ["-n", "-e", ...files, join(dir, "package-lock.json")]);
  expect(r.error).toBeUndefined();
  return r.status === 0;
}

const STORY = `---
id: S-901
title: "Fixture S-901"
epic: E1
status: in_progress
risk: low
sprint: 1
depends_on: []
scope:
  include: ["src/**"]
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`;
const WORKFLOW = `version: 1
states:
  - id: in_progress
transitions: []
gates: {}
oracle:
  protected_paths:
    - "tests/acceptance/**"
limits:
  max_pr_changed_lines: 600
`;

interface Options {
  /** Files of the base commit, besides the project's own. */
  base?: Files;
  /** The project's folder in the repository, "" or "sub/". */
  prefix?: string;
  /** Whether it runs under GitHub Actions. */
  actions?: boolean;
  /** The pull request's labels. */
  labels?: string[];
}

/** `spl check pr` on a pull request that makes the changes `head`; paths are from the top. */
function checkPr(
  head: Files,
  { base = {}, prefix = "", actions = false, labels = [] }: Options = {},
) {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    [`${prefix}.sprint/workflow.yaml`]: WORKFLOW,
    [`${prefix}.sprint/stories/S-901.md`]: STORY,
    [`${prefix}.sprint/epics/E1.md`]: "---\nid: E1\ntitle: Fixture epic\n---\n",
    [`${prefix}package.json`]: pkg(),
    [`${prefix}package-lock.json`]: lock(GOOD),
    ...base,
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "chore: base");
  const baseSha = git(dir, "rev-parse", "HEAD").trim();
  write(dir, head);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "S-901 change");
  const event = join(temp(), "event.json");
  const pull = {
    number: 7,
    title: "S-901 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
  };
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const r = spawnSync(
    process.execPath,
    [CLI, "check", "pr", "--dir", join(dir, prefix), "--event", event],
    { encoding: "utf8", env: { ...ENV, ...(actions ? { GITHUB_ACTIONS: "true" } : {}) } },
  );
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** The indented lines of the notice that name `what`, an entry ("file: key") or a file. */
const naming = (out: string, what: string) =>
  out.split("\n").filter((l) => l.startsWith(`      ${JSON.stringify(what)}`));
/** Every entry or file of the lockfile notice, in order. */
const allNamed = (out: string) =>
  [...out.matchAll(/^ {6}("(?:[^"\\]|\\.)*package(?:-lock)?\.json(?:[^"\\]|\\.)*")/gm)].map(
    (m) => JSON.parse(m[1] as string) as string,
  );

// ---------------------------------------------------------------------------------------------
// AC1
// ---------------------------------------------------------------------------------------------

/** Entries that the filter refuses, with the words of the notice that say the rule. */
const REFUSED: [string, unknown, RegExp][] = [
  // The folder.
  ["node_modules/%61", entry("%61/-/a-1.0.0.tgz"), /folder that is not a package name/],
  ["node_modules/Up", entry("Up/-/up-1.0.0.tgz"), /folder that is not a package name/],
  ["node_modules/.dot", entry(".dot/-/d-1.0.0.tgz"), /folder that is not a package name/],
  ["node_modules/a/b", entry("a/b/-/b-1.0.0.tgz"), /folder that is not a package name/],
  ["node_modules/nl\n", entry("nl\n/-/nl-1.0.0.tgz"), /folder that is not a package name/],
  ["node_modules/a/node_modules/", entry("/-/a-1.0.0.tgz"), /folder that is not a package name/],
  ["packages/w", { version: "1.0.0" }, /folder that is not a package name/],
  ["lib/node_modules/d", entry("d/-/d-1.0.0.tgz"), /folder that is not a package name/],
  ["node_modules/e.tgz", entry("e.tgz/-/e-1.0.0.tgz"), /folder that ends like a tarball/],
  ["node_modules/e.tar", entry("e.tar/-/e-1.0.0.tgz"), /folder that ends like a tarball/],
  ["node_modules/@s/e.tar.gz", entry("@s/e.tar.gz/-/e-1.tgz"), /folder that ends like a tarball/],
  ["node_modules/f.tgz/node_modules/g", entry("g/-/g-1.tgz"), /folder that ends like a tarball/],
  // The keys.
  ["node_modules/k1", entry("k1/-/k-1.tgz", { hasShrinkwrap: true }), /key "hasShrinkwrap"/],
  ["node_modules/k2", entry("k2/-/k-1.tgz", { inBundle: false }), /key "inBundle"/],
  ["node_modules/k3", entry("k3/-/k-1.tgz", { link: false }), /key "link"/],
  ["node_modules/k4", entry("k4/-/k-1.tgz", { devDependencies: {} }), /key "devDependencies"/],
  ["node_modules/k5", entry("k5/-/k-1.tgz", { zeta: 1, eta: 1 }), /key "zeta".*key "eta"/],
  // The hash.
  ["node_modules/i1", entry("i1/-/i-1.tgz", { integrity: "sha1-AAAA" }), /integrity/],
  ["node_modules/i2", entry("i2/-/i-1.tgz", { integrity: `sha1-A ${SHA}` }), /integrity/],
  ["node_modules/i3", { version: "1.0.0", resolved: `${REG}i3/-/i-1.tgz` }, /integrity/],
  ["node_modules/i4", entry("i4/-/i-1.tgz", { integrity: [SHA] }), /integrity/],
  ["node_modules/i5", entry("i5/-/i-1.tgz", { integrity: "SHA512-AA" }), /integrity/],
  // The dependency specs, by field and by form.
  ...(
    [
      ["dependencies", "git+https://example.invalid/r.git"],
      ["optionalDependencies", "file:../r"],
      ["peerDependencies", "o/r"],
      ["dependencies", "./r"],
      ["dependencies", ".r"],
      ["dependencies", "r.tgz"],
      ["dependencies", "r.TAR.GZ"],
      ["dependencies", "npm:r@.x"],
      ["dependencies", "npm:R@1"],
      ["dependencies", "^1.0.0\n"],
      ["dependencies", "git+https://example.invalid/r.git\n^1.0.0"],
      ["dependencies", 1],
    ] as [string, unknown][]
  ).map(([field, spec], n): [string, unknown, RegExp] => [
    `node_modules/s${n}`,
    entry(`s${n}/-/s-1.tgz`, { [field]: { fine: "^1.0.0", [`dep${n}`]: spec } }),
    new RegExp(`spec outside the registry for "dep${n}"`),
  ]),
  ["node_modules/t1", entry("t1/-/t-1.tgz", { dependencies: ["r"] }), /dependencies/],
  ["node_modules/t2", entry("t2/-/t-1.tgz", { peerDependencies: "r" }), /peerDependencies/],
  // What changes the tree.
  ["node_modules/v1", entry("v1/-/v-1.tgz", { overrides: {} }), /key "overrides"/],
  ["node_modules/v2", entry("v2/-/v-1.tgz", { workspaces: null }), /key "workspaces"/],
  ["node_modules/v3", entry("v3/-/v-1.tgz", { bundleDependencies: [] }), /"bundleDependencies"/],
  ["node_modules/v4", entry("v4/-/v-1.tgz", { bundledDependencies: 0 }), /"bundledDependencies"/],
  // An entry that is not an object.
  ["node_modules/w1", null, /not an object/],
  ["node_modules/w2", [], /not an object/],
];

const FILE = "package-lock.json";

describe("S-066 AC1: the notice names every lockfile entry that the install filter refuses", () => {
  it("names each refused entry with its rule, once, and no entry the filter accepts", () => {
    expect(filterAccepts(lock(GOOD))).toBe(true);
    for (const [key, value] of REFUSED) {
      expect(filterAccepts(lock({ ...GOOD, [key]: value })), key).toBe(false);
    }
    const all = Object.fromEntries(REFUSED.map(([key, value]) => [key, value]));
    const r = checkPr({ [FILE]: lock({ ...GOOD, ...all }) });
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toMatch(/^! workflow: /m);
    for (const [key, , rule] of REFUSED) {
      const lines = naming(r.out, `${FILE}: ${key}`);
      expect(lines, `${key}\n${r.out}`).toHaveLength(1);
      expect(lines[0]).toMatch(rule);
    }
    expect(allNamed(r.out).sort()).toEqual(REFUSED.map(([key]) => `${FILE}: ${key}`).sort());
  });

  it("names only the rules that an entry breaks", () => {
    const r = checkPr({
      [FILE]: lock({
        ...GOOD,
        "node_modules/i": entry("i/-/i-1.tgz", { integrity: "sha1-AAAA" }),
        "node_modules/k": entry("k/-/k-1.tgz", { inBundle: true }),
        "node_modules/both": entry("both/-/b-1.tgz", { integrity: "", inBundle: true }),
      }),
    });
    const [i = "", k = "", both = ""] = ["i", "k", "both"].map(
      (n) => naming(r.out, `${FILE}: node_modules/${n}`)[0],
    );
    expect(i).toMatch(/integrity/);
    expect(i).not.toMatch(/key|folder|spec|registry|tarball/);
    expect(k).toMatch(/key "inBundle"/);
    expect(k).not.toMatch(/integrity|folder|spec|registry|tarball/);
    expect(both).toMatch(/integrity/);
    expect(both).toMatch(/key "inBundle"/);
  });

  it("names a refused entry that the pull request did not touch", () => {
    const text = lock({ ...GOOD, "node_modules/i": entry("i/-/i-1.tgz", { integrity: "x" }) });
    const r = checkPr({ "src/a.ts": "export {};\n" }, { base: { [FILE]: text } });
    expect(r.code).toBe(0);
    expect(naming(r.out, `${FILE}: node_modules/i`)).toHaveLength(1);
  });

  it("names the root entry for a spec or a key that changes the tree", () => {
    for (const [extra, rule] of [
      [{ devDependencies: { r: "file:r" } }, /spec outside the registry for "r"/],
      [{ workspaces: ["w"] }, /key "workspaces"/],
    ] as [Json, RegExp][]) {
      const text = lock({ ...GOOD, "": { name: "h", version: "1.0.0", ...extra } });
      expect(filterAccepts(text)).toBe(false);
      const r = checkPr({ [FILE]: text });
      expect(r.code).toBe(0);
      expect(allNamed(r.out)).toEqual([`${FILE}: `]);
      expect(naming(r.out, `${FILE}: `)[0]).toMatch(rule);
    }
  });

  const markers = {
    "a marker in a value": lock({ ...GOOD }, { name: "h<<<<<<< x" }),
    "a marker in a key": lock({ ...GOOD }, { "=======": 1 }),
    "a marker written with escapes": lock({ ...GOOD }, { name: "MARK" }).replace(
      "MARK",
      "\\u003e".repeat(7),
    ),
  };
  const whole: Record<string, [string, RegExp]> = {
    "lockfileVersion 2": [lock(GOOD, { lockfileVersion: 2 }), /lockfileVersion/],
    "lockfileVersion as text": [lock(GOOD, { lockfileVersion: "3" }), /lockfileVersion/],
    "no lockfileVersion": [lock(GOOD, { lockfileVersion: undefined }), /lockfileVersion/],
    "a list of packages": [lock({}, { packages: [] }), /packages/],
    "no packages": [lock({}, { packages: undefined }), /packages/],
    ...Object.fromEntries(Object.entries(markers).map(([k, v]) => [k, [v, /conflict marker/]])),
  };
  for (const [what, [text, rule]] of Object.entries(whole)) {
    it(`names the lockfile for ${what}`, () => {
      expect(filterAccepts(text)).toBe(false);
      const r = checkPr({ [FILE]: text });
      expect(r.code, r.out + r.err).toBe(0);
      expect(allNamed(r.out)).toEqual([FILE]);
      expect(naming(r.out, FILE)[0]).toMatch(rule);
    });
  }

  it("names the lockfile for a marker that a repeated key hides from the filter", () => {
    const text = lock(GOOD).replace('"name":"h"', '"name":"|||||||","name":"h"');
    expect(JSON.parse(text).name).toBe("h");
    const r = checkPr({ [FILE]: text });
    expect(r.code).toBe(0);
    expect(naming(r.out, FILE)[0]).toMatch(/conflict marker/);
  });

  it("names the lockfile for more than one JSON value, or none", () => {
    for (const text of [`${lock(GOOD)}\n${lock(GOOD)}`, `{}\n${lock(GOOD)}`, ""]) {
      expect(filterAccepts(text)).toBe(false);
      const r = checkPr({ [FILE]: text });
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^! workflow: /m);
      expect(r.out).toContain("package-lock.json: does not parse");
    }
  });

  it("names a refused entry as well when the whole lockfile is refused, or the base's is broken", () => {
    const bad = { ...GOOD, "node_modules/k": entry("k/-/k-1.tgz", { inBundle: true }) };
    const r = checkPr({ [FILE]: lock(bad, { lockfileVersion: 1 }) });
    expect(allNamed(r.out)).toEqual([FILE, `${FILE}: node_modules/k`]);
    const broken = checkPr({ [FILE]: lock(bad) }, { base: { [FILE]: "{ nope" } });
    expect(broken.code).toBe(0);
    expect(allNamed(broken.out)).toEqual([`${FILE}: node_modules/k`]);
  });

  const packages: Record<string, [string, RegExp]> = {
    "a spec in dependencies": [pkg({ dependencies: { r: "github:o/r" } }), /registry for "r"/],
    "a spec in devDependencies": [pkg({ devDependencies: { r: "../r" } }), /registry for "r"/],
    "a spec in optionalDependencies": [
      pkg({ optionalDependencies: { r: "https://example.invalid/r" } }),
      /registry for "r"/,
    ],
    "a spec in peerDependencies": [pkg({ peerDependencies: { r: "x.tar" } }), /registry for "r"/],
    overrides: [pkg({ overrides: { a: "1" } }), /key "overrides"/],
    workspaces: [pkg({ workspaces: ["w"] }), /key "workspaces"/],
    bundleDependencies: [pkg({ bundleDependencies: ["a"] }), /key "bundleDependencies"/],
    bundledDependencies: [pkg({ bundledDependencies: ["a"] }), /key "bundledDependencies"/],
    "a marker": [pkg({ description: "=======" }), /conflict marker/],
    "two JSON values": [`${pkg()}\n${pkg()}`, /does not parse/],
    "a list": ["[]", /not an object/],
  };
  for (const [what, [text, rule]] of Object.entries(packages)) {
    it(`names package.json, and not the lockfile, for ${what}`, () => {
      expect(filterAccepts(lock(GOOD), text)).toBe(false);
      const r = checkPr({ "package.json": text });
      // The gate of S-054 already fails a package.json that does not parse; the notice never does.
      const parses = !/^✗ trusted: .*package\.json does not parse$/m.test(r.out);
      expect(r.code, r.out + r.err).toBe(parses ? 0 : 1);
      expect(r.out).toMatch(/^! workflow: /m);
      expect(allNamed(r.out)).toEqual(["package.json"]);
      expect(naming(r.out, "package.json")[0]).toMatch(rule);
    });
  }

  it("names the files of a project in a folder by their path from the top", () => {
    const r = checkPr(
      {
        "sub/package.json": pkg({ workspaces: ["w"] }),
        "sub/package-lock.json": lock({ "node_modules/i": entry("i/-/i-1.tgz", { zeta: 1 }) }),
      },
      { prefix: "sub/", base: { "package.json": "[]", "package-lock.json": "[]" } },
    );
    expect(r.code, r.out + r.err).toBe(0);
    expect(allNamed(r.out)).toEqual(["sub/package.json", "sub/package-lock.json: node_modules/i"]);
    expect(naming(r.out, "sub/package.json")[0]).toMatch(/key "workspaces"/);
  });

  it("keeps the words of the earlier notes, alone or next to a new one", () => {
    const v = (extra: Json = {}) => entry("vitest/-/vitest-5.0.0.tgz", extra);
    const before = {
      ...GOOD,
      "node_modules/vitest": v(),
      "node_modules/vite": entry("vite/-/v.tgz"),
    };
    const r = checkPr(
      {
        [FILE]: lock({
          ...GOOD,
          "node_modules/vitest": v({ version: "5.0.1", inBundle: true }),
          "node_modules/l": { resolved: "docs/l", link: true },
          "node_modules/m": { ...entry(""), resolved: "https://example.invalid/m.tgz" },
          "node_modules/n": entry("o/-/n-1.0.0.tgz"),
        }),
      },
      { base: { [FILE]: lock(before) } },
    );
    const note = (key: string) => naming(r.out, `${FILE}: node_modules/${key}`)[0];
    expect(note("vitest")).toMatch(/\(changed, .*key "inBundle"/);
    expect(note("vite")).toMatch(/ \(removed\)$/);
    expect(note("l")).toMatch(/ \(a link\)$/);
    expect(note("m")).toMatch(/ \(not from the registry\)$/);
    expect(note("n")).toMatch(/ \(another package's tarball\)$/);
    expect(allNamed(r.out)).toHaveLength(5);
  });

  it("puts the refused entries in the annotation under GitHub Actions", () => {
    const text = lock({ ...GOOD, "node_modules/k": entry("k/-/k-1.tgz", { inBundle: true }) });
    const warnings = checkPr({ [FILE]: text }, { actions: true })
      .out.split("\n")
      .filter((l) => l.startsWith("::warning"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/node_modules\/k".*key "inBundle"/);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2
// ---------------------------------------------------------------------------------------------

const PILOT = /changes the benchmark workflow or its container, which run with the pilot's key/;
const BENCH: Files = {
  "bench/actions/one.yml": "on: workflow_dispatch\n",
  "bench/actions/keep.yml": "on: workflow_dispatch # keep\n",
  "bench/container/Image": "FROM scratch\n",
  "bench/container/deep/er/run.sh": "exit 0\n",
  "bench/tasks/t.md": "task\n",
};
const NOTHING = "✓ workflow: no change to .github/workflows/ or action/";

describe("S-066 AC2: the notice names every change to the files that run with the pilot's key", () => {
  const cases: Record<string, [Files, string[]]> = {
    "an added file": [{ "bench/actions/new.yml": "x\n" }, ["bench/actions/new.yml"]],
    "an added file in a new folder": [
      { "bench/container/a/b/c": "x\n" },
      ["bench/container/a/b/c"],
    ],
    "a changed file": [{ "bench/container/Image": "FROM x\n" }, ["bench/container/Image"]],
    "a changed file in a subfolder": [
      { "bench/container/deep/er/run.sh": "exit 1\n" },
      ["bench/container/deep/er/run.sh"],
    ],
    "a deleted file": [{ "bench/actions/one.yml": null }, ["bench/actions/one.yml"]],
    "a renamed file, by both names": [
      { "bench/actions/one.yml": null, "bench/actions/two.yml": "on: workflow_dispatch\n" },
      ["bench/actions/one.yml", "bench/actions/two.yml"],
    ],
    "a file moved from one folder to the other": [
      { "bench/container/Image": null, "bench/actions/Image": "FROM scratch\n" },
      ["bench/actions/Image", "bench/container/Image"],
    ],
    "a file moved out": [
      { "bench/container/Image": null, "docs/Image": "FROM scratch\n" },
      ["bench/container/Image"],
    ],
  };
  for (const [what, [head, paths]] of Object.entries(cases)) {
    it(`names ${what}`, () => {
      const r = checkPr(head, { base: BENCH, actions: true });
      expect(r.code, r.out + r.err).toBe(0);
      const lines = r.out.split("\n");
      const first = lines.findIndex((l) => l.startsWith("! workflow: "));
      expect(lines[first], r.out).toMatch(PILOT);
      expect(lines.slice(first + 1, first + 1 + paths.length)).toEqual(
        paths.map((p) => `      ${JSON.stringify(p)}`),
      );
      expect(lines[first + 1 + paths.length]).toMatch(/^::warning /);
      const warnings = lines.filter((l) => l.startsWith("::"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(PILOT);
      for (const p of paths) expect(warnings[0]).toContain(JSON.stringify(p));
    });
  }

  it("prints no annotation outside GitHub Actions", () => {
    const r = checkPr({ "bench/actions/one.yml": "x\n" }, { base: BENCH });
    expect(r.out).toMatch(PILOT);
    expect(r.out).not.toContain("::");
  });

  it("prints today's line for changes elsewhere, near those folders included", () => {
    const r = checkPr(
      {
        "bench/tasks/t.md": "other\n",
        "bench/actions.md": "x\n",
        "bench/containers/x": "x\n",
        "bench/README.md": "x\n",
        "docs/bench/actions/x.md": "x\n",
        "Bench/actions/x": "x\n",
      },
      { base: BENCH, actions: true },
    );
    expect(r.code).toBe(0);
    expect(r.out.split("\n")).toContain(NOTHING);
    expect(r.out).not.toMatch(/pilot|::warning/);
  });

  it("reads those folders at the repository's top, wherever the project is", () => {
    const at = { prefix: "sub/", base: { ...BENCH, "sub/bench/actions/z.yml": "x\n" } };
    const top = checkPr({ "bench/actions/one.yml": "x\n" }, at);
    expect(top.code, top.out + top.err).toBe(0);
    expect(top.out).toMatch(PILOT);
    expect(top.out).toContain('"bench/actions/one.yml"');
    const sub = checkPr({ "sub/bench/actions/z.yml": "y\n" }, at);
    expect(sub.out.split("\n")).toContain(NOTHING);
  });

  it("names each path under its own heading when the judge's files and the lockfile change too", () => {
    const r = checkPr(
      {
        "bench/actions/one.yml": "x\n",
        "action/a.sh": "x\n",
        [FILE]: lock({ ...GOOD, "node_modules/k": entry("k/-/k-1.tgz", { inBundle: true }) }),
      },
      { base: BENCH, actions: true, labels: ["judge-change-approved"] },
    );
    expect(r.code).toBe(0);
    const heads: Record<string, string[]> = {};
    let head = "";
    for (const line of r.out.slice(r.out.indexOf("! workflow: ")).split("\n")) {
      if (line.startsWith("::")) break;
      if (line.startsWith("      ")) heads[head]?.push(line.trim());
      else {
        head = line;
        heads[head] = [];
      }
    }
    const under = (p: RegExp) => Object.entries(heads).find(([h]) => p.test(h))?.[1];
    expect(under(/changes the job that judges it/)).toEqual(['"action/a.sh"']);
    expect(under(PILOT)).toEqual(['"bench/actions/one.yml"']);
    expect(under(/packages that run the locked tests/)).toHaveLength(1);
    const warning = r.out.split("\n").filter((l) => l.startsWith("::warning"));
    expect(warning).toHaveLength(1);
    for (const p of ["action/a.sh", "bench/actions/one.yml", "node_modules/k"]) {
      expect(warning[0]).toContain(p);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// AC3
// ---------------------------------------------------------------------------------------------

describe("S-066 AC3: with nothing refused and no such change, the output is byte for byte as before", () => {
  const start = (lines: number, excluded: number) =>
    [
      "✓ oracle: no locked file changed",
      `✓ size: ${lines} changed lines of code (limit 600: limits.max_pr_changed_lines, the smaller of the merge base and HEAD)`,
      `    ${excluded} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
      "✓ story: references S-901",
      "",
    ].join("\n");
  const vitest = (version: string) =>
    lock({ ...GOOD, "node_modules/vitest": entry(`vitest/-/vitest-${version}.tgz`, { version }) });

  it("for a change of code only", () => {
    const r = checkPr({ "src/a.ts": "export {};\n" }, { actions: true });
    expect(r).toEqual({ code: 0, out: `${start(1, 0)}${NOTHING}\n`, err: "" });
  });

  it("for a lockfile whose entries all pass, and for a project without one", () => {
    const more = lock({ ...GOOD, "node_modules/z": entry("z/-/z-1.tgz") });
    const added = checkPr({ [FILE]: more }, { actions: true });
    expect(added).toEqual({ code: 0, out: `${start(0, 2)}${NOTHING}\n`, err: "" });
    // No install without a lockfile: package.json is not judged.
    const r = checkPr({ [FILE]: null, "package.json": pkg({ workspaces: ["w"] }) });
    expect(r).toEqual({ code: 0, out: `${start(2, 1)}${NOTHING}\n`, err: "" });
  });

  it("for a new version of the test runner", () => {
    const r = checkPr({ [FILE]: vitest("5.0.1") }, { base: { [FILE]: vitest("5.0.0") } });
    const notice = [
      "! workflow: the pull request changes the packages that run the locked tests:",
      '      "package-lock.json: node_modules/vitest" (changed)',
      "",
    ].join("\n");
    expect(r).toEqual({ code: 0, out: start(0, 2) + notice, err: "" });
  });

  it("for a base lockfile that does not parse, and for a change to action/", () => {
    const r = checkPr(
      { [FILE]: vitest("5.0.1"), "action/a.sh": "x\n" },
      { base: { [FILE]: "{ nope" }, actions: true, labels: ["judge-change-approved"] },
    );
    const notice = [
      "! workflow: the pull request changes the job that judges it; review these files with care:",
      '      "action/a.sh"',
      "    the pull request changes the packages that run the locked tests:",
      "      package-lock.json: does not parse, so its test runner is unknown",
      // S-065: a change to action/ needs this label, and the gate says so (X-020).
      "✓ trusted: files or keys the judge trusts changed, allowed by the label judge-change-approved:",
      '      "action/a.sh" (how the locked tests run)',
      '::warning title=spl-gates::the pull request changes the job that judges it; review these files with care: "action/a.sh" the pull request changes the packages that run the locked tests: package-lock.json: does not parse, so its test runner is unknown',
      "",
    ].join("\n");
    expect(r).toEqual({ code: 0, out: start(1, 2) + notice, err: "" });
  });
});
