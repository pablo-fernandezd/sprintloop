import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// S-041, round 1 (ADR 0008): the rule holds for every story that `spl check dor` reads, whatever
// its status (AC2), and a check can be written in any script, in a list of any length (AC1).

const CHECK = "The list shows the newest entry first";
const WORKFLOW = `version: 1
states: [{ id: backlog }, { id: refined }, { id: specified }]
transitions:
  - { from: backlog, to: refined, gates: [dor] }
gates:
  dor: { description: Ready. }
human_checks:
  required_for: { risk: [high], touches: [legal] }
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project with one story, S-201: low risk and in the backlog, unless `fields` says otherwise. */
function project(fields: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s041r1-"));
  dirs.push(dir);
  const sprint = join(dir, ".sprint");
  mkdirSync(join(sprint, "stories"), { recursive: true });
  mkdirSync(join(sprint, "epics"));
  writeFileSync(join(sprint, "epics", "E1.md"), "---\nid: E1\ntitle: An epic\nstories: []\n---\n");
  writeFileSync(join(sprint, "workflow.yaml"), WORKFLOW);
  const front = {
    id: "S-201",
    title: "A thing",
    epic: "E1",
    status: "backlog",
    risk: "low",
    sprint: 1,
    depends_on: [],
    scope: { include: ["src/**"] },
    ...fields,
  };
  const lines = Object.entries(front).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  const body = "## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n";
  writeFileSync(join(sprint, "stories", "S-201.md"), `---\n${lines.join("\n")}\n---\n\n${body}`);
  return dir;
}

function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args, "--dir", dir], {
    encoding: "utf8",
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("S-041 AC2, strict: the rule holds for a story in any state", () => {
  it.each([
    ["refined", { risk: "high" }, /ADR 11 point 2.*\bhigh\b/],
    ["refined", { touches: ["legal"] }, /ADR 11 point 2.*\blegal\b/],
    ["specified", { risk: "high" }, /ADR 11 point 2.*\bhigh\b/],
  ])("a %s story with %j needs a check", (status, fields, line) => {
    const without = spl(project({ status, ...fields }), "check", "dor", "S-201");
    expect(without.code, without.out).toBe(1);
    expect(without.out).toMatch(line);
    const dir = project({ status, ...fields, human_checks: [CHECK] });
    const withCheck = spl(dir, "check", "dor", "S-201");
    expect(withCheck.code, withCheck.out).toBe(0);
  });
});

describe("S-041 AC1, strict: checks in any script, and many of them", () => {
  it.each<[string, string[]]>([
    ["Japanese", ["一覧の先頭に最新の項目が出る"]],
    ["Arabic", ["تظهر الصفحة على الهاتف"]],
    ["Cyrillic", ["Страница открывается на телефоне"]],
    ["twenty checks", Array.from({ length: 20 }, (_, i) => `Page ${i + 1} opens on a phone`)],
  ])("accepts %s, and counts it as a check", (_, checks) => {
    const dir = project({ risk: "high", evidence: "required", human_checks: checks });
    for (const args of [["validate"], ["check", "dor", "S-201"]]) {
      const r = spl(dir, ...args);
      expect(r.code, r.out).toBe(0);
    }
  });
});
