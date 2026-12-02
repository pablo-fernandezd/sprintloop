// Acceptance tests for S-006: the executable Definition of Ready (`spl check dor`).
// Locked oracle: do not edit while S-006 is in progress.
//
// The checks rest on outcomes (exit codes, file bytes, which items and ids appear, and on which
// lines), never on the exact wording of a message. Each missing item is recognised by a key:
//   - the criterion item names "Given/When/Then",
//   - the risk item names the word "risk",
//   - the scope item names "scope.include",
//   - an unresolved dependency names the dependency's id (and its status, on the same line).
// Fixtures are copied to a temp dir whose name is masked, so no path can carry these keys.
//
// alpha: a valid project (spl validate passes), so spl move can run its gates.
//   S-101 backlog, ready: depends on S-102 (merged) and S-103 (done).
//   S-114 backlog, ready: no dependencies; its first criterion is not Given/When/Then, its second is.
//   S-111 backlog: no Given/When/Then criterion (the words appear only outside the criteria
//         section, and each criterion lacks one of them), scope.include empty, depends on
//         S-101 (backlog) and S-102 (merged). Risk is set.
//   S-112 backlog: depends on S-103 (done) and S-113 (in_review). Everything else is set.
// beta: stories that `spl validate` rejects; `spl check dor` still reports what is missing.
//   S-121 backlog: no risk, no scope, no criteria section, depends on S-124 (backlog).
//   S-122 backlog: risk "urgent", which is not a risk level. Everything else is set.
//   S-123 backlog: depends on S-199, which does not exist. Everything else is set.
//   S-124 backlog, ready, next to the broken stories above.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ALPHA = "tests/fixtures/locked/S-006/alpha";
const BETA = "tests/fixtures/locked/S-006/beta";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(fixture: string): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s006-"));
  dirs.push(dir);
  cpSync(fixture, dir, { recursive: true });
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

/** Every file under `.sprint/`, byte for byte (latin1 keeps one character per byte). */
function snapshot(root: string): Record<string, string> {
  const base = join(root, ".sprint");
  const files: Record<string, string> = {};
  for (const name of readdirSync(base, { recursive: true, encoding: "utf8" })) {
    const full = join(base, name);
    if (statSync(full).isFile()) files[name] = readFileSync(full).toString("latin1");
  }
  return files;
}

function status(root: string, id: string): unknown {
  const text = readFileSync(join(root, ".sprint", "stories", `${id}.md`), "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return (parse(match?.[1] ?? "") as { status?: unknown } | null)?.status;
}

const word = (name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`);

const ITEMS = {
  criterion: /Given\/When\/Then/,
  risk: /\brisk\b/i,
  scope: /\bscope\.include\b/,
} as const;
type Item = keyof typeof ITEMS;

/** A check that names `missing` items and dependencies, each on its own line, and nothing else. */
function expectMissing(
  lines: string[],
  missing: Item[],
  unresolved: { id: string; status?: string }[],
  resolved: string[],
) {
  const keys: RegExp[] = [...Object.values(ITEMS), ...unresolved.map((d) => word(d.id))];
  const named = (key: RegExp) => lines.filter((line) => key.test(line));
  for (const item of Object.keys(ITEMS) as Item[]) {
    const hits = named(ITEMS[item]);
    if (missing.includes(item)) {
      expect(hits, `${item} is missing and must be listed`).not.toEqual([]);
    } else {
      expect(hits, `${item} is set and must not be listed`).toEqual([]);
    }
  }
  for (const dep of unresolved) {
    const hits = named(word(dep.id));
    expect(hits, `${dep.id} is unresolved and must be listed`).not.toEqual([]);
    if (dep.status) {
      const withStatus = hits.filter((line) => word(dep.status ?? "").test(line));
      expect(withStatus, `${dep.id} must be listed with its status ${dep.status}`).not.toEqual([]);
    }
  }
  for (const id of resolved) expect(named(word(id)), `${id} is resolved`).toEqual([]);
  // Each item is listed on a line of its own: no line names two of them.
  for (const line of lines) {
    expect(keys.filter((key) => key.test(line)).length, line).toBeLessThanOrEqual(1);
  }
}

describe("S-006 AC1: a story that meets the Definition of Ready", () => {
  it.each([
    { fixture: ALPHA, story: "S-101", why: "dependencies merged and done" },
    {
      fixture: ALPHA,
      story: "S-114",
      why: "no dependencies, one Given/When/Then criterion of two",
    },
    { fixture: BETA, story: "S-124", why: "next to stories that fail validation" },
  ])("spl check dor $story exits 0 ($why) and changes no file", ({ fixture, story }) => {
    const dir = project(fixture);
    const r = spl(dir, "check", "dor", story);
    expect(r.code, r.out).toBe(0);
    expect(snapshot(dir)).toEqual(snapshot(fixture));
  });
});

describe("S-006 AC2: a story that misses part of the Definition of Ready", () => {
  it.each([
    {
      fixture: ALPHA,
      story: "S-111",
      missing: ["criterion", "scope"] as Item[],
      unresolved: [{ id: "S-101", status: "backlog" }],
      resolved: ["S-102"],
    },
    {
      fixture: ALPHA,
      story: "S-112",
      missing: [] as Item[],
      unresolved: [{ id: "S-113", status: "in_review" }],
      resolved: ["S-103"],
    },
    {
      fixture: BETA,
      story: "S-121",
      missing: ["criterion", "risk", "scope"] as Item[],
      unresolved: [{ id: "S-124", status: "backlog" }],
      resolved: [],
    },
    {
      fixture: BETA,
      story: "S-122",
      missing: ["risk"] as Item[],
      unresolved: [],
      resolved: [],
    },
    {
      fixture: BETA,
      story: "S-123",
      missing: [] as Item[],
      unresolved: [{ id: "S-199" }],
      resolved: [],
    },
  ])(
    "spl check dor $story exits 1 and lists $missing and the unresolved dependencies, and only those",
    ({ fixture, story, missing, unresolved, resolved }) => {
      const dir = project(fixture);
      const r = spl(dir, "check", "dor", story);
      expect(r.code, r.out).toBe(1);
      expectMissing(r.lines, missing, unresolved, resolved);
      expect(snapshot(dir)).toEqual(snapshot(fixture));
    },
  );

  it("exits non-zero for a story that does not exist", () => {
    const dir = project(ALPHA);
    const r = spl(dir, "check", "dor", "S-150");
    expect(r.code).not.toBe(0);
    expect(r.code).not.toBeNull();
    expect(r.out).toMatch(word("S-150"));
  });
});

describe("S-006 AC3: spl move backlog -> refined runs the same check", () => {
  it.each(["S-101", "S-114"])("moves %s, which is ready, to refined", (story) => {
    const dir = project(ALPHA);
    const before = snapshot(dir);
    const r = spl(dir, "move", story, "refined");
    expect(r.code, r.out).toBe(0);
    expect(status(dir, story)).toBe("refined");
    const file = join("stories", `${story}.md`);
    expect({ ...snapshot(dir), [file]: "" }).toEqual({ ...before, [file]: "" });
  });

  it.each([
    {
      story: "S-111",
      missing: ["criterion", "scope"] as Item[],
      unresolved: [{ id: "S-101", status: "backlog" }],
      resolved: ["S-102"],
    },
    {
      story: "S-112",
      missing: [] as Item[],
      unresolved: [{ id: "S-113", status: "in_review" }],
      resolved: ["S-103"],
    },
  ])(
    "refuses to move $story, lists what spl check dor lists, and changes no file",
    ({ story, missing, unresolved, resolved }) => {
      const dir = project(ALPHA);
      const check = spl(dir, "check", "dor", story);
      const moved = spl(dir, "move", story, "refined");
      expect(moved.code, moved.out).toBe(1);
      expect(snapshot(dir)).toEqual(snapshot(ALPHA));
      expectMissing(moved.lines, missing, unresolved, resolved);
      // Every line in which spl check dor names a missing item is printed by spl move too.
      const keys = [...Object.values(ITEMS), ...unresolved.map((d) => word(d.id))];
      const itemLines = check.lines.filter((line) => keys.some((key) => key.test(line)));
      expect(itemLines).not.toEqual([]);
      for (const line of itemLines) expect(moved.lines).toContain(line);
    },
  );

  it("cannot be bypassed by attesting the dor gate with --confirm", () => {
    const dir = project(ALPHA);
    const r = spl(dir, "move", "S-111", "refined", "--confirm", "dor");
    expect(r.code).toBe(1);
    expect(snapshot(dir)).toEqual(snapshot(ALPHA));
  });
});
