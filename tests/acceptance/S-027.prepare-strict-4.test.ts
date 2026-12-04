// Stricter acceptance tests for S-027, written by the pull request's clean-context reviewer under
// ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), in review round 3 of #108.
// AC1: given a valid benchmark, `--out <dir>` gives a workspace whose root commit is the pinned
// tree after the setup; AC2: the ignored files go to deps. `<dir>` may be reached through a
// symlinked folder (macOS's /tmp and /var are such links). They kill mutants of the round-2 link
// check that compare the kernel's real path of a link with the workspace path as given, or resolve
// a dangling link from the folder as given: both refuse every link of a valid benchmark there.
// Offline: the setup is local shell, and `claude` is a stub on PATH. Locked oracle once committed.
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
  readlinkSync,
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s027-r3-")));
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

/**
 * The ledger benchmark on a repository whose pinned commit adds the given relative links whose
 * targets are missing, with `git add --force` (so `*.tmp` matches some of them).
 */
function benchWithLinks(links: Record<string, string>): {
  bench: string;
  src: string;
  commit: string;
} {
  const root = join(scratch, "bench");
  mkdirSync(root);
  const src = join(root, "src");
  git(["clone", "-q", join(FIXTURES, "repo.bundle"), src], scratch);
  git(["checkout", "-q", PINNED], src);
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(src, path)), { recursive: true });
    symlinkSync(target, join(src, path));
  }
  git(["add", "--force", "--", ...Object.keys(links)], src);
  const id = ["-c", "user.name=a", "-c", "user.email=a@example.invalid"];
  git([...id, "commit", "-qm", "pinned"], src);
  const commit = git(["rev-parse", "HEAD"], src).trim();
  cpSync(join(FIXTURES, "ledger"), join(root, "bench"), { recursive: true });
  const yaml = join(root, "bench/benchmark.yaml");
  const text = readFileSync(yaml, "utf8");
  if (!text.includes("url: ../repo.bundle") || !text.includes(PINNED))
    throw new Error("fixture edit failed");
  writeFileSync(yaml, text.replace("url: ../repo.bundle", "url: ../src").replace(PINNED, commit));
  return { bench: join(root, "bench"), src, commit };
}

function prepare(bench: string, out: string) {
  const r = spawnSync(
    process.execPath,
    [CLI, "bench", "prepare", bench, "--condition", "full", "--replica", "1", "--out", out],
    {
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, PATH: `${STUBS}:${process.env.PATH}` },
    },
  );
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
}

/** What the fixture's own setup.sh writes: one tracked file, and its ignored files. */
const SETUP_TRACKED = "generated/stamp.txt";
const SETUP_IGNORED = [
  "install.tmp",
  "node_modules/.bin/fmt",
  "node_modules/fmt/index.js",
  "node_modules/fmt/package.json",
];

describe("S-027 AC1, AC2: an --out reached through a symlinked folder", () => {
  it("prepares the same root commit as a plain --out, with every link inside kept", () => {
    // Pinned relative links whose targets are missing: one that `*.tmp` matches, one it does not.
    const links = { "dangling.tmp": "no-such-target", "docs/next.md": "../no-such-file.md" };
    const { bench, src, commit } = benchWithLinks(links);
    const real = join(scratch, "real");
    mkdirSync(real);
    const alias = join(scratch, "alias");
    symlinkSync(real, alias);

    const plainOut = join(scratch, "plain-out");
    const linkedOut = join(alias, "out");
    const plain = prepare(bench, plainOut);
    const linked = prepare(bench, linkedOut);
    const pinned = entries(commit, src);
    for (const [r, out] of [
      [plain, plainOut],
      [linked, linkedOut],
    ] as const) {
      expect(r.code, `${out}: ${r.text}`).toBe(0);
      const ws = join(out, "workspace");
      const root = entries("HEAD", ws);
      for (const e of pinned) expect(root, `${out}: ${pathOf(e)}`).toContain(e);
      expect(root.map(pathOf).sort()).toEqual([...pinned.map(pathOf), SETUP_TRACKED].sort());
      expect(readlinkSync(join(ws, "dangling.tmp"))).toBe("no-such-target");
      expect(readlinkSync(join(ws, "node_modules/.bin/fmt"))).toBe("../fmt/index.js");
      expect(listFiles(join(out, "deps"))).toEqual(SETUP_IGNORED);
      expect(readlinkSync(join(out, "deps/node_modules/.bin/fmt"))).toBe("../fmt/index.js");
    }
    expect(existsSync(join(real, "out/prepare.json"))).toBe(true);
    const start = (out: string) =>
      JSON.parse(readFileSync(join(out, "prepare.json"), "utf8")).start_commit;
    expect(start(linkedOut)).toBe(start(plainOut));
  }, 60_000);
});
