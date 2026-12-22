// Stricter acceptance tests for S-042, written by the clean-context reviewer of its pull request
// (ADR 0008). Locked oracle: do not edit.
//
// AC2. `spl check pr` runs from dist/cli.js on one small repository, with an event file. The tests
//      rest on the exit code, on the gate's mark and on the words that its lines name.
// AC3. The same, on a base branch that does not use Sprintloop yet.
// AC4. `spl report` in both formats, on one small project.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A speed limit is no part of the oracle.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const CLI = join(resolve("."), "dist", "cli.js");
const base = realpathSync(mkdtempSync(join(tmpdir(), "spl-s042-strict-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ENV: Record<string, string> = {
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
/** Writes and commits `files` in `dir`. */
function commit(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: files");
}
/** A story file; JSON values are YAML values. */
function story(id: string, fields: Record<string, unknown> = {}): string {
  const front = { id, title: id, epic: "E1", status: "in_progress", risk: "low", sprint: 4 };
  const all = { ...front, scope: { include: ["src/**"] }, ...fields };
  const lines = Object.entries(all).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join("\n")}\n---\n\n- **AC1.** Given a, When b, Then c.\n`;
}

const WORKFLOW = `${JSON.stringify({
  version: 1,
  states: [{ id: "in_progress" }],
  transitions: [],
  oracle: { protected_paths: ["tests/acceptance/**"] },
  limits: { max_pr_changed_lines: 600 },
})}\n`;
/** `spl check pr` on the branch `topic` of `dir`, for a labelled pull request with this body. */
function run(dir: string, body: string) {
  const file = join(base, "event.json");
  const pull_request = {
    number: 7,
    title: "feat: change",
    body,
    labels: [{ name: "human-validated" }],
    base: { ref: "main", sha: git(dir, "rev-parse", "main") },
    head: { ref: "topic", sha: git(dir, "rev-parse", "topic") },
  };
  writeFileSync(file, JSON.stringify({ action: "edited", number: 7, pull_request }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", file];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const human = /^[✓✗!] human: .*(?:\n {4}.*)*/m.exec(r.stdout)?.[0];
  return { code: r.status, out: `${r.stdout}${r.stderr}`, human };
}

const ONE = "The list shows the newest entry first";
const TWO = "The sound stops when the window closes";
const PAGE = "The page https://docs.example.invalid/start opens on a phone";
const PROOF = "https://files.example.invalid/shot.png";
const VALIDATED = "Validated in: https://chat.example.invalid/m/1";
const box = (words: string) => `- [x] ${words}`;

describe("S-042 AC2 (strict): what the section holds, and where it ends", () => {
  const dir = join(base, "repo");
  beforeAll(() => {
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, {
      ".sprint/workflow.yaml": WORKFLOW,
      ".sprint/stories/S-901.md": story("S-901", { human_checks: [ONE, TWO] }),
      ".sprint/stories/S-902.md": story("S-902", { human_checks: [PAGE], evidence: "required" }),
      ".sprint/stories/S-903.md": "No front matter.\n",
      "src/a.ts": "1;\n",
    });
    git(dir, "checkout", "-q", "-b", "topic");
    commit(dir, { "src/a.ts": "2;\n" });
    git(dir, "update-ref", "refs/remotes/origin/main", "main");
  });

  /** The gate's answer to a body with this section. */
  const judge = (ids: string, ...section: string[]) =>
    run(dir, [`Story: ${ids}`, "", "## Human validation", "", ...section, ""].join("\n"));
  function passes(ids: string, ...section: string[]): void {
    const r = judge(ids, ...section);
    expect(r.human, r.out).toMatch(/^✓/);
    expect(r.code, r.out).toBe(0);
  }
  /** Expects the gate to fail, to name each of `named` and none of `not`. */
  function fails(ids: string, section: string[], named: string[], not: string[] = []): void {
    const r = judge(ids, ...section);
    expect(r.human, r.out).toMatch(/^✗/);
    expect(r.code, r.out).toBe(1);
    for (const text of named) expect(r.human).toContain(text);
    for (const text of not) expect(r.human).not.toContain(text);
  }

  it("takes no link in the check's own words for its evidence", () => {
    fails("S-902", [box(PAGE), "", VALIDATED], [PAGE, "evidence"], ["Validated in:"]);
    passes("S-902", box(PAGE), PROOF, "", VALIDATED);
  });

  it("takes no link in a code block of a nested list for evidence", () => {
    const block = ["  - The output:", "", "    ```", `    ${PROOF}`, "    ```"];
    fails("S-902", [box(PAGE), ...block, "", VALIDATED], [PAGE, "evidence"], ["Validated in:"]);
  });

  it("takes no box in a code block that shows the first line of another one", () => {
    const section = [box(ONE), "", "```", "```sh", box(TWO), "```", "", VALIDATED];
    fails("S-901", section, [TWO], [ONE, "Validated in:"]);
  });

  it("goes on after a line that is no heading and opens no code block", () => {
    for (const line of ["#336 shows it", "---", "- - -", "```npm test``` passed"])
      passes("S-901", box(ONE), "", line, "", box(TWO), "", VALIDATED);
  });

  it("ends at an underlined heading of level 1 or 2, however short the line under it is", () => {
    for (const line of ["=====", "=", "-"])
      fails("S-901", [box(ONE), "", VALIDATED, "", "Notes", line, "", box(TWO)], [TWO], [ONE]);
  });

  it("makes each run of white space one space, whatever white space it is", () => {
    const words = ONE.replace(" ", "\u00a0").replace("newest entry", "newest \u2003entry");
    passes("S-901", box(words), box(TWO), VALIDATED);
  });

  it("takes the link of any line that starts with Validated in:", () => {
    passes("S-901", box(ONE), box(TWO), "", VALIDATED, "", "Validated in:");
  });

  it("reads what stands after a comment on the same line", () => {
    const [name, link] = VALIDATED.split(": ");
    passes("S-901", box(ONE), box(TWO), "", `${name}: <!-- by a person --> ${link}`);
    fails("S-901", [box(ONE), `${box(TWO)} <!-- a --> not`, VALIDATED], [TWO], [ONE]);
  });

  it("names what one story lacks next to the file of another that it cannot read", () => {
    fails("S-901, S-903", [box(ONE), VALIDATED], [".sprint/stories/S-903.md", TWO], [ONE]);
  });
});

describe("S-042 AC3 (strict): a base branch without a .sprint folder", () => {
  it("has no human checks, so the gate prints no line", () => {
    const dir = join(base, "adopts");
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, { "src/a.ts": "1;\n" });
    git(dir, "checkout", "-q", "-b", "topic");
    commit(dir, {
      ".sprint/workflow.yaml": WORKFLOW,
      ".sprint/stories/S-901.md": story("S-901", { human_checks: [ONE] }),
    });
    const r = run(dir, "Story: S-901\n");
    expect(r.out).toMatch(/^✓ story: /m);
    expect(r.out).not.toMatch(/^. human: /m);
  });
});

describe("S-042 AC4 (strict): the report's row of a story", () => {
  it.each(["text", "md"])("is there when its lines add up to no check (%s)", (format) => {
    const dir = join(base, `report-${format}`);
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    const line = { kind: "human_check", story: "S-901", at: "2026-01-08T10:00:00.000Z", checks: 0 };
    commit(dir, {
      ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
      ".sprint/sprints/sprint-04.md": "---\nid: sprint-04\ngoal: G\nstories: [S-901]\n---\n",
      ".sprint/stories/S-901.md": story("S-901"),
      ".sprint/ledger.jsonl": `${JSON.stringify(line)}\n`,
    });
    const args = [CLI, "report", "sprint-04", "--format", format];
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env: ENV });
    expect(r.status, r.stderr).toBe(0);
    const after = r.stdout.split(/^(?:## )?Human checks\n/m)[1] ?? "";
    const row = after.split("\n").find((text) => /^(?:\| )?S-901\b/.test(text)) ?? "";
    const cells = row.split(/ {2,}|\|/).map((cell) => cell.trim());
    expect(cells.filter(Boolean)).toEqual(["S-901", "0", "no data", "no data"]);
  });
});
