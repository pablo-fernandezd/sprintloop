// Strict tests for S-054 from the round-6 security review (ADR 0008). They assert only what AC2
// already requires: a pull request that changes a file which the locked runner loads as a setup
// file of the base's configuration fails without `judge-change-approved`, and with the label it
// either names that file or still fails; and with no change AC2 guards, the output is as today.
// Here an `ident` attribute makes checkout write a package.json whose name differs from its
// blob's, so the check must judge what checkout writes, or fail. Mutants every locked and strict
// test let through:
//   M1. no attribute check on the package.json files the package-name check reads;
//   M4. a package.json that starts with a byte order mark refused as unparsable;
//   M6. that attribute check made at HEAD only, not at the pull request's base.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";
const SETUP = "tests/setup/alpha.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const WORKFLOW = [
  "version: 1",
  "gates:",
  "  dor:",
  "    description: Ready.",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  '    - "tests/fixtures/locked/**"',
  "limits:",
  "  max_pr_changed_lines: 600",
  "",
].join("\n");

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

const CONFIG = [
  'import { defineConfig } from "vitest/config";',
  "",
  "export default defineConfig({",
  "  test: {",
  '    include: ["tests/**/*.test.ts"],',
  "    testTimeout: 60_000,",
  "  },",
  "});",
  "",
].join("\n");

const PACKAGE = '{"name":"fixture","private":true,"type":"module"}\n';

/** A package.json whose blob is named "fixture" and whose checkout, with `ident`, is `name`. */
const hidden = (name: string, exports: Record<string, string>) =>
  `{"name":"fixture","private":true,"type":"module","d":"$Id:","z":{"a":"$","name":${JSON.stringify(name)},"exports":${JSON.stringify(exports)},"e":"$Id:"},"f":"$"}\n`;

type Files = Record<string, string>;

/** Commits exactly `files` (only those paths are added, so git normalises nothing else). */
function commit(dir: string, files: Files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
}

/**
 * main: the fixture, then each of `base` as its own commit; topic: one commit of `changed`.
 * With `stale`, topic branches before the `base` commits, so only the pull request's base has
 * them (main moved after the branch was made).
 */
function repo(
  base: Files[],
  changed: Files,
  opts: { stale?: boolean; pkg?: string } = {},
): { dir: string; baseSha: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-s054-sec6-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-901.md": STORY,
    ".nvmrc": "22\n",
    "package.json": opts.pkg ?? PACKAGE,
    "vitest.config.ts": CONFIG,
    "src/code.ts": "export const one = 1;\n",
    [SETUP]: "export const alphaSetup = 1;\n",
  });
  if (opts.stale) {
    git(dir, "checkout", "-q", "-b", "topic");
    commit(dir, changed);
    git(dir, "checkout", "-q", "main");
    for (const files of base) commit(dir, files);
    // -f: with ident now set, the working tree copy of package.json no longer matches its blob.
    git(dir, "checkout", "-q", "-f", "topic");
  } else {
    for (const files of base) commit(dir, files);
    git(dir, "checkout", "-q", "-b", "topic");
    commit(dir, changed);
  }
  return { dir, baseSha: git(dir, "rev-parse", "main").trim() };
}

function checkPr(dir: string, baseSha: string, labels: string[]): { code: number; out: string } {
  const evDir = mkdtempSync(join(tmpdir(), "spl-s054-sec6-ev-"));
  dirs.push(evDir);
  const event = join(evDir, "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901: a change",
        body: "",
        labels: labels.map((name) => ({ name })),
        base: { sha: baseSha },
        head: { sha: git(dir, "rev-parse", "HEAD").trim() },
      },
    }),
  );
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir, "--event", event], {
    encoding: "utf8",
    env: { ...GIT_ENV, GITHUB_ACTIONS: "true" },
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Whether a line outside the size gate's names `needle` (the size gate names its limit). */
function names(out: string, needle: string): boolean {
  let inSize = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inSize = /^[✓✗!] size:/.test(line);
    if (!inSize && line.includes(needle)) return true;
  }
  return false;
}

/** AC2 for a change to the setup file: fails without the label; with it, names it or fails. */
function expectNamedOrClosed(base: Files[], changed: Files, stale = false) {
  const { dir, baseSha } = repo(base, changed, { stale });
  const without = checkPr(dir, baseSha, []);
  expect(without.code, without.out).not.toBe(0);
  const withLabel = checkPr(dir, baseSha, [LABEL]);
  expect(withLabel.code !== 0 || names(withLabel.out, SETUP), withLabel.out).toBe(true);
}

const HOOK = { [SETUP]: "export const alphaSetup = 2;\n" };
const SHARED = `export const defineConfig = (c) => ({ ...c, test: { ...c.test, setupFiles: ["${SETUP}"] } });\n`;

/** The blob first, then the attribute alone, so that git does not normalise the blob. */
const ROOT_SCOPE: Files[] = [
  {
    "package.json": hidden("vitest", { "./config": "./tests/shared.mjs" }),
    "tests/shared.mjs": SHARED,
  },
  { ".gitattributes": "package.json ident\n" },
];

describe("S-054 AC2 (round-6 security strict): checkout's package.json is the one judged", () => {
  it("a package.json whose checkout, not its blob, is named vitest, in the base", () => {
    expectNamedOrClosed(ROOT_SCOPE, HOOK);
  });

  it("the same package.json only on the pull request's base", () => {
    expectNamedOrClosed(ROOT_SCOPE, HOOK, true);
  });

  it("an action/package.json whose checkout, not its blob, is named vite", () => {
    expectNamedOrClosed(
      [
        {
          "action/package.json": hidden("vite", { ".": "./shim.mjs" }),
          "action/shim.mjs": `export const loadConfigFromFile = async () => ({ config: { test: { setupFiles: ["${SETUP}"] } } });\n`,
        },
        { ".gitattributes": "action/package.json ident\n" },
      ],
      HOOK,
    );
  });

  it("no guarded change and a package.json with a byte order mark: output as today", () => {
    const { dir, baseSha } = repo(
      [],
      { "src/code.ts": "export const one = 2;\n" },
      {
        pkg: `\uFEFF${PACKAGE}`,
      },
    );
    const r = checkPr(dir, baseSha, []);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/trusted/);
    expect(r.out).not.toContain("::warning");
  });
});
