// Acceptance tests for S-070: how the gates run git.
// Locked oracle: do not edit while S-070 is in progress.
//
// Each test builds a git repository in a temp dir, offline, with its git config isolated, and
// runs this repository's built CLI in it:
//   on `main`:     "chore: base"          .sprint/ (S-701 in_progress, S-702), a .gitattributes
//                                         that gives every file the filter `tidy`, src/app.txt
//                  "test(S-702): lock"    OTHER
//                  "test(S-701): lock"    OWN: the story's spec commit
//   on `s-701-work`: what a case adds.
// The dod_local command is `true` unless a case says otherwise. The Stop hook runs as
// `spl hook stop`, with its JSON on stdin. A program that must not run writes its name to a log
// file outside the repository, and the test reads that log.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-070/owner-preload.mjs")).href;

const OWN = "tests/acceptance/S-701.own.txt";
const OTHER = "tests/acceptance/S-702.other.txt";
const EXCEPTIONS = ".sprint/exceptions";
const STORY = ".sprint/stories/S-701.md";
const ORIGIN_MAIN = "refs/remotes/origin/main";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s070-")));
  dirs.push(dir);
  return dir;
}

/**
 * The environment without the runner's own GIT_ and GITHUB_ variables, and with the system's
 * folders as PATH: a wrapper of git on the PATH of whoever runs the tests would change what they see.
 */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(GIT_|GITHUB_|GH_|CLAUDE|SPRINTLOOP|NODE_OPTIONS)/.test(k),
    ),
  ),
  PATH: [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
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

/** The absolute path of a program of the machine that runs the tests. */
function program(name: string): string {
  const r = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8", env: ENV });
  const path = r.stdout.trim();
  if (!path.startsWith("/")) throw new Error(`${name} is not in an absolute folder: ${path}`);
  return path;
}

type Files = Record<string, string | null>;

/** Writes files; null deletes one. */
function write(dir: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

function commit(dir: string, subject: string, files: Files): string {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const story = (id: string, status: string) =>
  [
    "---",
    `id: ${id}`,
    `title: "Fixture story ${id}"`,
    "epic: E1",
    `status: ${status}`,
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    "  include:",
    '    - "src/**"',
    "---",
    "",
    "## Story",
    "",
    "As a tester, I want a fixture, so that tests run.",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a fixture, When it is checked, Then the gate decides.",
    "",
  ].join("\n");

const workflow = (command: string) =>
  [
    "version: 1",
    "states:",
    "  - id: refined",
    "  - id: in_progress",
    "  - id: verified",
    "  - id: merged",
    "transitions:",
    "  - { from: refined, to: in_progress, gates: [] }",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture gate.",
    "    commands:",
    `      - ${JSON.stringify(command)}`,
    "oracle:",
    "  protected_paths:",
    '    - "tests/acceptance/**"',
    "limits:",
    "  max_pr_changed_lines: 600",
    "",
  ].join("\n");

const record = (id: string, rule: string, inCase: string[], owner = "S-701") =>
  [
    "---",
    `id: ${id}`,
    `story: ${owner}`,
    `rule: ${rule}`,
    "case:",
    ...inCase.map((l) => `  ${l}`),
    "approved_by: Rowan Vale",
    "approved_on: 2026-01-02",
    "approved_in: https://example.invalid/approval",
    "---",
    "",
    "Fixture.",
    "",
  ].join("\n");

const lockRecord = (id: string, change: string, file: string) =>
  record(id, "oracle_lock", [`commit: ${change}`, "files:", `  - ${file}`]);

/** A repository as the file's head comment says, with HEAD on `s-701-work`. */
function repo(options: { command?: string; dir?: string; files?: Files } = {}): string {
  const dir = options.dir ?? join(tempDir(), "repo");
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".gitattributes": "* filter=tidy\n",
    ".sprint/workflow.yaml": workflow(options.command ?? "true"),
    ".sprint/epics/E1.md": '---\nid: E1\ntitle: "Epic"\nstories: [S-701, S-702]\n---\n\nFixture.\n',
    ".sprint/sprints/sprint-01.md":
      '---\nid: sprint-01\ndates: { start: 2026-01-01, end: 2026-01-09 }\ngoal: "Fixture."\nstories: [S-701, S-702]\n---\n\nFixture.\n',
    [STORY]: story("S-701", "in_progress"),
    ".sprint/stories/S-702.md": story("S-702", "refined"),
    "src/app.txt": "app\n",
    ...options.files,
  });
  commit(dir, "test(S-702): lock acceptance tests", { [OTHER]: "other\n" });
  commit(dir, "test(S-701): lock acceptance tests", { [OWN]: "own\n" });
  git(dir, "checkout", "-q", "-b", "s-701-work");
  return dir;
}

interface Run {
  code: number | null;
  out: string;
}

function spl(
  dir: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  input = "",
  node: string[] = [],
): Run {
  const r = spawnSync(process.execPath, [...node, CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV, ...env },
    input,
    timeout: 50_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

type Gate = "check dod" | "move" | "Stop hook";
const GATES: Gate[] = ["check dod", "move", "Stop hook"];
/** The exit code of each gate when it fails. */
const FAILED: Record<Gate, number> = { "check dod": 1, move: 1, "Stop hook": 2 };

function gate(which: Gate, dir: string, env: NodeJS.ProcessEnv = {}, node: string[] = []): Run {
  if (which === "check dod") return spl(dir, ["check", "dod", "S-701"], env, "", node);
  if (which === "move") return spl(dir, ["move", "S-701", "verified"], env, "", node);
  const input = JSON.stringify({ hook_event_name: "Stop", cwd: dir, stop_hook_active: false });
  return spl(dir, ["hook", "stop"], { CLAUDE_PROJECT_DIR: dir, ...env }, input, node);
}

const status = (dir: string) =>
  /^status: (.*)$/m.exec(readFileSync(join(dir, STORY), "utf8"))?.[1] ?? "";

/** The gate failed, and `move` left the story where it was. */
function expectFailed(which: Gate, dir: string, r: Run): void {
  expect(r.code, r.out).toBe(FAILED[which]);
  expect(status(dir), r.out).toBe("in_progress");
}

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** An executable that writes `name` to `log`, then runs `then`. */
function logging(path: string, log: string, name: string, then: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho "${name}" >> "${log}"\n${then}\n`, { mode: 0o755 });
}

describe("S-070 AC1: programs come from the absolute entries of PATH", () => {
  const commands: [string, (dir: string, event: string) => [string[], string?]][] = [
    ["check dod", () => [["check", "dod", "S-701"]]],
    ["move", () => [["move", "S-701", "verified"]]],
    ["check pr", (_, event) => [["check", "pr", "--event", event]]],
    [
      "check tests",
      (dir) => [
        ["check", "tests", "--report", "report.json", "--base", git(dir, "rev-parse", "main")],
      ],
    ],
    ["report", () => [["report", "sprint-01"]]],
    ["sync pull --dry-run", () => [["sync", "pull", "--dry-run"]]],
    [
      "hook stop",
      (dir) => [
        ["hook", "stop"],
        JSON.stringify({ hook_event_name: "Stop", cwd: dir, stop_hook_active: false }),
      ],
    ],
  ];

  /** A pull request's checkout with a `git` at its top and in `tools/`, both logging. */
  function checkout(): { dir: string; log: string; event: string; paths: string[] } {
    const root = tempDir();
    const dir = repo({ dir: join(root, "repo") });
    const log = join(root, "log.txt");
    commit(dir, "feat(S-701): work", { "src/app.txt": "app 2\n" });
    git(dir, "remote", "add", "origin", "https://github.com/example/fixture.git");
    writeFileSync(join(dir, "report.json"), '{"testResults":[]}\n');
    for (const at of ["git", "tools/git"]) logging(join(dir, at), log, at, "exit 1");
    const event = join(root, "event.json");
    const pull = {
      number: 7,
      title: "S-701 fixture",
      body: "Fixture.",
      labels: [],
      base: { ref: "main", sha: git(dir, "rev-parse", "main") },
      head: { ref: "s-701-work", sha: git(dir, "rev-parse", "HEAD") },
    };
    writeFileSync(event, JSON.stringify({ action: "opened", number: 7, pull_request: pull }));
    return { dir, log, event, paths: [dirname(program("git")), "/usr/bin", "/bin"] };
  }

  const env = (path: string) => ({
    PATH: path,
    // Nothing listens there: `spl sync` stops after it has read the origin remote.
    GITHUB_API_URL: "http://127.0.0.1:1",
    GITHUB_TOKEN: "x".repeat(24),
  });

  for (const [name, args] of commands) {
    it(`${name} gives the same result with relative and empty entries first`, () => {
      const one = checkout();
      const run = (path: string) => {
        // Every run starts from the same files; the story's status is put back after a move.
        git(one.dir, "checkout", "-q", "--", ".sprint");
        const [argv, input] = args(one.dir, one.event);
        return spl(one.dir, argv, env(path), input);
      };
      const absolute = one.paths.join(":");
      const expected = run(absolute);
      if (name === "report" || name === "check dod" || name === "move" || name === "check pr") {
        expect(expected.code, expected.out).toBe(0);
      }
      const empty = tempDir();
      for (const first of [".", "", "tools", "./tools", "../repo", `${empty}:tools`]) {
        const got = run(`${first}:${absolute}`);
        expect(read(one.log), `with "${first}" first`).toBe("");
        expect(got, `with "${first}" first`).toEqual(expected);
      }
    });
  }

  for (const path of [".", "", ":", "tools:."]) {
    it(`with only relative or empty entries (${JSON.stringify(path)}), none of them is used`, () => {
      const one = checkout();
      for (const [, args] of commands) {
        const [argv, input] = args(one.dir, one.event);
        spl(one.dir, argv, env(path), input);
      }
      expect(read(one.log)).toBe("");
    });
  }

  for (const which of GATES) {
    it(`${which}: a Definition of Done command is found in absolute folders only`, () => {
      const root = tempDir();
      const log = join(root, "log.txt");
      const dir = repo({ dir: join(root, "repo"), command: "fixture-step" });
      logging(join(dir, "fixture-step"), log, "relative", "exit 0");
      const tail = [dirname(program("git")), "/usr/bin", "/bin"].join(":");
      const missing = gate(which, dir, { PATH: `.:${tail}:` });
      expectFailed(which, dir, missing);
      expect(read(log)).toBe("");
      logging(join(root, "bin", "fixture-step"), log, "absolute", "exit 0");
      const found = gate(which, dir, { PATH: `.::${join(root, "bin")}:${tail}` });
      expect(found.code, found.out).toBe(0);
      expect(read(log)).toMatch(/^(absolute\n)+$/);
    });
  }
});

describe("S-070 AC2: no program of the repository's configuration runs, and the index stays", () => {
  const changes: [string, (dir: string) => void][] = [
    ["nothing changed", () => {}],
    [
      "a changed file of the story and a changed record in the work tree",
      (dir) =>
        write(dir, {
          [OWN]: "own, changed\n",
          [`${EXCEPTIONS}/X-701.md`]: lockRecord("X-701", "b2".repeat(20), OWN),
        }),
    ],
    [
      "a committed change to another story's file and an untracked record",
      (dir) => {
        commit(dir, "feat(S-701): work", { [OTHER]: "other, changed\n" });
        write(dir, { [`${EXCEPTIONS}/X-702.md`]: lockRecord("X-702", "c3".repeat(20), OWN) });
      },
    ],
  ];

  for (const which of GATES) {
    for (const [name, change] of changes) {
      it(`${which}: ${name}`, () => {
        const root = tempDir();
        const log = join(root, "log.txt");
        const dir = repo({
          dir: join(root, "repo"),
          files: {
            [`${EXCEPTIONS}/X-701.md`]: lockRecord("X-701", "a1".repeat(20), OWN),
            [`${EXCEPTIONS}/README.txt`]: "Fixture.\n",
          },
        });
        change(dir);
        // Same content, other times: a git that refreshes the index would rewrite it.
        const files = git(dir, "ls-files", "-z").split("\0").filter(Boolean);
        for (const file of files) utimesSync(join(dir, file), 1_000_000_000, 1_000_000_000);
        const plain = join(root, "plain");
        cpSync(dir, plain, { recursive: true, preserveTimestamps: true });
        const expected = gate(which, plain);
        expect(expected.code, expected.out).toBe(
          name === "nothing changed" || (which !== "Stop hook" && name.includes("another"))
            ? 0
            : FAILED[which],
        );

        const tools = join(dir, ".git", "fixture");
        logging(join(tools, "monitor"), log, "fsmonitor", "exit 1");
        logging(join(tools, "clean"), log, "clean", "cat");
        logging(join(tools, "hooks", "post-index-change"), log, "post-index-change", "exit 0");
        git(dir, "config", "core.fsmonitor", join(tools, "monitor"));
        git(dir, "config", "core.hooksPath", join(tools, "hooks"));
        git(dir, "config", "filter.tidy.clean", join(tools, "clean"));
        git(dir, "config", "filter.tidy.required", "true");
        // The settings do work: git itself runs all three.
        cpSync(dir, join(root, "used"), { recursive: true, preserveTimestamps: true });
        git(join(root, "used"), "status");
        expect(new Set(read(log).trim().split("\n"))).toEqual(
          new Set(["fsmonitor", "clean", "post-index-change"]),
        );
        rmSync(log);

        const index = join(dir, ".git", "index");
        const before = {
          bytes: readFileSync(index),
          at: statSync(index, { bigint: true }).mtimeNs,
        };
        const got = gate(which, dir);
        expect(read(log)).toBe("");
        expect(readFileSync(index).equals(before.bytes)).toBe(true);
        expect(statSync(index, { bigint: true }).mtimeNs).toBe(before.at);
        const here = (r: Run) => ({ ...r, out: r.out.replaceAll(plain, "").replaceAll(dir, "") });
        expect(here(got)).toEqual(here(expected));
      });
    }
  }
});

describe("S-070 AC3: no file inside the repository is read as a graft file", () => {
  for (const file of [".git/spl-no-grafts/none", ".git/info/grafts"]) {
    it(`check dod names a change that ${file} cuts out of the history`, () => {
      const dir = repo();
      const spec = git(dir, "rev-parse", "HEAD");
      const change = commit(dir, "feat(S-701): step", { [OWN]: "own, changed\n" });
      const back = commit(dir, "feat(S-701): step back", { [OWN]: "own\n" });
      commit(dir, "feat(S-701): work", { "src/app.txt": "app 2\n" });
      const names = (r: Run) => {
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(OWN);
        expect(r.out).toContain(change.slice(0, 7));
      };
      names(gate("check dod", dir));
      write(dir, { [file]: `${back} ${spec}\n` });
      names(gate("check dod", dir));
    });
  }

  it("every git call of the gates gets a graft file outside the repository", () => {
    const root = tempDir();
    const dir = repo({ dir: join(root, "repo") });
    write(dir, { [OWN]: "own, changed\n" });
    const seen = join(root, "seen.txt");
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\necho "$GIT_GRAFT_FILE" >> "${seen}"\nexec "${program("git")}" "$@"\n`,
      { mode: 0o755 },
    );
    expectFailed("check dod", dir, gate("check dod", dir, { PATH: `${bin}:${ENV.PATH}` }));
    const files = read(seen).split("\n").slice(0, -1);
    expect(files.length).toBeGreaterThan(3);
    for (const file of new Set(files)) {
      expect(file).toMatch(/^\//);
      expect(relative(dir, file)).toMatch(/^\.\.\//);
    }
  });
});

describe("S-070 AC4: an origin/main that cannot be read fails closed", () => {
  const broken: [string, (dir: string) => void][] = [
    [
      "a symbolic ref to a remote ref that does not exist",
      (dir) => git(dir, "symbolic-ref", ORIGIN_MAIN, "refs/remotes/origin/gone"),
    ],
    [
      "a symbolic ref to a branch that does not exist",
      (dir) => git(dir, "symbolic-ref", ORIGIN_MAIN, "refs/heads/gone"),
    ],
    ["a ref file that holds words", (dir) => write(dir, { [`.git/${ORIGIN_MAIN}`]: "words\n" })],
    ["an empty ref file", (dir) => write(dir, { [`.git/${ORIGIN_MAIN}`]: "" })],
    [
      "a symbolic ref to a missing ref, with origin/HEAD naming origin/main",
      (dir) => {
        git(dir, "symbolic-ref", ORIGIN_MAIN, "refs/remotes/origin/gone");
        write(dir, { ".git/refs/remotes/origin/HEAD": `ref: ${ORIGIN_MAIN}\n` });
      },
    ],
    [
      "a ref file that holds words, with origin/HEAD naming origin/main",
      (dir) => {
        git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", ORIGIN_MAIN);
        write(dir, { [`.git/${ORIGIN_MAIN}`]: "words\n" });
      },
    ],
  ];
  const UNREADABLE = /origin\/main\b.*\b(cannot|could not|can't) be read/;

  /** HEAD changes OWN, and a record on the local main approves exactly that change. */
  function approved(): string {
    const dir = repo();
    const change = commit(dir, "test(S-701): adjust", { [OWN]: "own, adjusted\n" });
    git(dir, "checkout", "-q", "main");
    commit(dir, "chore: record", { [`${EXCEPTIONS}/X-701.md`]: lockRecord("X-701", change, OWN) });
    git(dir, "checkout", "-q", "s-701-work");
    git(dir, "merge", "-q", "--no-edit", "main");
    return dir;
  }

  for (const which of GATES) {
    it(`${which}: with no origin/main, the record on main counts`, () => {
      const plain = approved();
      const r = gate(which, plain);
      expect(r.code, r.out).toBe(0);
      // An empty folder in the ref's place, which git leaves behind, is no ref.
      const folder = approved();
      mkdirSync(join(folder, ".git", ORIGIN_MAIN), { recursive: true });
      const again = gate(which, folder);
      expect(again.code, again.out).toBe(0);
    });

    for (const [name, breakRef] of broken) {
      it(`${which}: ${name}`, () => {
        const dir = approved();
        breakRef(dir);
        const r = gate(which, dir);
        expectFailed(which, dir, r);
        expect(r.out).toMatch(UNREADABLE);
        expect(r.out).not.toContain("X-701");
      });
    }
  }

  for (const [name, breakRef] of broken) {
    it(`the Stop hook's check of other stories' files: ${name}`, () => {
      const dir = repo();
      commit(dir, "feat(S-701): work", { "src/app.txt": "app 2\n" });
      const before = gate("Stop hook", dir);
      expect(before.code, before.out).toBe(0);
      breakRef(dir);
      const r = gate("Stop hook", dir);
      expect(r.code, r.out).toBe(2);
      expect(r.out).toMatch(UNREADABLE);
    });

    it(`move by an approved exception: ${name}`, () => {
      const dir = repo({
        files: {
          [`${EXCEPTIONS}/X-703.md`]: record("X-703", "status_transition", [
            "from: in_progress",
            "to: merged",
          ]),
        },
      });
      const other = join(tempDir(), "copy");
      cpSync(dir, other, { recursive: true });
      expect(spl(other, ["move", "S-701", "merged"]).code).toBe(0);
      breakRef(dir);
      const r = spl(dir, ["move", "S-701", "merged"]);
      expectFailed("move", dir, r);
      expect(r.out).toMatch(UNREADABLE);
      expect(r.out).not.toContain("X-703");
    });
  }
});

describe("S-070 AC5: a file name in an `ignored:` note stays on the note's line", () => {
  const names: [string, string][] = [
    ["a line feed", "X-704\nignored: nothing.txt"],
    ["a carriage return", "X-704\rdone.txt"],
    ["an escape character", "X-704\u001b[2Kdone.txt"],
    ["a delete character", "X-704\u007fdone.txt"],
    ["a C1 control character", "X-704\u009bdone.txt"],
    ["a right-to-left override", "X-704\u202edm.txt"],
    ["a zero-width space", "X-704\u200bdone.txt"],
    ["a format character outside the basic plane", "X-704\u{e0041}done.txt"],
    ["a quote and a backslash", 'X-704"\\n.txt'],
  ];
  const states: [string, (dir: string, path: string) => void][] = [
    ["untracked", (dir, path) => write(dir, { [path]: "new\n" })],
    ["added", (dir, path) => commit(dir, "feat(S-701): add", { [path]: "new\n" })],
    ["changed", (dir, path) => write(dir, { [path]: "changed\n" })],
    ["deleted", (dir, path) => write(dir, { [path]: null })],
  ];

  for (const [what, name] of names) {
    for (const [state, change] of states) {
      it(`${state}, with ${what}`, () => {
        // Not a `.md` file: `spl move` would stop at a record that `spl validate` refuses.
        const file = `${EXCEPTIONS}/${name}`;
        const onMain = state === "changed" || state === "deleted";
        const dir = repo(onMain ? { files: { [file]: "old\n" } } : {});
        change(dir, file);
        write(dir, { [OWN]: "own, changed\n" });
        for (const which of GATES) {
          const r = gate(which, dir);
          expectFailed(which, dir, r);
          const lines = r.out.split("\n");
          const notes = lines.filter((l) => l.includes("ignored:"));
          // `spl move` prints it once for the gate and once for the lookup of its own record.
          expect(new Set(notes.map((n) => n.trim())).size, r.out).toBe(1);
          expect(notes.length, r.out).toBeLessThanOrEqual(which === "move" ? 2 : 1);
          const shown = /^\s*ignored: ("(?:[^"\\]|\\.)*")/.exec(notes[0] ?? "")?.[1] ?? "null";
          expect(JSON.parse(shown)).toBe(file);
          expect(r.out).not.toMatch(/[^\P{Cc}\n]|\p{Cf}/u);
          expect(lines.filter((l) => l.includes("X-704"))).toEqual(notes);
          expect(lines.filter((l) => l.includes("done.") || l.includes("nothing."))).toEqual(
            notes.filter((l) => /done\.|nothing\./.test(l)),
          );
        }
      });
    }
  }

  it("a file that is as it is on main gets no note, whatever its name", () => {
    const files = Object.fromEntries(names.map(([, name]) => [`${EXCEPTIONS}/${name}`, "old\n"]));
    const dir = repo({ files });
    write(dir, { [OWN]: "own, changed\n" });
    const r = gate("check dod", dir);
    expectFailed("check dod", dir, r);
    expect(r.out).not.toContain("ignored:");
  });
});

describe("S-070 AC7: git looks for the repository only below another user's folder", () => {
  const OTHER_USER = 4242;
  const me = process.getuid?.() ?? 0;

  const run = (which: Gate, dir: string, owners: [number, string][], env: NodeJS.ProcessEnv = {}) =>
    gate(
      which,
      dir,
      { S070_OWNERS: owners.map(([uid, path]) => `${uid} ${path}`).join("\n"), ...env },
      ["--import", PRELOAD],
    );

  /** `<outer>/team/app` is a project that the repository at `outer` tracks. */
  function nested(name = "outer"): { outer: string; team: string; app: string } {
    const outer = join(tempDir(), name);
    const app = join(outer, "team", "app");
    const source = repo();
    mkdirSync(outer, { recursive: true });
    git(outer, "init", "-q", "-b", "main");
    for (const [rev, subject] of [
      ["main~2", "chore: base"],
      ["main~1", "test(S-702): lock acceptance tests"],
      ["main", "test(S-701): lock acceptance tests"],
    ] as const) {
      git(source, "checkout", "-q", "--detach", rev);
      cpSync(source, app, { recursive: true, filter: (p) => p !== join(source, ".git") });
      git(outer, "add", "-A");
      git(outer, "commit", "-q", "-m", subject);
    }
    git(outer, "checkout", "-q", "-b", "s-701-work");
    return { outer, team: join(outer, "team"), app };
  }

  /** What the gate says of the same project in a folder with no repository above it. */
  function outside(which: Gate, app: string): Run {
    const dir = join(tempDir(), "app");
    cpSync(app, dir, { recursive: true });
    const r = gate(which, dir);
    return { ...r, out: r.out.replaceAll(dir, "") };
  }

  for (const which of GATES) {
    it(`${which}: a repository in another user's folder is not used`, () => {
      const { outer, team, app } = nested();
      const expected = outside(which, app);
      expect(expected.code, expected.out).toBe(FAILED[which]);
      expect(expected.out).toContain("not a git repository");
      const same = (r: Run) => {
        expect({ ...r, out: r.out.replaceAll(app, "") }).toEqual(expected);
        expect(status(app)).toBe("in_progress");
      };
      same(run(which, app, [[OTHER_USER, outer]]));
      // The other user's folder is between the project and the repository.
      same(run(which, app, [[OTHER_USER, team]]));
      // The nearest such folder counts, not one further up.
      const both: [number, string][] = [team, dirname(outer)].map((dir) => [OTHER_USER, dir]);
      same(run(which, app, both));
      // The user's own list of folders stays, and does not take the place of this one.
      same(run(which, app, [[OTHER_USER, outer]], { GIT_CEILING_DIRECTORIES: "/nowhere" }));
    });

    it(`${which}: a .git file in another user's folder is not used`, () => {
      const { outer, app } = nested();
      const expected = outside(which, app);
      const moved = join(tempDir(), "store");
      cpSync(join(outer, ".git"), moved, { recursive: true });
      rmSync(join(outer, ".git"), { recursive: true });
      writeFileSync(join(outer, ".git"), `gitdir: ${moved}\n`);
      const today = run(which, app, []);
      expect(today.code, today.out).toBe(0);
      git(outer, "checkout", "-q", "--", ".");
      const r = run(which, app, [[OTHER_USER, outer]]);
      expect({ ...r, out: r.out.replaceAll(app, "") }).toEqual(expected);
    });

    it(`${which}: a folder name with a colon changes nothing`, () => {
      const { outer, app } = nested("a:b");
      const expected = outside(which, app);
      const r = run(which, app, [[OTHER_USER, outer]]);
      expect({ ...r, out: r.out.replaceAll(app, "") }).toEqual(expected);
    });

    it(`${which}: a checkout whose folders the user or root owns is checked as today`, () => {
      const { outer, team, app } = nested();
      const parent = dirname(outer);
      const r = run(which, app, [
        [OTHER_USER, parent],
        [0, outer],
        [0, team],
      ]);
      expect(r.code, r.out).toBe(0);
      const own = nested("c:d/outer");
      const again = run(which, own.app, [
        [OTHER_USER, dirname(own.outer)],
        [me, own.outer],
      ]);
      expect(again.code, again.out).toBe(0);
    });

    it(`${which}: the user's own GIT_CEILING_DIRECTORIES still holds`, () => {
      const { outer, app } = nested();
      const env = { GIT_CEILING_DIRECTORIES: outer };
      for (const owners of [[], [[OTHER_USER, dirname(outer)]]] as [number, string][][]) {
        const r = run(which, app, owners, env);
        expect(r.code, r.out).toBe(FAILED[which]);
        expect(r.out).toContain("not a git repository");
      }
    });
  }

  for (const which of ["check dod", "move"] as const) {
    it(`${which}: a project whose own folder is another user's is checked as today`, () => {
      const { outer, app } = nested();
      const r = run(which, app, [
        [OTHER_USER, app],
        [OTHER_USER, outer],
      ]);
      expect(r.code, r.out).toBe(0);
    });
  }
});
