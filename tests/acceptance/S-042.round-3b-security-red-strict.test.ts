// Stricter acceptance tests for S-042, from the security review of its pull request (end of round
// 3, ADR 0008). AC2: exactly one section, every box with a check's words ticked, and no text of a
// comment counts, also when a line only names a comment or the box stands in HTML. These fail on
// the head after round 3's first fix and pass with the next.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const CLI = join(resolve("."), "dist", "cli.js");
const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s042-red3b-")));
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

const ALPHA = "The list shows the newest entry first";
const BETA = "`<!--` never stands in the page of a closed entry";
const WORKFLOW = JSON.stringify({
  version: 1,
  states: [{ id: "in_progress" }],
  transitions: [],
  oracle: { protected_paths: ["tests/acceptance/**"] },
  limits: { max_pr_changed_lines: 600 },
});
const STORY = `---\nid: S-901\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nsprint: 4\nscope: {include: ["src/**"]}\nhuman_checks: ${JSON.stringify([ALPHA, BETA])}\n---\n`;
const SECTION = [
  "## Human validation",
  "",
  `- [x] ${ALPHA}`,
  `- [x] ${BETA}`,
  "",
  "Validated in: https://chat.example.invalid/m/1",
  "",
];

describe("S-042 AC2: what the page shows counts, and what a comment hides does not", () => {
  let dir = "";
  beforeAll(() => {
    dir = join(base, "repo");
    mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, ".sprint", "workflow.yaml"), WORKFLOW);
    writeFileSync(join(dir, ".sprint", "stories", "S-901.md"), STORY);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: base");
    git(dir, "update-ref", "refs/remotes/origin/main", "main");
    git(dir, "checkout", "-q", "-b", "topic");
    git(dir, "commit", "-q", "--allow-empty", "-m", "feat: change");
  });
  function check(...lines: string[]) {
    const pull_request = {
      number: 7,
      title: "feat: change",
      body: ["Story: S-901", "", ...lines].join("\n"),
      labels: [{ name: "human-validated" }],
      base: { ref: "main", sha: git(dir, "rev-parse", "main") },
      head: { ref: "topic", sha: git(dir, "rev-parse", "topic") },
    };
    const event = join(base, "event.json");
    writeFileSync(event, JSON.stringify({ action: "labeled", number: 7, pull_request }));
    const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
    const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }

  const NAMES = "The page holds `<?a> <!-- ?>` and `<!-- x -->`.";

  it("passes with a line after the section that names comments", () => {
    const r = check(...SECTION, NAMES, "", "## Cost", "", "n/a");
    expect(r.out).toMatch(/^✓ human: /m);
    expect(r.code, r.out).toBe(0);
  });

  it.each([
    ["an open copy after a line that names a comment", [NAMES, "", `- [ ] ${ALPHA}`]],
    ["a second section after such a line", [NAMES, "", ...SECTION]],
    [
      "an open copy after a title that holds a mark",
      ['<div title="<!--">', "</div>", "", `- [ ] ${ALPHA}`],
    ],
    [
      "an open copy after a comment that a line of text ends",
      ["<div>", "<!--", "</div>", "", "text <!-- a note -->", "", `- [ ] ${ALPHA}`],
    ],
  ])("fails with %s", (_, lines) => {
    const r = check(...SECTION, ...lines);
    expect(r.out).toMatch(/^✗ human: /m);
    expect(r.code, r.out).toBe(1);
  });

  it("fails with a box in HTML whose words a comment hides", () => {
    const [title = "", , alpha = "", beta = "", , link = ""] = SECTION;
    const r = check(title, "", alpha, "", "<div>", beta, "-->", "</div>", "", link);
    expect(r.out).toMatch(/^✗ human: /m);
    expect(r.out).toContain(BETA);
    expect(r.code, r.out).toBe(1);
  });
});
