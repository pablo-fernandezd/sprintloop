// Stricter acceptance tests for S-044, written by the pull request's clean-context reviewer
// (ADR 0008). They assert only what AC1, AC2 and AC3 require.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";

const CLI = resolve("dist/cli.js");
const SKILL = resolve(".claude/skills/sprint-security-review/SKILL.md");
const RANGE = "75d1494..ecb6e55";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function check(findings: unknown[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s044-strict-")));
  dirs.push(root);
  const folder = join(root, ".sprint", "sprints");
  mkdirSync(folder, { recursive: true });
  const block = stringify({ security_review: { range: RANGE, findings } });
  writeFileSync(
    join(folder, "sprint-07.md"),
    `---\nid: sprint-07\nstories: []\n${block}---\n\nText.\n`,
  );
  return spawnSync(process.execPath, [CLI, "check", "sprint", "sprint-7", "--dir", root], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 20_000,
  });
}

const open = (n: number, severity = "low") => ({
  id: `F7-${n}`,
  severity,
  status: "open",
  exploitable: false,
});

describe("S-044 AC3 (strict): what the command prints", () => {
  it("prints text of a finding through printable, when it passes and when it does not", () => {
    const fixed = {
      ...open(1),
      status: "fixed",
      fixed_in: "https://github.com/some::error::owner/some-repo/pull/41",
      fixed_sprint: 7,
    };
    // The file may be refused for this link; whatever is printed holds no workflow command.
    for (const findings of [[fixed], [fixed, open(2, "high")]]) {
      const r = check(findings);
      expect(`${r.stdout}${r.stderr}`).toContain("F7-1");
      expect(`${r.stdout}${r.stderr}`).not.toContain("::");
    }
  });

  it("prints every finding, however many there are", () => {
    const r = check(Array.from({ length: 40 }, (_, i) => open(i + 1)));
    expect(r.status, r.stderr).toBe(0);
    for (let n = 1; n <= 40; n++)
      expect(r.stdout).toMatch(new RegExp(`\\bF7-${n}\\b.*\\blow\\b.*\\bopen\\b`));
  });
});

describe("S-044 AC2 (strict): the skill keeps private details out of public places", () => {
  const steps = readFileSync(SKILL, "utf8")
    .split(/^(?=\d+\. )/m)
    .map((s) => s.replace(/\s+/g, " "));
  const step = (re: RegExp) => steps.find((s) => re.test(s)) ?? "";

  it("gives title, surface and issue to public findings only, and records the issue's number", () => {
    const publicly = step(/by Disclosure/).split("**Public:**")[1] ?? "";
    expect(publicly).toMatch(/issue's number/);
    expect(step(/Write the `security_review` block/)).toMatch(
      /public finding[^.]*`title`[^.]*`surface`[^.]*`issue`/i,
    );
  });

  it("keeps a private finding out of the threat model until its fix merges", () => {
    expect(step(/Update `docs\/security\/threat-model\.md`/)).toMatch(
      /private finding[^.]*until its fix merges/i,
    );
  });
});

describe("S-044 AC1 (strict): the agent reviews the range's diff", () => {
  it("reads the diff of the range of commits", () => {
    const agent = readFileSync(resolve(".claude/agents/security-reviewer.md"), "utf8");
    expect(agent).toMatch(/git diff\b[^`\n]*<from>\.\.<to>/);
  });
});
