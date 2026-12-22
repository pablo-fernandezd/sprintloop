// Stricter acceptance tests for S-042, from the security review of its pull request (round 1,
// ADR 0008). AC2: a story file of the base branch that cannot be read fails the `human` gate with
// its path, also when another story of the same pull request has all that it asks for.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const CLI = join(resolve("."), "dist", "cli.js");
const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s042-strict-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ENV = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: base,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const CHECK = "The list shows the newest entry first";
const WORKFLOW = JSON.stringify({
  version: 1,
  states: [{ id: "in_progress" }],
  transitions: [],
  oracle: { protected_paths: ["tests/acceptance/**"] },
  limits: { max_pr_changed_lines: 600 },
});
const story = (id: string, more: string) =>
  `---\nid: ${id}\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nsprint: 4\nscope: {include: ["src/**"]}\n${more}\n---\n`;
const GOOD = story("S-901", `human_checks: ["${CHECK}"]`);
const BODY = [
  "Story: S-901, S-902",
  "",
  "## Human validation",
  "",
  `- [x] ${CHECK}`,
  "",
  "Validated in: https://chat.example.invalid/m/1",
].join("\n");

/** Runs the gates on a pull request of S-901 and S-902, whose copy on `main` is `other`. */
function check(name: string, other: string | { link: string }) {
  const dir = join(base, name);
  const stories = join(dir, ".sprint", "stories");
  const second = join(stories, "S-902.md");
  mkdirSync(stories, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), WORKFLOW);
  writeFileSync(join(stories, "S-901.md"), GOOD);
  if (typeof other === "string") writeFileSync(second, other);
  else symlinkSync(other.link, second);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  git(dir, "checkout", "-q", "-b", "topic");
  // The head has a good copy.
  rmSync(second);
  writeFileSync(second, story("S-902", "touches: []"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "docs: story");
  const pull_request = {
    number: 7,
    title: "feat: change",
    body: BODY,
    labels: [{ name: "human-validated" }],
    base: { ref: "main", sha: git(dir, "rev-parse", "main") },
    head: { ref: "topic", sha: git(dir, "rev-parse", "topic") },
  };
  const event = join(base, `${name}.json`);
  writeFileSync(event, JSON.stringify({ action: "labeled", number: 7, pull_request }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("S-042 AC2: a story file that cannot be read next to a story that is complete", () => {
  it("passes when both can be read", () => {
    const r = check("good", story("S-902", "human_checks: []"));
    expect(r.out).toMatch(/^✓ human: /m);
    expect(r.code, r.out).toBe(0);
  });

  it.each<[string, string, string | { link: string }]>([
    ["a link", "link", { link: "S-901.md" }],
    ["front matter that does not parse", "broken", "---\nid: [\n---\n"],
    ["checks that are no list", "field", story("S-902", "human_checks: yes")],
  ])("fails with the path of %s", (_, name, other) => {
    const r = check(name, other);
    expect(r.out).toMatch(/^✗ human: /m);
    expect(r.out).toContain(".sprint/stories/S-902.md");
    expect(r.code, r.out).toBe(1);
  });
});
