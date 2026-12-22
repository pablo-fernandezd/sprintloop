import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkStoryDod } from "../../../../src/gates/dod/check.js";

const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(commands: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-dod-deadline-"));
  dirs.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  const file = join(dir, ".sprint", "workflow.yaml");
  const list = commands.map((c) => `      - ${JSON.stringify(c)}`).join("\n");
  const text = readFileSync(file, "utf8").replace(
    / {4}commands:\n(?: {6}- .*\n)+/,
    `    commands:\n${list}\n`,
  );
  writeFileSync(file, text);
  return dir;
}

describe("checkStoryDod with a deadline", () => {
  it("starts no command once the deadline has passed, and fails", async () => {
    const dir = project(["node tools/step.mjs amber 0"]);
    const report = await checkStoryDod(dir, "S-301", { deadlineMs: Date.now() - 1 });
    expect(report.kind === "done" && report.ok).toBe(false);
    expect(existsSync(join(dir, "run.log"))).toBe(false);
    expect(JSON.stringify(report)).toContain("ran out");
  });

  it("keeps the deadline when the oracle check is skipped", async () => {
    const dir = project(["node tools/step.mjs amber 0"]);
    const options = { deadlineMs: Date.now() - 1, skipOracle: true };
    const report = await checkStoryDod(dir, "S-301", options);
    expect(report.kind === "done" && report.ok).toBe(false);
    expect(existsSync(join(dir, "run.log"))).toBe(false);
    expect(JSON.stringify(report)).toContain("ran out");
    expect(report.kind === "done" && report.outcomes[0]?.details[0]).toMatch(/skipped/);
  });

  it("cuts a command's own timeout to the time left", async () => {
    const dir = project(['node -e "setTimeout(() => {}, 20000)"', "node tools/step.mjs basil 0"]);
    const started = Date.now();
    const report = await checkStoryDod(dir, "S-301", {
      timeoutMs: 60_000,
      deadlineMs: started + 1000,
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(report.kind === "done" && report.ok).toBe(false);
    expect(existsSync(join(dir, "run.log"))).toBe(false);
  });

  it("bounds the oracle check's git calls by the deadline (a slow git)", async () => {
    const dir = gitProject(["node tools/step.mjs amber 0"]);
    const bin = mkdtempSync(join(tmpdir(), "spl-dod-git-"));
    dirs.push(bin);
    // Only the work-tree reads stall, after the first calls have opened the repository.
    const script = [
      "#!/bin/sh",
      'case " $* " in *" ls-files "*) sleep 15 ;; esac',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion
      'PATH="${PATH#*:}" exec git "$@"',
      "",
    ].join("\n");
    writeFileSync(join(bin, "git"), script, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const started = Date.now();
    const report = await checkStoryDod(dir, "S-301", { deadlineMs: started + 1500 });
    expect(Date.now() - started).toBeLessThan(8000);
    expect(report.kind === "done" && report.ok).toBe(false);
  });

  it("runs the commands that fit before the deadline and none after it", async () => {
    const dir = gitProject([
      "node tools/step.mjs amber 0",
      'node -e "setTimeout(() => {}, 10000)"',
      "node tools/step.mjs basil 0",
    ]);
    // Time enough for git and the first command on a busy machine; the second one ends with it.
    const report = await checkStoryDod(dir, "S-301", { deadlineMs: Date.now() + 5000 });
    expect(report.kind === "done" && report.ok).toBe(false);
    expect(readFileSync(join(dir, "run.log"), "utf8")).toBe("amber\n");
  });

  it("passes when everything ends before the deadline", async () => {
    const dir = gitProject(["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"]);
    const report = await checkStoryDod(dir, "S-301", { deadlineMs: Date.now() + 60_000 });
    expect(report.kind === "done" && report.ok).toBe(true);
    expect(readFileSync(join(dir, "run.log"), "utf8")).toBe("amber\nbasil\n");
  });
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

function git(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** The fixture project with a base commit and the spec commit of S-301. */
function gitProject(commands: string[]): string {
  const dir = project(commands);
  writeFileSync(join(dir, ".gitignore"), "run.log\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A", "--", "tests");
  git(dir, "commit", "-q", "-m", "test(S-301): lock acceptance tests");
  return dir;
}
