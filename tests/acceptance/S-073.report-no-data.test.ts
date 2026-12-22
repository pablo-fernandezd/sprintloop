// Acceptance tests for S-073: `spl report` says "no data" where nothing was recorded, and names
// every file it could not read.
// Locked oracle: do not edit while S-073 is in progress.
//
// Each test writes a small project to a temp dir, commits it with an isolated git config and runs
// the built CLI (`dist/cli.js`) on it. sprint-04 lists S-301 and S-302, sprint-05 lists S-303.
// AC8 (the files of S-018, S-025, S-037 and S-039 pass) is those files themselves.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = join(process.cwd(), "dist", "cli.js");
const FORMATS = ["text", "md"] as const;
const LEDGER = ".sprint/ledger.jsonl";
const AT = "2026-01-08T10:00:00.000Z";

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const storyPath = (id: string) => `.sprint/stories/${id}.md`;

function story(id: string, title = `Title of ${id}`, extra = ""): string {
  return `---
id: ${id}
title: ${JSON.stringify(title)}
epic: E1
status: in_progress
risk: low
sprint: ${id === "S-303" ? 5 : 4}
${extra}scope:
  include: ["src/**"]
---

## Story

Text.
`;
}

/** Writes the project, and commits it unless `commit` is false. */
function project(files: Record<string, string> = {}, commit = true): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s073-")));
  temps.push(dir);
  for (const d of ["epics", "stories", "sprints"]) {
    mkdirSync(join(dir, ".sprint", d), { recursive: true });
  }
  const all: Record<string, string> = {
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\nstories: [S-301, S-302, S-303]\n---\n",
    ".sprint/sprints/sprint-04.md":
      "---\nid: sprint-04\ngoal: First goal\nstories: [S-301, S-302]\n---\n",
    ".sprint/sprints/sprint-05.md": "---\nid: sprint-05\nstories: [S-303]\n---\n",
    [storyPath("S-301")]: story("S-301"),
    [storyPath("S-302")]: story("S-302"),
    [storyPath("S-303")]: story("S-303"),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) writeFileSync(join(dir, path), text);
  git(dir, "init", "-q", "-b", "main");
  if (commit) {
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "initial");
  }
  return dir;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function spl(cwd: string, args: string[], user: { uid?: number; gid?: number } = {}): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: GIT_ENV,
    encoding: "utf8",
    timeout: 60_000,
    ...user,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const report = (dir: string, sprint: string, format: string) =>
  spl(dir, ["report", sprint, "--format", format]);

const tokens = (total: number) => ({
  input: total,
  output: 0,
  cache_creation: 0,
  cache_read: 0,
  total,
});

const session = (id: string, storyId: string | null) => ({
  session_id: id,
  story: storyId,
  reason: "other",
  ended_at: AT,
  duration_s: 1,
  tokens: tokens(12),
});

const run = (id: string, storyId: string) => ({
  kind: "run",
  story: storyId,
  session_id: id,
  at: AT,
  duration_ms: 1,
  tokens: tokens(12),
  cost_usd: 0.5,
});

const gate = (name: string, storyId: string, ok: boolean, manual: boolean) => ({
  kind: "gate",
  gate: name,
  story: storyId,
  at: AT,
  command: "spl move",
  ok,
  manual,
});

const jsonl = (...lines: object[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

/** The value of the unattributed sessions line. */
function unattributed(out: string, format: string): string | undefined {
  const line =
    format === "text"
      ? /^Unattributed sessions \(story: null, whole ledger\): (.*)$/m
      : /^Sessions with `story: null` in the whole ledger: (.*)\.$/m;
  return line.exec(out)?.[1];
}

/** The lines of the Problems section, without their bullet. */
function problems(out: string, format: string): string[] {
  const lines = out.split("\n");
  const start = lines.indexOf(format === "text" ? "Problems" : "## Problems");
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  while (rest[0] === "") rest.shift();
  const end = rest.findIndex((l) => !l.startsWith("- "));
  return rest.slice(0, end < 0 ? undefined : end).map((l) => l.slice(2));
}

const stderrLines = (r: Run) => r.stderr.split("\n").filter(Boolean);

/** Removes the Markdown backslash escapes. */
const plain = (text: string) => text.replace(/\\([\\`|*_<>[\]~])/g, "$1");

/** The line or section about manual gates that nobody attested, up to the next blank line. */
function manual(out: string, format: string): string {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => /^(## )?Manual gates not attested/.test(l));
  expect(start, "Manual gates not attested").toBeGreaterThanOrEqual(0);
  if (format === "text") return lines[start] as string;
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return plain(lines.slice(start, end).join(" "));
}

/** The Gate failures cell of a story in the first table of the Markdown report. */
function gateCell(dir: string, sprint: string, id: string): string | undefined {
  const lines = report(dir, sprint, "md").stdout.split("\n");
  const cells = (l: string | undefined) => (l ?? "").split("|").map((c) => plain(c.trim()));
  const column = cells(lines.find((l) => l.startsWith("| Story |"))).indexOf("Gate failures");
  return cells(lines.find((l) => l.startsWith(`| ${id} |`)))[column];
}

describe("S-073 AC1: unattributed sessions with no session or run in the ledger", () => {
  it("says no data for a missing ledger, an empty one, and one with only other lines", () => {
    const ledgers: Record<string, string | undefined> = {
      missing: undefined,
      empty: "",
      "gate lines": jsonl(
        gate("amber", "S-301", false, false),
        gate("cobalt", "S-303", true, false),
      ),
      "a line of another kind": jsonl({ kind: "retro", story: null, session_id: "x" }),
    };
    for (const [name, text] of Object.entries(ledgers)) {
      const dir = project(text === undefined ? {} : { [LEDGER]: text });
      for (const format of FORMATS) {
        const r = report(dir, "sprint-04", format);
        expect(r.stderr, name).toBe("");
        expect(r.status, name).toBe(0);
        expect(unattributed(r.stdout, format), `${name}, ${format}`).toBe("no data");
      }
    }
  });

  it("says 0 when there is a session or a run, of any story, and none has story null", () => {
    // S-399 has no file and S-303 is in another sprint: the line is about the whole ledger.
    for (const line of [session("a", "S-303"), run("b", "S-399"), session("c", "S-301")]) {
      const dir = project({ [LEDGER]: jsonl(gate("amber", "S-301", false, false), line) });
      for (const format of FORMATS) {
        const r = report(dir, "sprint-04", format);
        expect(unattributed(r.stdout, format), JSON.stringify(line)).toBe("0");
      }
    }
  });

  it("still counts the sessions that have story null", () => {
    const dir = project({ [LEDGER]: jsonl(session("a", null)) });
    for (const format of FORMATS) {
      expect(unattributed(report(dir, "sprint-04", format).stdout, format)).toBe("1, tokens: 12");
    }
  });
});

describe("S-073 AC2: manual gates that nobody attested", () => {
  const LINES = jsonl(
    gate("pr_opened", "S-301", false, true),
    gate("pr_opened", "S-301", false, true),
    gate("pr_opened", "S-301", true, true),
    gate("pr_opened", "S-301", false, false),
    gate("amber", "S-301", false, true),
    gate("dod_local", "S-301", false, false),
    gate("cobalt", "S-302", false, true),
    gate("violet", "S-302", true, true),
    gate("sienna", "S-303", false, true),
  );

  it("names them per story and gate, apart from failed checks and attested gates", () => {
    const dir = project({ [LEDGER]: LINES });
    for (const format of FORMATS) {
      const r = report(dir, "sprint-04", format);
      expect(r.status).toBe(0);
      const text = manual(r.stdout, format);
      expect(text, format).toMatch(/S-301 pr_opened:? 2\b/);
      expect(text, format).toMatch(/S-301 amber:? 1\b/);
      expect(text, format).toMatch(/S-302 cobalt:? 1\b/);
      for (const other of ["dod_local", "violet", "sienna", "S-303", "none"]) {
        expect(text, `${format}: ${other}`).not.toContain(other);
      }
      const second = manual(report(dir, "sprint-05", format).stdout, format);
      expect(second, format).toMatch(/S-303 sienna:? 1\b/);
      expect(second, format).not.toMatch(/S-30[12]/);
    }
  });

  it("keeps the Gate failures cell, which counts both kinds", () => {
    const dir = project({ [LEDGER]: LINES });
    expect(gateCell(dir, "sprint-04", "S-301")).toBe("amber: 1; dod_local: 1; pr_opened: 3");
    expect(gateCell(dir, "sprint-04", "S-302")).toBe("cobalt: 1");
  });

  it("says none when every gate failure is a failed check", () => {
    const dir = project({
      [LEDGER]: jsonl(
        gate("dod_local", "S-301", false, false),
        gate("pr_opened", "S-301", true, true),
      ),
    });
    for (const format of FORMATS) {
      const text = manual(report(dir, "sprint-04", format).stdout, format);
      expect(text, format).toMatch(/\bnone\b/);
      expect(text, format).not.toContain("S-301");
    }
  });
});

describe("S-073 AC3: what review rounds and rework count", () => {
  it("says in the notes that a review round without a status move is not seen", () => {
    const dir = project();
    for (const sprint of ["sprint-04", "sprint-05"]) {
      for (const format of FORMATS) {
        const { stdout } = report(dir, sprint, format);
        const start = format === "text" ? 0 : stdout.indexOf("\n## Notes\n");
        expect(start).toBeGreaterThanOrEqual(0);
        const notes = plain(stdout.slice(start)).split("\n");
        const line = notes.find((l) => /review rounds and rework count/i.test(l));
        expect(line, format).toMatch(/status moves/);
        expect(line, format).toMatch(/committed history of each story file/);
        expect(line, format).toMatch(/review round without a move is not seen/);
      }
    }
  });
});

describe("S-073 AC4: story files that spl validate refuses", () => {
  const broken = {
    [storyPath("S-302")]: story("S-302", "Unknown field", "points: 3\n"),
    [storyPath("S-303")]: "---\nid: S-303\nstatus: [\n---\n",
    [storyPath("S-304")]: "no front matter\n",
    [storyPath("S-305")]: story("S-306", "Another id"),
    [storyPath("draft")]: story("draft", "A name that is not an id"),
  };

  it("names each one on stderr and under Problems, listed by the sprint or not, and exits 1", () => {
    const dir = project(broken);
    for (const sprint of ["sprint-04", "sprint-05"]) {
      for (const format of FORMATS) {
        const r = report(dir, sprint, format);
        expect(r.status).toBe(1);
        const listed = problems(r.stdout, format).map(plain);
        for (const path of Object.keys(broken)) {
          expect(
            listed.some((l) => l.includes(path)),
            `${path} in ${sprint}, ${format}`,
          ).toBe(true);
          expect(r.stderr, `${path} in ${sprint}`).toContain(path);
        }
        expect(r.stdout + r.stderr).not.toContain(storyPath("S-301"));
        expect(r.stdout + r.stderr).not.toContain(dir);
        expect(stderrLines(r)).toHaveLength(listed.length);
      }
    }
  });

  it("prints the rest of the report", () => {
    const dir = project({
      [storyPath("S-303")]: broken[storyPath("S-303")] as string,
      [LEDGER]: jsonl(session("a", "S-301"), session("b", null)),
    });
    const r = report(dir, "sprint-04", "text");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^S-301 .* 12 .*Title of S-301$/m);
    expect(r.stdout).toMatch(/^S-302 .*Title of S-302$/m);
    expect(r.stdout).toContain("Planned: 2. Pulled in: 0. Done: 0 of 2 (merged or done).");
    expect(unattributed(r.stdout, "text")).toBe("1, tokens: 12");
    expect(problems(r.stdout, "text")).toHaveLength(1);
  });
});

describe("S-073 AC5: a ledger or a story file that cannot be opened", () => {
  /** Every path under `dir` belongs to `uid`, so that git and `spl` run there as that user. */
  function handOver(dir: string, uid: number): void {
    chownSync(dir, uid, uid);
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (lstatSync(path).isDirectory()) handOver(path, uid);
      else chownSync(path, uid, uid);
    }
  }

  function expectNamed(dir: string, path: string, user = {}): void {
    for (const format of FORMATS) {
      const args = ["report", "sprint-04", "--format", format, "--dir", dir];
      const r = spl(tmpdir(), args, user);
      expect(r.status).toBe(1);
      const lines = problems(r.stdout, format).map(plain);
      expect(lines, format).toHaveLength(1);
      expect(lines[0]).toContain(path);
      expect(stderrLines(r)).toHaveLength(1);
      expect(r.stderr).toContain(path);
      for (const out of [r.stdout, r.stderr]) {
        expect(out).not.toContain(dir);
        expect(out).not.toMatch(/(^|[\s'"(:])\/\w/m);
      }
    }
  }

  it("names the ledger with no absolute path when it is a link to itself", () => {
    const dir = project();
    symlinkSync("ledger.jsonl", join(dir, LEDGER));
    expectNamed(dir, LEDGER);
  });

  it("names the ledger, or the story file, with no absolute path when reading is refused", () => {
    // Root reads any file, so as root the command runs as another user.
    const uid = process.getuid?.() === 0 ? 1001 : undefined;
    const user = uid === undefined ? {} : { uid, gid: uid };
    for (const path of [LEDGER, storyPath("S-303")]) {
      const dir = project({ [LEDGER]: jsonl(session("a", "S-301")) });
      if (uid !== undefined) handOver(dir, uid);
      chmodSync(join(dir, path), 0o000);
      expectNamed(dir, path, user);
      if (uid !== undefined) handOver(dir, 0);
    }
  });
});

describe("S-073 AC6: a git repository with no commit", () => {
  it("prints one problem line about the history, whatever the number of stories", () => {
    const dir = project({}, false);
    for (const sprint of ["sprint-04", "sprint-05"]) {
      for (const format of FORMATS) {
        const r = report(dir, sprint, format);
        expect(r.status).toBe(1);
        const lines = problems(r.stdout, format);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/history/);
        expect(lines[0]).not.toMatch(/S-30/);
        expect(stderrLines(r)).toEqual(lines.map(plain));
      }
    }
    expect(report(dir, "sprint-04", "text").stdout).toMatch(
      /^S-301 .*no data +no data +Title of S-301$/m,
    );
  });

  it("prints no problem once there is a commit", () => {
    const r = report(project(), "sprint-04", "text");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

describe("S-073 AC7: an ampersand in Markdown", () => {
  it("escapes every & of a title and a goal, and leaves the text format as written", () => {
    const title = "Salt & pepper &amp; &lt;b&gt; &#x202E;end";
    const goal = "Read & write &copy; &amp; more";
    const dir = project({
      [storyPath("S-301")]: story("S-301", title),
      ".sprint/sprints/sprint-04.md": `---\nid: sprint-04\ngoal: ${JSON.stringify(goal)}\nstories: [S-301]\n---\n`,
    });
    const md = report(dir, "sprint-04", "md");
    expect(md.status).toBe(0);
    expect(md.stdout).toContain(
      "| Salt &amp; pepper &amp;amp; &amp;lt;b&amp;gt; &amp;#x202E;end |",
    );
    expect(md.stdout).toContain("Goal: Read &amp; write &amp;copy; &amp;amp; more\n");
    const text = report(dir, "sprint-04", "text").stdout;
    expect(text).toContain(title);
    expect(text).toContain(`Goal: ${goal}\n`);
  });
});
