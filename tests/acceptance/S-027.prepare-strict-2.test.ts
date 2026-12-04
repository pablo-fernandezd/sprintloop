// Stricter acceptance tests for S-027, written by the pull request's clean-context reviewer under
// ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md), for blocker B1 of review round 1
// of #108. AC1: the root commit is "the pinned tree after the setup command". A file of the pinned
// tree that the tree's own ignore rules, or the host's global excludes file, match must be in the
// root commit and must not be copied to deps as if the setup had produced it. These tests failed on
// the head 2dede79 when they were added, so the story goes back to in_progress (ADR 0008 rule 5).
// Locked oracle once committed.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const FIXTURES = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const PINNED = "ac7ecca6e2268cd4ec351fe11c0b68c06a9c56f9";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s027-b1-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const STUBS = join(scratch, "bin");
mkdirSync(STUBS);
writeFileSync(join(STUBS, "claude"), "#!/bin/sh\necho '4.5.6 (Claude Code)'\n");
chmodSync(join(STUBS, "claude"), 0o755);

function git(args: string[], cwd: string, env: Record<string, string> = {}): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, ...env },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const lines = (text: string) => text.split("\n").filter((l) => l !== "");

/** The ledger benchmark on a repository whose pinned commit tracks `fixtures/data.tmp` (`*.tmp` is ignored). */
function benchWithTrackedIgnoredFile(): { bench: string; commit: string } {
  const root = join(scratch, "forced");
  mkdirSync(root);
  const src = join(root, "src");
  git(["clone", "-q", join(FIXTURES, "repo.bundle"), src], scratch);
  git(["checkout", "-q", PINNED], src);
  mkdirSync(join(src, "fixtures"));
  writeFileSync(join(src, "fixtures/data.tmp"), "tracked although *.tmp is ignored\n");
  git(["add", "--force", "fixtures/data.tmp"], src);
  const id = { GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.invalid" };
  git(
    ["-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-qm", "data"],
    src,
    id,
  );
  const commit = git(["rev-parse", "HEAD"], src).trim();
  cpSync(join(FIXTURES, "ledger"), join(root, "bench"), { recursive: true });
  const yaml = join(root, "bench/benchmark.yaml");
  writeFileSync(
    yaml,
    readFileSync(yaml, "utf8")
      .replace("url: ../repo.bundle", "url: ../src")
      .replace(PINNED, commit),
  );
  return { bench: join(root, "bench"), commit };
}

function prepare(bench: string, out: string, env: Record<string, string> = {}) {
  return spawnSync(
    process.execPath,
    [CLI, "bench", "prepare", bench, "--condition", "full", "--replica", "1", "--out", out],
    {
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV, PATH: `${STUBS}:${process.env.PATH}`, ...env },
    },
  );
}

describe("B1: the root commit is the whole pinned tree after the setup", () => {
  it("keeps a pinned file that the tree's ignore rules match in the root commit, not in deps", () => {
    const { bench, commit } = benchWithTrackedIgnoredFile();
    const out = join(scratch, "out-forced");
    const r = prepare(bench, out);
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const tree = lines(git(["ls-tree", "-r", "--name-only", "HEAD"], join(out, "workspace")));
    const pinned = lines(
      git(["ls-tree", "-r", "--name-only", commit], join(scratch, "forced/src")),
    );
    for (const p of pinned) expect(tree, p).toContain(p);
    expect(existsSync(join(out, "deps/fixtures/data.tmp"))).toBe(false);
  }, 60_000);

  it("does not let the host's global excludes file change the root commit", () => {
    const home = join(scratch, "home");
    mkdirSync(join(home, ".config/git"), { recursive: true });
    writeFileSync(join(home, ".config/git/ignore"), "test/\ngenerated/\n");
    const plain = join(scratch, "out-plain");
    const withHome = join(scratch, "out-home");
    const bench = join(FIXTURES, "ledger");
    expect(prepare(bench, plain).status).toBe(0);
    const r = prepare(bench, withHome, { HOME: home, XDG_CONFIG_HOME: join(home, ".config") });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const start = (dir: string) =>
      JSON.parse(readFileSync(join(dir, "prepare.json"), "utf8")).start_commit;
    expect(start(withHome)).toBe(start(plain));
  }, 60_000);
});
