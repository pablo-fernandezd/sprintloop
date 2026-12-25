// Stricter acceptance tests for S-042, from the security review of its pull request (round 2,
// ADR 0008). AC2: text inside an HTML comment or a fenced code block does not count, also when the
// comment starts in a line of text that holds other HTML. These fail on the head of round 2 and
// pass with its fix.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const CLI = join(resolve("."), "dist", "cli.js");
const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s042-red2-")));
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
const BETA = "The page opens on a small screen";
const WORKFLOW = JSON.stringify({
  version: 1,
  states: [{ id: "in_progress" }],
  transitions: [],
  oracle: { protected_paths: ["tests/acceptance/**"] },
  limits: { max_pr_changed_lines: 600 },
});
const STORY = `---\nid: S-901\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nsprint: 4\nscope: {include: ["src/**"]}\nhuman_checks: ["${ALPHA}", "${BETA}"]\n---\n`;
const SECTION = [
  "## Human validation",
  "",
  `- [x] ${ALPHA}`,
  `- [x] ${BETA}`,
  "",
  "Validated in: https://chat.example.invalid/m/1",
  "",
];

describe("S-042 AC2: what stands in a comment that a line of text starts does not count", () => {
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

  it("passes with other HTML, and with comments that end, in the text before it", () => {
    const text = ['See <a title="`">this</a> <!-- a note --> and `<?php`.', ""];
    const r = check(...text, ...SECTION);
    expect(r.out).toMatch(/^✓ human: /m);
    expect(r.code, r.out).toBe(0);
  });

  it.each(["See <?a> <!-- ?>", "See <![CDATA[a> <!-- ]]>"])(
    "fails with the section after %s",
    (text) => {
      const r = check(text, "", ...SECTION, "", "<div>", "-->", "</div>");
      expect(r.out).toMatch(/^✗ human: /m);
      for (const words of [ALPHA, BETA]) expect(r.out).toContain(words);
      expect(r.code, r.out).toBe(1);
    },
  );

  it("fails with the link in a comment after a tag that holds a backtick", () => {
    const [link = ""] = SECTION.slice(-2);
    const r = check(...SECTION.slice(0, -2), 'See <a title="`"> <!--', link, "` -->");
    expect(r.out).toMatch(/^✗ human: /m);
    expect(r.out).toContain("Validated in:");
    expect(r.code, r.out).toBe(1);
  });
});
