// Reviewer-written tests for S-056 (ADR 0008), security review, round 1.
//
// AC2. Only an approved exception takes a story past the cap: `--confirm` does not. The ledger read
//      is the one of the project that `--dir` names. A `review` key that holds no mapping has no
//      whole number in `review.max_rounds`, so the move exits 1 and names the key.
// AC3. The line holds counts only: no option leaves room for a finding's text.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const SHA = "5d1c7e90ab34f2681d0e9b7c4a6f3e2815c0d9b7";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function spl(cwd: string, ...args: string[]) {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** S-301 in_review, with `review` as the text of the review key and one blocking round 2. */
function project(review: string): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s056-strict-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint/stories"), { recursive: true });
  mkdirSync(join(dir, ".sprint/epics"));
  writeFileSync(
    join(dir, ".sprint/workflow.yaml"),
    `version: 1
states: [{ id: in_progress }, { id: in_review }]
transitions:
  - { from: in_review, to: in_progress, gates: [review_cap] }
gates:
  review_cap: { description: The cap. }
review:${review}
`,
  );
  writeFileSync(
    join(dir, ".sprint/epics/E1.md"),
    "---\nid: E1\ntitle: An epic\nstories: []\n---\n",
  );
  writeFileSync(
    join(dir, ".sprint/stories/S-301.md"),
    '---\nid: S-301\ntitle: "A thing"\nepic: E1\nstatus: in_review\nrisk: low\nsprint: 1\ndepends_on: []\nscope: { include: ["src/**"] }\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n',
  );
  const line = {
    kind: "review_round",
    story: "S-301",
    round: 2,
    stage: "pr",
    reviewer: "security",
    commit: SHA,
    blocking: 1,
    follow_up: 0,
    at: "2026-12-20T10:00:00.000Z",
  };
  writeFileSync(join(dir, ".sprint/ledger.jsonl"), `${JSON.stringify(line)}\n`);
  return dir;
}

const statusOf = (dir: string) =>
  /^status: (\S+)$/m.exec(readFileSync(join(dir, ".sprint/stories/S-301.md"), "utf8"))?.[1];

describe("S-056 AC2: what does not take a story past the cap", () => {
  it("refuses at the cap when the gate is named with --confirm", () => {
    const dir = project(" { max_rounds: 2 }");
    const r = spl(dir, "move", "S-301", "in_progress", "--confirm", "review_cap");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/person decides/i);
    expect(statusOf(dir)).toBe("in_review");
  });

  it("reads the ledger and the cap of the project that --dir names", () => {
    const dir = project(" { max_rounds: 2 }");
    const elsewhere = project(" { max_rounds: 9 }");
    rmSync(join(elsewhere, ".sprint/ledger.jsonl"));
    const r = spl(elsewhere, "move", "S-301", "in_progress", "--dir", dir);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/person decides/i);
    expect(statusOf(dir)).toBe("in_review");
  });

  it.each(["", " 2", " two", " []", " [2]", " false"])(
    "exits 1 and names the key when the review key holds no mapping:%s",
    (review) => {
      const dir = project(review);
      const r = spl(dir, "move", "S-301", "in_progress");
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain("review.max_rounds");
      expect(statusOf(dir)).toBe("in_review");
    },
  );
});

describe("S-056 AC3: no option of add-review has room for a finding's text", () => {
  const text = "the gate reads the wrong file";
  it.each<[string, Record<string, string>]>([
    ["a sentence as the reviewer", { reviewer: text }],
    ["a role and a sentence on the next line", { reviewer: `security\n${text}` }],
    ["a hash and a sentence on the next line", { commit: `${SHA}\n${text}` }],
    ["a sentence and a hash on the next line", { commit: `${text}\n${SHA}` }],
    ["a stage and a sentence", { stage: `pr ${text}` }],
    ["a count and a sentence", { blocking: `1 ${text}` }],
    ["a count and a sentence on the next line", { "follow-up": `1\n${text}` }],
  ])("exits 1 for %s and writes nothing", (_, change) => {
    const dir = project(" { max_rounds: 2 }");
    rmSync(join(dir, ".sprint/ledger.jsonl"));
    const options = {
      story: "S-301",
      round: "1",
      reviewer: "security",
      commit: SHA,
      blocking: "1",
      "follow-up": "0",
    };
    const add = (o: Record<string, string>) =>
      spl(dir, "ledger", "add-review", ...Object.entries(o).flatMap(([k, v]) => [`--${k}`, v]));
    const refused = add({ ...options, ...change });
    expect(refused.status, refused.out).toBe(1);
    expect(existsSync(join(dir, ".sprint/ledger.jsonl"))).toBe(false);
    const taken = add(options);
    expect(taken.status, taken.out).toBe(0);
  });
});
