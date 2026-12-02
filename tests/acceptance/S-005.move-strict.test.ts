// Strict acceptance tests for S-005. Locked oracle: do not edit while S-005 is in progress.
// Written by the clean-context reviewer to close the gaps in S-005.move.test.ts. The checks rest on
// outcomes (exit codes, file bytes, which state and gate names appear, and on which lines), never
// on the wording of a message. Gate commands run from the project root (story notes), so control
// runs flip a gate with a marker file there: `flip-ok` makes gate_ok fail, `flip-red` makes
// gate_red pass.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const STRICT = "tests/fixtures/locked/S-005/strict";
const CLOSED = "tests/fixtures/locked/S-005/strict-closed";
/** The files a move may touch: the workflow, the epics and the stories. */
const TRACKED = [".sprint/workflow.yaml", ".sprint/epics", ".sprint/stories"];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh copy of a fixture in a temp dir, with optional marker files at its root. */
function project(fixture: string, markers: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s005-strict-"));
  dirs.push(dir);
  cpSync(fixture, dir, { recursive: true });
  for (const marker of markers) writeFileSync(join(dir, marker), "");
  return dir;
}

/** Runs spl on `dir`. Lines are trimmed, blank ones dropped and the temp dir name masked. */
function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, ["dist/cli.js", ...args, "--dir", dir], {
    encoding: "utf8",
  });
  const out = `${r.stdout}${r.stderr}`.split(basename(dir)).join("<dir>");
  const lines = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return { code: r.status, out, lines };
}

/** Every tracked file under `root`, byte for byte (latin1 keeps one character per byte). */
function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of TRACKED) {
    const path = join(root, entry);
    const names = statSync(path).isDirectory()
      ? readdirSync(path, { recursive: true, encoding: "utf8" }).map((name) => join(entry, name))
      : [entry];
    for (const name of names) {
      const full = join(root, name);
      if (statSync(full).isFile()) files[name] = readFileSync(full).toString("latin1");
    }
  }
  return files;
}

function frontMatter(text: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error("the story file lost its front matter");
  return { data: parse(match[1] ?? "") as Record<string, unknown>, body: match[2] ?? "" };
}

/** Matches `name` as a whole word, so `on_hold` never matches inside another identifier. */
const word = (name: string) => new RegExp(`\\b${name}\\b`);
const naming = (lines: string[], name: string) => lines.filter((line) => word(name).test(line));

describe("S-005 AC1: a story in refined moved to specified", () => {
  it("changes the status in its file when the transition is declared and its gate passes", () => {
    const dir = project(STRICT);
    const before = snapshot(dir);
    const r = spl(dir, "move", "S-001", "specified");
    expect(r.code).toBe(0);
    const after = snapshot(dir);
    const file = ".sprint/stories/S-001.md";
    const was = frontMatter(before[file] ?? "");
    const now = frontMatter(after[file] ?? "");
    expect(now.data).toEqual({ ...was.data, status: "specified" });
    expect(now.body).toBe(was.body);
    // No other tracked file changed, appeared or disappeared.
    expect({ ...after, [file]: "" }).toEqual({ ...before, [file]: "" });
  });

  it("leaves every file byte for byte when refined -> specified is not declared", () => {
    const dir = project(CLOSED);
    const r = spl(dir, "move", "S-001", "specified");
    expect(r.code).toBe(1);
    expect(snapshot(dir)).toEqual(snapshot(CLOSED));
  });

  it("leaves every file byte for byte when the gate on refined -> specified fails", () => {
    const dir = project(STRICT, ["flip-ok"]);
    const r = spl(dir, "move", "S-001", "specified");
    expect(r.code).toBeGreaterThan(0);
    expect(snapshot(dir)).toEqual(snapshot(STRICT));
  });
});

describe("S-005 AC2: a transition that is not declared", () => {
  // `others` are declared states that are neither allowed next, nor the current, nor the target
  // state: a command that lists every state, instead of the allowed next ones, names them.
  it.each([
    {
      fixture: STRICT,
      story: "S-001",
      from: "refined",
      target: "released",
      next: ["specified", "on_hold"],
      others: ["backlog", "in_progress"],
    },
    {
      fixture: STRICT,
      story: "S-002",
      from: "specified",
      target: "released",
      next: ["in_progress", "on_hold"],
      others: ["backlog", "refined"],
    },
    {
      fixture: CLOSED,
      story: "S-001",
      from: "refined",
      target: "specified",
      next: ["on_hold", "backlog"],
      others: ["in_progress"],
    },
  ])(
    "$from -> $target exits 1 and lists the allowed next states $next, and only those",
    ({ fixture, story, target, next, others }) => {
      const dir = project(fixture);
      const r = spl(dir, "move", story, target);
      expect(r.code).toBe(1);
      for (const state of next) expect(r.out).toMatch(word(state));
      for (const state of others) expect(r.out).not.toMatch(word(state));
      expect(snapshot(dir)).toEqual(snapshot(fixture));
    },
  );
});

describe("S-005 AC3: a transition whose gates fail", () => {
  // specified -> in_progress requires gate_ok and gate_red. By default gate_ok passes and
  // gate_red fails.
  const move = (markers: string[] = []) => {
    const dir = project(STRICT, markers);
    return { dir, ...spl(dir, "move", "S-002", "in_progress") };
  };

  it("does not change the status and leaves every file byte for byte", () => {
    const r = move();
    expect(r.code).toBeGreaterThan(0);
    expect(snapshot(r.dir)).toEqual(snapshot(STRICT));
  });

  it("prints the failing gate as failing", () => {
    const refused = move();
    const allPass = move(["flip-red"]);
    expect(allPass.code).toBe(0);
    // gate_red is named on a line that is not printed when gate_red passes.
    const reported = naming(refused.lines, "gate_red").filter((l) => !allPass.lines.includes(l));
    expect(reported).not.toEqual([]);
  });

  it("never reports the passing gate as failing, on any line", () => {
    const refused = move();
    const bothFail = move(["flip-ok"]);
    const allPass = move(["flip-red"]);
    expect(bothFail.code).toBeGreaterThan(0);
    expect(allPass.code).toBe(0);
    // A line naming gate_ok that is printed when gate_ok fails, and not when every gate passes,
    // reports gate_ok as failing. Here gate_ok passed, so no such line may appear. Lines are
    // compared whole, so a list of failing gates spread over several lines is caught too.
    const wrong = naming(refused.lines, "gate_ok").filter(
      (l) => bothFail.lines.includes(l) && !allPass.lines.includes(l),
    );
    expect(wrong).toEqual([]);
  });

  it("prints every failing gate when more than one fails", () => {
    const bothFail = move(["flip-ok"]);
    const allPass = move(["flip-red"]);
    expect(bothFail.code).toBeGreaterThan(0);
    expect(snapshot(bothFail.dir)).toEqual(snapshot(STRICT));
    for (const gate of ["gate_ok", "gate_red"]) {
      const reported = naming(bothFail.lines, gate).filter((l) => !allPass.lines.includes(l));
      expect(reported, gate).not.toEqual([]);
    }
  });
});
