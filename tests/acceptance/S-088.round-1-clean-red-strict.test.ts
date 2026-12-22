// A stricter acceptance test for S-088, written by the pull request's clean-context reviewer
// (ADR 0008). AC1: the message of `spl hook post-tool-use` keeps names as they are only in its
// list of files and in the command that it gives to run, so the project's folder, which it names
// too, follows the rule of every message.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const WJ = "\u2060";
const FILE = "tests/acceptance/S-001.a::b.test.ts";

let base = "";
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("S-088 AC1: hook post-tool-use", () => {
  it("shows the project's folder by the rule, and the names in the list and the command as they are", () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "s088-red-")));
    const dir = join(base, "x::y##[z");
    const env = {
      PATH: process.env.PATH,
      HOME: base,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
    };
    const write = (name: string, text: string) => {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    };
    write(
      ".sprint/workflow.yaml",
      JSON.stringify({
        version: 1,
        states: [{ id: "in_progress" }],
        transitions: [],
        gates: {},
        oracle: { protected_paths: ["tests/acceptance/**"] },
      }),
    );
    write(
      ".sprint/stories/S-001.md",
      '---\nid: S-001\ntitle: One\nepic: E1\nstatus: in_progress\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n',
    );
    write(FILE, "1\n");
    for (const args of [
      ["init", "-q", "-b", "main"],
      ["add", "-A"],
      ["commit", "-q", "-m", "x"],
    ])
      expect(spawnSync("git", args, { cwd: dir, env }).status).toBe(0);
    write(FILE, "2\n");
    const input = JSON.stringify({ session_id: "s", cwd: dir });
    const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
      cwd: dir,
      env,
      encoding: "utf8",
      input,
    });
    expect(r.status, r.stderr).toBe(2);
    const lines = r.stderr.split("\n");
    expect(lines.filter((l) => l.includes(FILE))).toHaveLength(2);
    expect(r.stderr).toContain(`/x:${WJ}:y#${WJ}#[z`);
    expect(r.stderr).not.toContain("##[");
    expect(r.stderr.replaceAll(FILE, "")).not.toContain("::");
  });
});
