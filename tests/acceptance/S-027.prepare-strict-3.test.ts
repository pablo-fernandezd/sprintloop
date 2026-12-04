// Stricter acceptance tests for S-027, written by the pull request's clean-context reviewer under
// ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), in review round 2 of #108.
// AC1: the root commit is "the pinned tree after the setup command"; AC2: the ignored files the
// setup produced go to deps. They kill mutants of the B1 fix that the locked and strict tests let
// through: the pinned paths read as globs or pathspec magic, or without -z, or from the source's
// HEAD rather than the pinned commit; a pinned path the setup removed still passed to git add; a
// pinned symlink dropped because its target is missing; and the host's global attributes file
// read again. Offline: the setup is local shell, and
// `claude` is a stub on PATH. Locked oracle once committed.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const FIXTURES = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const PINNED = "ac7ecca6e2268cd4ec351fe11c0b68c06a9c56f9";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s027-r2-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const STUBS = join(scratch, "bin");
mkdirSync(STUBS);
writeFileSync(join(STUBS, "claude"), "#!/bin/sh\necho '4.5.6 (Claude Code)'\n");
chmodSync(join(STUBS, "claude"), 0o755);
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

function git(args: string[], cwd: string): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const nul = (text: string) => text.split("\0").filter((l) => l !== "");
/** The entries of a tree as "mode type id\tpath", NUL-separated so that any name survives. */
const entries = (rev: string, cwd: string) => nul(git(["ls-tree", "-r", "-z", rev], cwd)).sort();
const pathOf = (entry: string) => entry.slice(entry.indexOf("\t") + 1);

/** Relative paths of the files and symlinks under `dir`, never following a link. */
function listFiles(dir: string, rel = ""): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const name of readdirSync(join(dir, rel))) {
    const path = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(dir, path)).isDirectory()) found.push(...listFiles(dir, path));
    else found.push(path);
  }
  return found.sort();
}

let n = 0;
type Entry = string | { link: string };
/**
 * The ledger benchmark on a repository whose pinned commit adds `files` with `git add --force`
 * (so `*.tmp` and `node_modules/` match some of them) and appends `setup` to the tree's setup.sh.
 * The source's HEAD stays on another commit, so only the pinned commit names the pinned files.
 */
function benchWith(
  files: Record<string, Entry>,
  setup: string,
): { bench: string; src: string; commit: string } {
  const root = join(scratch, `bench-${n++}`);
  mkdirSync(root);
  const src = join(root, "src");
  git(["clone", "-q", join(FIXTURES, "repo.bundle"), src], scratch);
  git(["checkout", "-q", PINNED], src);
  writeFileSync(join(src, "setup.sh"), `${readFileSync(join(src, "setup.sh"), "utf8")}${setup}`);
  for (const [path, entry] of Object.entries(files)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    if (typeof entry === "string") writeFileSync(join(src, path), entry);
    else symlinkSync(entry.link, join(src, path));
  }
  const list = join(root, "paths");
  writeFileSync(list, ["setup.sh", ...Object.keys(files)].join("\0"));
  const literal = spawnSync(
    "git",
    ["add", "--force", `--pathspec-from-file=${list}`, "--pathspec-file-nul"],
    { cwd: src, encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_LITERAL_PATHSPECS: "1" } },
  );
  if (literal.status !== 0) throw new Error(literal.stderr);
  const id = [
    "-c",
    "user.name=a",
    "-c",
    "user.email=a@example.invalid",
    "-c",
    "core.autocrlf=false",
  ];
  git([...id, "commit", "-qm", "pinned"], src);
  const commit = git(["rev-parse", "HEAD"], src).trim();
  // The source's HEAD is the fixture's default branch (the upstream fix), not the pinned commit.
  git(["branch", "pinned", commit], src);
  git(["checkout", "-q", "upstream-fix"], src);
  cpSync(join(FIXTURES, "ledger"), join(root, "bench"), { recursive: true });
  const yaml = join(root, "bench/benchmark.yaml");
  const text = readFileSync(yaml, "utf8");
  if (!text.includes("url: ../repo.bundle") || !text.includes(PINNED))
    throw new Error("fixture edit failed");
  writeFileSync(yaml, text.replace("url: ../repo.bundle", "url: ../src").replace(PINNED, commit));
  return { bench: join(root, "bench"), src, commit };
}

function prepare(bench: string, env: Record<string, string> = {}) {
  const out = join(scratch, `out-${n++}`);
  const r = spawnSync(
    process.execPath,
    [CLI, "bench", "prepare", bench, "--condition", "full", "--replica", "1", "--out", out],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ...GIT_ENV,
        TMPDIR: TMP,
        PATH: `${STUBS}:${process.env.PATH}`,
        ...env,
      },
    },
  );
  return { out, code: r.status, text: `${r.stdout}${r.stderr}` };
}

/** What the fixture's own setup.sh writes: one tracked file, and its ignored files. */
const SETUP_TRACKED = "generated/stamp.txt";
const SETUP_IGNORED = [
  "install.tmp",
  "node_modules/.bin/fmt",
  "node_modules/fmt/index.js",
  "node_modules/fmt/package.json",
];

describe("S-027 AC1, AC2: pinned files that the ignore rules match, whatever their names", () => {
  it("commits each one as pinned, and copies to deps only the ignored files the setup made", () => {
    // Each name is a pinned file that `*.tmp` or `node_modules/` matches. Read as a glob, `[ab].tmp`
    // and `glob*.tmp` would also take the setup's a.tmp, b.tmp and globX.tmp; read as pathspec
    // magic, `:(exclude)x.tmp` would take every file; without -z, the names with a newline or a
    // non-ASCII letter come back quoted. `dangling.tmp` is a pinned link whose target is missing.
    const names = [
      "a b.tmp",
      "-dash.tmp",
      "new\nline.tmp",
      "ü.tmp",
      "glob*.tmp",
      "[ab].tmp",
      ":(exclude)x.tmp",
      "node_modules/kept/index.js",
    ];
    const files: Record<string, Entry> = Object.fromEntries(
      names.map((p) => [p, `pinned ${JSON.stringify(p)}\n`]),
    );
    files["dangling.tmp"] = { link: "no-such-target" };
    const made = ["a.tmp", "b.tmp", "globX.tmp", "x.tmp", "node_modules/kept/extra.js"];
    const setup = `printf made > a.tmp; printf made > b.tmp; printf made > globX.tmp; printf made > x.tmp
printf made > node_modules/kept/extra.js
`;
    const { bench, src, commit } = benchWith(files, setup);
    const r = prepare(bench);
    expect(r.code, r.text).toBe(0);
    const ws = join(r.out, "workspace");

    const pinned = entries(commit, src);
    const root = entries("HEAD", ws);
    for (const e of pinned) expect(root, JSON.stringify(pathOf(e))).toContain(e);
    expect(root.map(pathOf).sort()).toEqual([...pinned.map(pathOf), SETUP_TRACKED].sort());

    const deps = listFiles(join(r.out, "deps"));
    expect(deps).toEqual([...SETUP_IGNORED, ...made].sort());
  }, 60_000);
});

describe("S-027 AC1: the pinned tree after the setup, when the setup removes or rewrites pinned files", () => {
  it("prepares the replica, without the removed files and with the rewritten bytes", () => {
    const files = {
      "gone.tmp": "pinned, ignored, removed by the setup\n",
      "docs/gone.md": "pinned, removed by the setup\n",
      "keep.tmp": "pinned, ignored, rewritten by the setup\n",
    };
    const setup = "rm gone.tmp docs/gone.md; printf 'after the setup\\n' > keep.tmp\n";
    const { bench, src, commit } = benchWith(files, setup);
    const r = prepare(bench);
    expect(r.code, r.text).toBe(0);
    const ws = join(r.out, "workspace");
    const root = entries("HEAD", ws).map(pathOf);
    const pinned = entries(commit, src).map(pathOf);
    const expected = pinned.filter((p) => p !== "gone.tmp" && p !== "docs/gone.md");
    expect(root.sort()).toEqual([...expected, SETUP_TRACKED].sort());
    expect(git(["show", "HEAD:keep.tmp"], ws)).toBe("after the setup\n");
    expect(listFiles(join(r.out, "deps"))).toEqual(SETUP_IGNORED);
  }, 60_000);
});

describe("S-027 AC1: the host's global attributes file does not change the root commit", () => {
  it("commits a pinned file with CRLF line ends as pinned, whatever ~/.config/git/attributes says", () => {
    const files = { "data/crlf.txt": "one\r\ntwo\r\n", "data/lf.txt": "one\ntwo\n" };
    const { bench, src, commit } = benchWith(files, "");
    const home = join(scratch, "home");
    const xdg = join(scratch, "xdg");
    for (const dir of [join(home, ".config/git"), join(xdg, "git")]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "attributes"), "* text\n*.txt eol=crlf\n");
    }
    const plain = prepare(bench);
    const withHome = prepare(bench, { HOME: home });
    const withXdg = prepare(bench, { HOME: home, XDG_CONFIG_HOME: xdg });
    const pinned = entries(commit, src);
    for (const r of [plain, withHome, withXdg]) {
      expect(r.code, r.text).toBe(0);
      const root = entries("HEAD", join(r.out, "workspace"));
      for (const e of pinned) expect(root, JSON.stringify(pathOf(e))).toContain(e);
    }
    const start = (out: string) =>
      JSON.parse(readFileSync(join(out, "prepare.json"), "utf8")).start_commit;
    expect(start(withHome.out)).toBe(start(plain.out));
    expect(start(withXdg.out)).toBe(start(plain.out));
  }, 60_000);
});
