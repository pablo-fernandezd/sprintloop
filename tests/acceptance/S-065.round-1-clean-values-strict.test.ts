// Stricter acceptance tests for S-065, written by the clean-context reviewer (ADR 0008).
// AC2: a value that git prints with the same word as another one, but that checkout reads in
// another way, is a change too.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s065-strict-"));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

type Files = Record<string, string | null>;

function commit(dir: string, files: Files) {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    if (text === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a change");
}

const workflow = (...paths: string[]) =>
  `oracle:\n  protected_paths: ${JSON.stringify(paths)}\nlimits:\n  max_pr_changed_lines: 600\n`;
const config = (setup: string) =>
  `export default { test: { include: ["tests/*.ts"], setupFiles: ["${setup}"] } };\n`;

const BASE: Files = {
  ".sprint/workflow.yaml": workflow("tests/acceptance/**"),
  ".sprint/stories/S-901.md": "---\nid: S-901\n---\n",
  "action/action.yml": "name: gates\n",
  "package.json": '{ "name": "fixture" }\n',
  "tests/acceptance/S-901.kappa.test.ts": "export const kappa = 1;\n",
  "spec/locked/mu.txt": "mu\n",
  "vitest.config.ts": config("tools/alpha.ts"),
  "tools/alpha.ts": "export const alpha = 1;\n",
  "tools/beta.ts": "export const beta = 1;\n",
};

function pullRequest(base: Files, change: Files): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, { ...BASE, ...base });
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, change);
  return dir;
}

/** The exit code, and the lines of the `trusted` gate below its heading. */
function check(dir: string, labels: string[]) {
  const event = join(temp(), "event.json");
  const pull_request = {
    number: 7,
    title: "S-901: a change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { sha: git(dir, "rev-parse", "main") },
    head: { sha: git(dir, "rev-parse", "HEAD") },
  };
  writeFileSync(event, JSON.stringify({ pull_request }));
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir, "--event", event], {
    encoding: "utf8",
    env: ENV,
  });
  const out = `${r.stdout}${r.stderr}`;
  const lines: string[] = [];
  let inside = false;
  for (const line of out.split("\n")) {
    if (/^\S/.test(line)) inside = /^[✓✗!] trusted:/.test(line);
    else if (inside && line.trim() !== "") lines.push(line);
  }
  return { code: r.status, out, lines };
}

describe("S-065 AC2: a value that git prints with the same word is still another value", () => {
  const KAPPA = "tests/acceptance/S-901.kappa.test.ts";

  it.each([
    ["-text", "text=unset"],
    ["text=unset", "-text"],
    ["binary", "text=unset -diff -merge"],
  ])("%s to %s, on a file that then gets other bytes at checkout", (was, is) => {
    const lines = (value: string) => `* eol=crlf\n${KAPPA} ${value}\n`;
    const dir = pullRequest({ ".gitattributes": lines(was) }, { ".gitattributes": lines(is) });
    // Without the label it must not pass; a judge that refuses such a value, label or not, is
    // stricter and is accepted too.
    const r = check(dir, []);
    expect(r.code, r.out).toBe(1);
    expect(r.lines.join("\n") || r.out).toMatch(/\btext\b/);
  });
});
