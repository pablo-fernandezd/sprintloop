// Reviewer-written acceptance tests for S-027 (ADR 0008), from the clean-context review of #108.
// They assert only what S-027's criteria already require, and kill mutants that the locked tests
// let through: a .git or a .sprint/ left by the setup kept (AC1, AC3), the holdout check limited to
// the first story or to each story's first file, or skipping the workspace files or the git objects
// (AC5). Offline: the setup commands are local shell, and `claude` is a stub on PATH.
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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const FIXTURES = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s027-strict-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

const STUBS = join(scratch, "bin");
mkdirSync(STUBS);
writeFileSync(join(STUBS, "claude"), "#!/bin/sh\nprintf '%s\\n' '4.5.6 (Claude Code)'\n");
chmodSync(join(STUBS, "claude"), 0o755);
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

let n = 0;
/** A copy of the ledger fixture (and its bundle) whose setup is `setup: sh setup.sh && <extra>`. */
function ledgerWith(extra: string): string {
  const root = join(scratch, `bench-${n++}`);
  mkdirSync(root);
  cpSync(join(FIXTURES, "repo.bundle"), join(root, "repo.bundle"));
  cpSync(join(FIXTURES, "ledger"), join(root, "ledger"), { recursive: true });
  const yaml = join(root, "ledger/benchmark.yaml");
  const text = readFileSync(yaml, "utf8");
  if (!text.includes("setup: sh setup.sh\n")) throw new Error("fixture edit failed");
  writeFileSync(yaml, text.replace("setup: sh setup.sh\n", `setup: sh setup.sh && ${extra}\n`));
  return join(root, "ledger");
}

function prepare(bench: string, condition: string, replica = 1) {
  const out = join(scratch, `out-${n++}`);
  const args = ["bench", "prepare", bench, "--condition", condition, "--replica", String(replica)];
  const r = spawnSync(process.execPath, [CLI, ...args, "--out", out], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, PATH: `${STUBS}:${process.env.PATH}` },
  });
  return {
    code: r.status,
    out,
    text: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    stderr: r.stderr ?? "",
  };
}

function git(args: string[], cwd: string): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const lines = (text: string) => text.split("\n").filter((l) => l !== "");

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name;
      if (lstatSync(join(dir, path)).isDirectory()) walk(path);
      else found.push(path);
    }
  };
  walk("");
  return found.sort();
}

/** AC1's object-store assertion on the workspace's own git directory. */
function expectSingleRoot(ws: string, label: string) {
  expect(lines(git(["for-each-ref", "--format=%(refname)"], ws)), label).toHaveLength(1);
  expect(lines(git(["rev-list", "--all"], ws)), label).toHaveLength(1);
  const all = lines(git(["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"], ws));
  const reachable = lines(git(["rev-list", "--objects", "HEAD"], ws)).map((l) => l.split(" ")[0]);
  expect(new Set(all), label).toEqual(new Set(reachable));
  expect(listFiles(join(ws, ".git/hooks")), `${label} hooks`).toEqual([]);
}

describe("S-027 strict AC1: the workspace's .git is the harness's alone", () => {
  it("never keeps a git directory that the setup made: refuses it, or rebuilds a single-root .git", () => {
    // Some setups run `git init` so that install hooks (husky and the like) work. The objects and
    // refs that leaves must not reach the replica's .git.
    // The setup's git ignores the host's git configuration too (prepare passes it no GIT_ variable).
    const g = "GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git";
    const setup =
      `${g} init -q -b main && printf 'stray object from the setup' | ${g} hash-object -w --stdin >/dev/null` +
      ` && ${g} update-ref refs/tags/stray $(printf 'tagged' | ${g} hash-object -w --stdin)`;
    for (const condition of ["full", "baseline"]) {
      const r = prepare(ledgerWith(setup), condition);
      if (r.code === 0) {
        expectSingleRoot(join(r.out, "workspace"), condition);
      } else {
        expect(r.code, `${condition}: ${r.text}`).toBe(1);
        expect(existsSync(r.out), condition).toBe(false);
      }
      expect(readdirSync(TMP), `${condition} temporary files`).toEqual([]);
    }
  }, 60_000);
});

describe("S-027 strict AC3: .sprint/ holds the epic and the workflow, and no story", () => {
  it("never lets a .sprint/ that the setup made reach any condition's workspace", () => {
    const setup =
      "mkdir -p .sprint/stories .sprint/epics && printf 'planted story' > .sprint/stories/S-001.md" +
      " && printf 'planted epic' > .sprint/epics/E9.md";
    for (const condition of ["full", "no-gates", "baseline"]) {
      const r = prepare(ledgerWith(setup), condition);
      if (r.code === 0) {
        const ws = join(r.out, "workspace");
        const expected = condition === "baseline" ? [] : ["epics/E3.md", "workflow.yaml"];
        expect(listFiles(join(ws, ".sprint")), condition).toEqual(expected);
        const tracked = lines(git(["ls-tree", "-r", "--name-only", "HEAD"], ws));
        expect(
          tracked.filter((p) => p.startsWith(".sprint/")),
          condition,
        ).toEqual([]);
      } else {
        expect(r.code, `${condition}: ${r.text}`).toBe(1);
        expect(existsSync(r.out), condition).toBe(false);
      }
    }
  }, 60_000);
});

describe("S-027 strict AC5: every holdout file of every story stays out", () => {
  const HOLDOUTS = [
    "hidden/S-001/total-empty.test.js",
    "hidden/S-002/average-one.test.js",
    "hidden/S-002/average-two.test.js",
  ];

  it("refuses a setup that copies any one holdout file, tracked or ignored, and leaves nothing", () => {
    for (const holdout of HOLDOUTS) {
      for (const target of ["lib/copied.js", "node_modules/copied/index.js"]) {
        const bench = ledgerWith(
          `mkdir -p $(dirname ${target}) && cp '__BENCH__/${holdout}' ${target}`,
        );
        // The benchmark folder's own path, known only after the copy.
        const yaml = join(bench, "benchmark.yaml");
        writeFileSync(yaml, readFileSync(yaml, "utf8").replace("__BENCH__", bench));
        const r = prepare(bench, "full");
        expect(r.code, `${holdout} -> ${target}: ${r.text}`).toBe(1);
        expect(r.stderr, `${holdout} -> ${target}`).toContain(holdout);
        expect(existsSync(r.out), `${holdout} -> ${target}`).toBe(false);
      }
    }
    expect(readdirSync(TMP)).toEqual([]);
  }, 120_000);
});

describe("S-027 strict AC5: holdout bytes in either layer, the files or the git objects", () => {
  // With a `text` attribute, git stores a file's line endings normalised, so a file and its blob
  // can hold different bytes. Each layer must be checked on its own.
  const toCrlf = (file: string) =>
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"),
    );

  it("refuses a holdout file's bytes that reach only the git objects", () => {
    const holdout = "hidden/S-002/average-two.test.js";
    const bench = ledgerWith(
      `printf '*.js text\\n' > .gitattributes && mkdir -p lib && awk '{ printf "%s\\r\\n", $0 }' '__BENCH__/${holdout}' > lib/crlf.js`,
    );
    const yaml = join(bench, "benchmark.yaml");
    writeFileSync(yaml, readFileSync(yaml, "utf8").replace("__BENCH__", bench));
    const r = prepare(bench, "full");
    expect(r.code, r.text).toBe(1);
    expect(r.stderr).toContain(holdout);
    expect(existsSync(r.out)).toBe(false);
  }, 60_000);

  it("refuses a holdout file's bytes that reach only a workspace file", () => {
    const holdout = "hidden/S-002/average-one.test.js";
    const bench = ledgerWith(
      `printf '*.js text\\n' > .gitattributes && mkdir -p lib && cp '__BENCH__/${holdout}' lib/copy.js`,
    );
    toCrlf(join(bench, holdout));
    const yaml = join(bench, "benchmark.yaml");
    writeFileSync(yaml, readFileSync(yaml, "utf8").replace("__BENCH__", bench));
    const r = prepare(bench, "no-gates");
    expect(r.code, r.text).toBe(1);
    expect(r.stderr).toContain(holdout);
    expect(existsSync(r.out)).toBe(false);
  }, 60_000);
});
