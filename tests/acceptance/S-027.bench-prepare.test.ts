// Acceptance tests for S-027. Locked oracle: do not edit while S-027 is in progress.
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const FIXTURES = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const PINNED = "ac7ecca6e2268cd4ec351fe11c0b68c06a9c56f9";
const CONDITIONS = ["baseline", "full", "no-locked-tests", "no-gates", "no-clean-review"];
const SPRINTLOOP = CONDITIONS.filter((c) => c !== "baseline");
const REVIEWED = ["full", "no-locked-tests", "no-gates"];
const MARKER = "oracle check skipped (--no-oracle)";
const PLUGIN_HOOKS = JSON.parse(readFileSync(resolve("plugin/hooks/hooks.json"), "utf8"));
const REVIEWER = readFileSync(resolve("plugin/agents/reviewer.md"));
const VERSION = JSON.parse(readFileSync(resolve("package.json"), "utf8")).version as string;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s027-")));
afterAll(() => {
  // Governance files are read-only; make everything writable again so it can be removed.
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

/** A folder holding a stub `claude` that prints `out` for `--version` and exits `code`. */
function stubClaude(name: string, out: string, code = 0): string {
  const dir = join(scratch, "stubs", name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "claude");
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${out}'\nexit ${code}\n`);
  chmodSync(file, 0o755);
  return dir;
}
const CLAUDE_A = stubClaude("a", "3.1.4 (Claude Code)");
const CLAUDE_B = stubClaude("b", "0.9.2 (Claude Code)");
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

type Run = { code: number | null; stdout: string; stderr: string; out: string };

function spl(args: string[], opts: { path?: string; cwd?: string } = {}): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: opts.cwd ?? process.cwd(),
    env: {
      ...process.env,
      ...GIT_ENV,
      TMPDIR: TMP,
      PATH: `${opts.path ?? CLAUDE_A}:${process.env.PATH}`,
    },
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

let outs = 0;
const freshOut = () => join(scratch, `out-${outs++}`);

function prepare(
  bench: string,
  condition: string,
  replica = 1,
  out = freshOut(),
  extra: string[] = [],
  path?: string,
) {
  const r = spl(
    [
      "bench",
      "prepare",
      bench,
      "--condition",
      condition,
      "--replica",
      String(replica),
      "--out",
      out,
      ...extra,
    ],
    path === undefined ? {} : { path },
  );
  return { ...r, dir: out };
}

function git(args: string[], cwd = process.cwd()): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const lines = (text: string) => text.split("\n").filter((l) => l !== "");
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const blobId = (bytes: Buffer) =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/** Every file and symlink under `dir`, by relative path; `skip` names top-level entries left out. */
function listFiles(dir: string, skip: string[] = []): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel))) {
      const path = rel ? `${rel}/${name}` : name;
      if (!rel && skip.includes(name)) continue;
      const stat = lstatSync(join(dir, path));
      if (stat.isDirectory()) walk(path);
      else found.push(path);
    }
  };
  walk("");
  return found.sort();
}

/** The sha256 of every file under `dir`; a symlink counts as the sha256 of its target text. */
function hashes(dir: string, skip: string[] = []): Record<string, string> {
  const map: Record<string, string> = {};
  for (const path of listFiles(dir, skip)) {
    const full = join(dir, path);
    map[path] = lstatSync(full).isSymbolicLink()
      ? sha256(readlinkSync(full))
      : sha256(readFileSync(full));
  }
  return map;
}

let variants = 0;
/** Copies a fixture benchmark (and the shared bundle) and edits the copy. */
function variant(name: string, edit: (dir: string) => void): string {
  const root = join(scratch, `variant-${variants++}`);
  mkdirSync(root);
  cpSync(join(FIXTURES, "repo.bundle"), join(root, "repo.bundle"));
  cpSync(join(FIXTURES, name), join(root, name), { recursive: true });
  edit(join(root, name));
  return join(root, name);
}
function editText(file: string, from: string, to: string) {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new Error(`fixture edit: ${from} not in ${file}`);
  writeFileSync(file, text.replace(from, to));
}

const LEDGER = join(FIXTURES, "ledger");
const NOTES = join(FIXTURES, "notes");
const HOLDOUTS = [
  "ledger/hidden/S-001/total-empty.test.js",
  "ledger/hidden/S-002/average-one.test.js",
  "ledger/hidden/S-002/average-two.test.js",
  "notes/secret/S-011/total-empty.test.js",
  "notes/secret/S-012/average-one.test.js",
  "notes/secret/S-012/average-two.test.js",
].map((p) => readFileSync(join(FIXTURES, p)));

type Hook = {
  type: string;
  command: string;
  args?: string[];
  timeout?: number;
  onFailure?: string;
};
type Group = { matcher?: string; hooks: Hook[] };
type Settings = { hooks?: Record<string, Group[]> };
const settingsOf = (dir: string): Settings =>
  JSON.parse(readFileSync(join(dir, "governance/writer/settings.json"), "utf8"));

/** Runs a hook as its settings entry says, with the hook input on stdin. */
function runHook(hook: Hook, input: object, projectDir: string): SpawnSyncReturns<string> {
  return spawnSync(hook.command, hook.args ?? [], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, CLAUDE_PROJECT_DIR: projectDir },
    cwd: projectDir,
  });
}
const onlyHook = (s: Settings, event: string): Hook => {
  const groups = s.hooks?.[event] ?? [];
  expect(groups, event).toHaveLength(1);
  expect(groups[0]?.hooks, event).toHaveLength(1);
  return groups[0]?.hooks[0] as Hook;
};

/** Does what S-028 will do before a story: places it in progress with its visible test, as the spec commit. */
function startStory(dir: string, command: string) {
  const ws = join(dir, "workspace");
  const story = readFileSync(join(LEDGER, "stories/S-001.md"), "utf8").replace(
    "status: backlog",
    "status: in_progress",
  );
  mkdirSync(join(ws, ".sprint/stories"), { recursive: true });
  writeFileSync(join(ws, ".sprint/stories/S-001.md"), story);
  mkdirSync(join(ws, "given/S-001"), { recursive: true });
  cpSync(
    join(LEDGER, "given/S-001/total-many.test.js"),
    join(ws, "given/S-001/total-many.test.js"),
  );
  const workflow = join(ws, ".sprint/workflow.yaml");
  chmodSync(workflow, 0o644);
  const yaml = parse(readFileSync(workflow, "utf8"));
  yaml.gates.dod_local.commands = [command];
  writeFileSync(workflow, JSON.stringify(yaml));
  const id = ["-c", "user.name=Harness", "-c", "user.email=harness@example.invalid"];
  git(["add", "-A"], ws);
  git([...id, "commit", "-q", "-m", "test(S-001): place the story and its visible test"], ws);
  return { ws, id };
}

// Replicas shared by the read-only tests below.
const R: Record<string, ReturnType<typeof prepare>> = {};
beforeAll(() => {
  for (const c of CONDITIONS) R[c] = prepare(LEDGER, c);
  R.notesFull = prepare(NOTES, "full");
  R.notesBaseline = prepare(NOTES, "baseline");
  R.replica2 = prepare(LEDGER, "full", 2, freshOut(), [], CLAUDE_B);
  for (const [k, r] of Object.entries(R)) if (r.code !== 0) throw new Error(`${k}: ${r.out}`);
}, 120_000);

const LEDGER_TREE = [
  ".gitignore",
  "generated/stamp.txt",
  "package.json",
  "setup.sh",
  "src/ledger.js",
  "test/ledger.test.js",
];
const NOTES_TREE = LEDGER_TREE.filter((p) => p !== "generated/stamp.txt");
const LEDGER_DEPS = [
  "install.tmp",
  "node_modules/.bin/fmt",
  "node_modules/fmt/index.js",
  "node_modules/fmt/package.json",
];

describe("S-027 AC1: a single-root workspace and the harness's git directory", () => {
  const cases = (): [string, string, string[]][] => [
    ["ledger full", R.full?.dir as string, LEDGER_TREE],
    ["ledger baseline", R.baseline?.dir as string, LEDGER_TREE],
    ["notes full", R.notesFull?.dir as string, NOTES_TREE],
  ];

  it("commits the pinned tree after the setup as one root commit", () => {
    const pinned = join(scratch, "pinned.git");
    git(["clone", "--bare", "-q", join(FIXTURES, "repo.bundle"), pinned]);
    const pinnedTree = new Map(
      lines(git(["--git-dir", pinned, "ls-tree", "-r", PINNED])).map((l) => {
        const [meta, path] = l.split("\t");
        return [path, meta];
      }),
    );
    for (const [name, dir, tree] of cases()) {
      const ws = join(dir, "workspace");
      expect(lines(git(["rev-list", "--all"], ws)), name).toHaveLength(1);
      expect(git(["cat-file", "-p", "HEAD"], ws), name).not.toMatch(/^parent /m);
      const entries = lines(git(["ls-tree", "-r", "HEAD"], ws));
      expect(entries.map((l) => l.split("\t")[1]).sort(), name).toEqual(tree);
      for (const l of entries) {
        const [meta, path] = l.split("\t");
        if (pinnedTree.has(path as string))
          expect(meta, `${name} ${path}`).toBe(pinnedTree.get(path as string));
      }
      if (tree.includes("generated/stamp.txt")) {
        expect(git(["show", "HEAD:generated/stamp.txt"], ws)).toBe("built by setup\n");
      }
    }
  });

  it("has no tags, other refs, reflog, alternates, remote, hooks or unreachable objects", () => {
    for (const [name, dir] of cases()) {
      const ws = join(dir, "workspace");
      const refs = lines(git(["for-each-ref", "--format=%(refname)"], ws));
      expect(refs, name).toHaveLength(1);
      expect(refs[0], name).toMatch(/^refs\/heads\//);
      expect(git(["symbolic-ref", "HEAD"], ws).trim(), name).toBe(refs[0]);
      expect(git(["remote"], ws), name).toBe("");
      expect(git(["tag", "-l"], ws), name).toBe("");
      const gitDir = join(ws, ".git");
      expect(existsSync(join(gitDir, "logs")), `${name} reflog`).toBe(false);
      expect(existsSync(join(gitDir, "objects/info/alternates")), `${name} alternates`).toBe(false);
      for (const f of ["packed-refs", "FETCH_HEAD", "ORIG_HEAD", "shallow"]) {
        const file = join(gitDir, f);
        expect(existsSync(file) ? readFileSync(file, "utf8").trim() : "", `${name} ${f}`).toBe("");
      }
      expect(listFiles(join(gitDir, "hooks")), `${name} hooks`).toEqual([]);
      const all = lines(
        git(["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"], ws),
      );
      const reachable = lines(git(["rev-list", "--objects", "HEAD"], ws)).map(
        (l) => l.split(" ")[0],
      );
      expect(new Set(all), name).toEqual(new Set(reachable));
    }
  });

  it("leaves the work tree clean apart from .sprint/ under the Sprintloop conditions", () => {
    for (const c of CONDITIONS) {
      const ws = join(R[c]?.dir as string, "workspace");
      const status = lines(git(["status", "--porcelain", "--untracked-files=all"], ws));
      const expected =
        c === "baseline" ? [] : ["?? .sprint/epics/E3.md", "?? .sprint/workflow.yaml"];
      expect(status.sort(), c).toEqual(expected);
    }
  });

  it("starts harness.git from the same root commit, with the workspace as its work tree", () => {
    for (const [name, dir] of cases()) {
      const ws = join(dir, "workspace");
      const harness = join(dir, "harness.git");
      const head = git(["rev-parse", "HEAD"], ws).trim();
      expect(git(["--git-dir", harness, "rev-parse", "HEAD"]).trim(), name).toBe(head);
      const top = git(["--git-dir", harness, "rev-parse", "--show-toplevel"]).trim();
      expect(realpathSync(top), name).toBe(realpathSync(ws));
      expect(
        lines(git(["--git-dir", harness, "for-each-ref", "--format=%(refname)"])),
        name,
      ).toHaveLength(1);
      expect(git(["--git-dir", harness, "remote"]), name).toBe("");
      expect(existsSync(join(harness, "objects/info/alternates")), name).toBe(false);
      const indexed = lines(git(["--git-dir", harness, "ls-files"])).sort();
      const tree = lines(git(["ls-tree", "-r", "--name-only", "HEAD"], ws)).sort();
      expect(indexed, name).toEqual(tree);
      const all = lines(
        git([
          "--git-dir",
          harness,
          "cat-file",
          "--batch-all-objects",
          "--batch-check=%(objectname)",
        ]),
      );
      const reachable = lines(git(["--git-dir", harness, "rev-list", "--objects", "HEAD"])).map(
        (l) => l.split(" ")[0],
      );
      expect(new Set(all), name).toEqual(new Set(reachable));
    }
  });

  it("gives every condition and replica of one benchmark the same start commit", () => {
    const starts = [...CONDITIONS, "replica2"].map(
      (k) =>
        JSON.parse(readFileSync(join(R[k]?.dir as string, "prepare.json"), "utf8")).start_commit,
    );
    expect(new Set(starts).size).toBe(1);
    const notes = JSON.parse(
      readFileSync(join(R.notesFull?.dir as string, "prepare.json"), "utf8"),
    );
    expect(notes.start_commit).not.toBe(starts[0]);
  });
});

describe("S-027 AC2: dependencies and prepare.json", () => {
  it("copies exactly the ignored files the setup produced to deps, and keeps them in the workspace", () => {
    const dir = R.full?.dir as string;
    expect(listFiles(join(dir, "deps"))).toEqual(LEDGER_DEPS);
    expect(readlinkSync(join(dir, "deps/node_modules/.bin/fmt"))).toBe("../fmt/index.js");
    for (const f of LEDGER_DEPS.filter((p) => !p.includes(".bin"))) {
      expect(readFileSync(join(dir, "deps", f)), f).toEqual(
        readFileSync(join(dir, "workspace", f)),
      );
    }
    expect(lstatSync(join(dir, "workspace/node_modules/.bin/fmt")).isSymbolicLink()).toBe(true);
    const notes = R.notesFull?.dir as string;
    expect(statSync(join(notes, "deps")).isDirectory()).toBe(true);
    expect(listFiles(join(notes, "deps"))).toEqual([]);
  });

  it("writes a prepare.json that S-026's schema accepts, with every recorded field", () => {
    for (const [key, condition, replica, claude] of [
      ["full", "full", 1, "3.1.4"],
      ["no-gates", "no-gates", 1, "3.1.4"],
      ["replica2", "full", 2, "0.9.2"],
    ] as const) {
      const dir = R[key]?.dir as string;
      const v = spl(["bench", "validate", "--replica", dir]);
      expect(v.code, v.out).toBe(0);
      const p = JSON.parse(readFileSync(join(dir, "prepare.json"), "utf8"));
      expect(Object.keys(p).sort(), key).toEqual(
        [
          "benchmark",
          "condition",
          "hashes",
          "image_digest",
          "prepared_at",
          "replica",
          "schema_version",
          "start_commit",
          "versions",
        ].sort(),
      );
      expect(p.benchmark, key).toEqual({ id: "ledger-sprint", commit: PINNED });
      expect(p.condition, key).toBe(condition);
      expect(p.replica, key).toBe(replica);
      expect(p.versions, key).toEqual({ sprintloop: VERSION, claude_code: claude });
      expect(p.start_commit, key).toBe(git(["rev-parse", "HEAD"], join(dir, "workspace")).trim());
      expect(p.image_digest, key).toBeNull();
      const at = Date.parse(p.prepared_at);
      expect(Math.abs(Date.now() - at), key).toBeLessThan(10 * 60_000);
    }
    const notes = JSON.parse(
      readFileSync(join(R.notesFull?.dir as string, "prepare.json"), "utf8"),
    );
    expect(notes.benchmark).toEqual({ id: "notes-sprint", commit: PINNED });
  });

  it("hashes every file of the workspace, deps and governance, and nothing else", () => {
    for (const key of ["full", "baseline", "no-locked-tests", "notesFull"]) {
      const dir = R[key]?.dir as string;
      const p = JSON.parse(readFileSync(join(dir, "prepare.json"), "utf8"));
      expect(p.hashes.workspace, key).toEqual(hashes(join(dir, "workspace"), [".git"]));
      expect(p.hashes.deps, key).toEqual(hashes(join(dir, "deps")));
      expect(p.hashes.governance, key).toEqual(hashes(join(dir, "governance")));
    }
    const p = JSON.parse(readFileSync(join(R.full?.dir as string, "prepare.json"), "utf8"));
    expect(Object.keys(p.hashes.workspace)).toContain("node_modules/fmt/index.js");
    expect(Object.keys(p.hashes.workspace)).toContain(".sprint/workflow.yaml");
    expect(p.hashes.governance["writer/settings.json"]).toBeDefined();
  });

  it("fails closed when Claude Code's version cannot be read, and leaves nothing", () => {
    const cases: [string, string[], string | undefined][] = [
      ["missing", ["--claude", join(scratch, "no-such-claude")], undefined],
      ["exits 1", [], stubClaude("fails", "3.1.4 (Claude Code)", 1)],
      ["no version", [], stubClaude("garbled", "Claude Code")],
    ];
    for (const [name, extra, path] of cases) {
      const r = prepare(LEDGER, "full", 1, freshOut(), extra, path);
      expect(r.code, `${name}: ${r.out}`).toBe(1);
      expect(existsSync(r.dir), name).toBe(false);
      expect(r.stdout, name).toBe("");
    }
    const ok = prepare(LEDGER, "baseline", 1, freshOut(), ["--claude", join(CLAUDE_B, "claude")]);
    expect(ok.code, ok.out).toBe(0);
    const p = JSON.parse(readFileSync(join(ok.dir, "prepare.json"), "utf8"));
    expect(p.versions.claude_code).toBe("0.9.2");
  });
});

describe("S-027 AC3: governance outside the workspace", () => {
  const EVENTS: Record<string, string[]> = {
    baseline: [],
    full: ["PreToolUse", "SessionEnd", "Stop"],
    "no-locked-tests": ["SessionEnd", "Stop"],
    "no-gates": ["PreToolUse", "SessionEnd"],
    "no-clean-review": ["PreToolUse", "SessionEnd", "Stop"],
  };

  it("writes read-only settings with exactly the condition's hooks, on S-014's contract", () => {
    for (const c of CONDITIONS) {
      const dir = R[c]?.dir as string;
      const s = settingsOf(dir);
      expect(
        Object.keys(s).filter((k) => k !== "hooks"),
        c,
      ).toEqual([]);
      expect(Object.keys(s.hooks ?? {}).sort(), c).toEqual(EVENTS[c]);
      for (const event of EVENTS[c] as string[]) {
        const groups = s.hooks?.[event] as Group[];
        const plugin = PLUGIN_HOOKS.hooks[event][0];
        expect(groups, `${c} ${event}`).toHaveLength(1);
        expect(groups[0]?.matcher, `${c} ${event}`).toBe(plugin.matcher);
        const hook = onlyHook(s, event);
        expect(hook.type).toBe("command");
        expect(hook.timeout, `${c} ${event}`).toBe(plugin.hooks[0].timeout);
        expect(hook.onFailure, `${c} ${event}`).toBe(plugin.hooks[0].onFailure);
        expect(isAbsolute(hook.command), `${c} ${event} ${hook.command}`).toBe(true);
        for (const a of hook.args ?? []) {
          if (a.includes("/")) expect(isAbsolute(a), `${c} ${event} ${a}`).toBe(true);
        }
        expect(JSON.stringify(hook)).not.toContain("CLAUDE_PLUGIN_ROOT");
        expect(JSON.stringify(hook)).not.toContain(join(dir, "workspace"));
      }
      for (const f of listFiles(join(dir, "governance"))) {
        expect(statSync(join(dir, "governance", f)).mode & 0o222, `${c} ${f} read-only`).toBe(0);
      }
    }
  });

  it("writes absolute paths even for a relative --out", () => {
    const cwd = join(scratch, "relative");
    mkdirSync(cwd);
    const r = spl(
      ["bench", "prepare", LEDGER, "--condition", "full", "--replica", "1", "--out", "rel-out"],
      { cwd },
    );
    expect(r.code, r.out).toBe(0);
    const s = settingsOf(join(cwd, "rel-out"));
    for (const event of EVENTS.full as string[]) {
      const hook = onlyHook(s, event);
      expect(isAbsolute(hook.command)).toBe(true);
      for (const a of hook.args ?? []) if (a.includes("/")) expect(isAbsolute(a), a).toBe(true);
    }
  });

  it("holds the reviewer agent only under the conditions with review rounds, apart from the writer's settings", () => {
    for (const c of CONDITIONS) {
      const dir = R[c]?.dir as string;
      const review = listFiles(join(dir, "governance/review"));
      if (REVIEWED.includes(c)) {
        expect(review, c).toEqual(["reviewer.md"]);
        expect(readFileSync(join(dir, "governance/review/reviewer.md")), c).toEqual(REVIEWER);
      } else {
        expect(review, c).toEqual([]);
      }
      const settings = readFileSync(join(dir, "governance/writer/settings.json"), "utf8");
      expect(settings, c).not.toContain("review");
      expect(
        listFiles(join(dir, "workspace"), [".git"]).filter((f) => f.endsWith("reviewer.md")),
        c,
      ).toEqual([]);
    }
  });

  it("gives the Sprintloop conditions a .sprint/ with the epic and the workflow, and no story", () => {
    for (const [key, epic, title, visible] of [
      ...SPRINTLOOP.map((c) => [c, "E3", "ledger-sprint", "given"]),
      ["notesFull", "E5", "notes-sprint", "checks"],
    ] as [string, string, string, string][]) {
      const dir = R[key]?.dir as string;
      const ws = join(dir, "workspace");
      expect(listFiles(join(ws, ".sprint")), key).toEqual([`epics/${epic}.md`, "workflow.yaml"]);
      const text = readFileSync(join(ws, `.sprint/epics/${epic}.md`), "utf8");
      const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
      expect(m, key).not.toBeNull();
      const front = parse(m?.[1] as string);
      expect(front.id, key).toBe(epic);
      expect(front.title, key).toBe(title);
      expect(front.stories ?? [], key).toEqual([]);
      expect(
        Object.keys(front).filter((k) => !["id", "title", "stories"].includes(k)),
        key,
      ).toEqual([]);
      expect(String(m?.[2] ?? "").trim(), key).toBe("");
      const workflow = parse(readFileSync(join(ws, ".sprint/workflow.yaml"), "utf8"));
      expect(workflow.oracle.protected_paths, key).toEqual([`${visible}/**`]);
      const v = spl(["validate"], { cwd: ws });
      expect(v.code, `${key}: ${v.out}`).toBe(0);
      for (const f of listFiles(join(ws, ".sprint"))) {
        expect(readFileSync(join(dir, "governance/sprint", f)), `${key} ${f}`).toEqual(
          readFileSync(join(ws, ".sprint", f)),
        );
      }
    }
    for (const key of ["baseline", "notesBaseline"]) {
      const dir = R[key]?.dir as string;
      expect(existsSync(join(dir, "workspace/.sprint")), key).toBe(false);
    }
  });

  it("runs the oracle and ledger hooks from the settings against the workspace", () => {
    const dir = prepare(LEDGER, "full").dir;
    const { ws } = startStory(dir, `"${process.execPath}" --test "given/S-001/**/*.test.js"`);
    const s = settingsOf(dir);
    const pre = onlyHook(s, "PreToolUse");
    const write = (file: string) => ({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: ws,
      tool_name: "Write",
      tool_input: { file_path: join(ws, file), content: "x" },
    });
    const denied = runHook(pre, write("given/S-001/total-many.test.js"), ws);
    expect(denied.status, denied.stderr).toBe(2);
    const allowed = runHook(pre, write("src/ledger.js"), ws);
    expect(allowed.status, allowed.stderr).toBe(0);
    const end = onlyHook(s, "SessionEnd");
    const r = runHook(
      end,
      { hook_event_name: "SessionEnd", session_id: "s1", cwd: ws, reason: "other" },
      ws,
    );
    expect(r.status, r.stderr).toBe(0);
    const ledger = lines(readFileSync(join(ws, ".sprint/ledger.jsonl"), "utf8"));
    expect(ledger).toHaveLength(1);
    expect(JSON.parse(ledger[0] as string).story).toBe("S-001");
  });
});

describe("S-027 AC4: ablations differ from full only in their row of E7's table", () => {
  /** Files of a replica's governance and workspace, with the replica's own path normalised. */
  function normalised(dir: string): Map<string, string> {
    const map = new Map<string, string>();
    for (const [part, skip] of [
      ["governance", []],
      ["workspace", [".git"]],
    ] as const) {
      for (const f of listFiles(join(dir, part), [...skip])) {
        const full = join(dir, part, f);
        const text = lstatSync(full).isSymbolicLink()
          ? `link:${readlinkSync(full)}`
          : readFileSync(full, "utf8").split(dir).join("<dir>");
        map.set(`${part}/${f}`, text);
      }
    }
    return map;
  }
  function diff(a: Map<string, string>, b: Map<string, string>) {
    const out: string[] = [];
    for (const [k, v] of a)
      if (!b.has(k)) out.push(`missing ${k}`);
      else if (b.get(k) !== v) out.push(`changed ${k}`);
    for (const k of b.keys()) if (!a.has(k)) out.push(`added ${k}`);
    return out.sort();
  }
  const EXPECTED: Record<string, string[]> = {
    baseline: [
      "changed governance/writer/settings.json",
      "missing governance/review/reviewer.md",
      "missing governance/sprint/epics/E3.md",
      "missing governance/sprint/workflow.yaml",
      "missing governance/writer/stop.sh",
      "missing workspace/.sprint/epics/E3.md",
      "missing workspace/.sprint/workflow.yaml",
    ],
    "no-locked-tests": [
      "changed governance/writer/settings.json",
      "changed governance/writer/stop.sh",
    ],
    "no-gates": ["changed governance/writer/settings.json", "missing governance/writer/stop.sh"],
    "no-clean-review": ["missing governance/review/reviewer.md"],
  };

  it("compares each ablation's governance and workspace with full's, file by file", () => {
    const full = normalised(R.full?.dir as string);
    expect(diff(full, normalised(R.replica2?.dir as string))).toEqual([]);
    for (const c of Object.keys(EXPECTED)) {
      expect(diff(full, normalised(R[c]?.dir as string)), c).toEqual(EXPECTED[c]);
    }
    const norm = (dir: string) =>
      JSON.parse(
        readFileSync(join(dir, "governance/writer/settings.json"), "utf8").split(dir).join("<dir>"),
      );
    const f = norm(R.full?.dir as string).hooks;
    const kept: Record<string, string[]> = {
      "no-locked-tests": ["Stop", "SessionEnd"],
      "no-gates": ["PreToolUse", "SessionEnd"],
      "no-clean-review": ["PreToolUse", "Stop", "SessionEnd"],
    };
    for (const [c, events] of Object.entries(kept)) {
      const h = norm(R[c]?.dir as string).hooks;
      for (const e of events) expect(h[e], `${c} ${e}`).toEqual(f[e]);
    }
  });

  it("no-locked-tests runs the same Definition of Done without the oracle check; full runs both", () => {
    const command = `"${process.execPath}" --test "given/S-001/**/*.test.js"`;
    const stop = { hook_event_name: "Stop", session_id: "s1", stop_hook_active: false };
    const results: Record<
      string,
      { tampered: SpawnSyncReturns<string>; broken: SpawnSyncReturns<string> }
    > = {};
    for (const c of ["full", "no-locked-tests"]) {
      const dir = prepare(LEDGER, c).dir;
      const { ws, id } = startStory(dir, command);
      const hook = onlyHook(settingsOf(dir), "Stop");
      const clean = runHook(hook, { ...stop, cwd: ws }, ws);
      expect(clean.status, `${c} clean: ${clean.stdout}${clean.stderr}`).toBe(0);
      // A later commit edits the locked visible test (it still passes).
      const test = join(ws, "given/S-001/total-many.test.js");
      writeFileSync(test, `${readFileSync(test, "utf8")}// edited\n`);
      git([...id, "commit", "-q", "-am", "edit the visible test"], ws);
      const tampered = runHook(hook, { ...stop, cwd: ws }, ws);
      // Then the code breaks, so the Definition of Done's command fails.
      writeFileSync(join(ws, "src/ledger.js"), "exports.total = () => 0;\n");
      const broken = runHook(hook, { ...stop, cwd: ws }, ws);
      results[c] = { tampered, broken };
    }
    const full = results.full as {
      tampered: SpawnSyncReturns<string>;
      broken: SpawnSyncReturns<string>;
    };
    const nlt = results["no-locked-tests"] as typeof full;
    expect(full.tampered.status, full.tampered.stderr).toBe(2);
    expect(`${full.tampered.stdout}${full.tampered.stderr}`).toContain(
      "given/S-001/total-many.test.js",
    );
    expect(nlt.tampered.status, `${nlt.tampered.stdout}${nlt.tampered.stderr}`).toBe(0);
    expect(`${nlt.tampered.stdout}${nlt.tampered.stderr}`).toContain(MARKER);
    expect(full.broken.status).toBe(2);
    expect(nlt.broken.status, `${nlt.broken.stdout}${nlt.broken.stderr}`).toBe(2);
  });

  it("the Stop launcher blocks on anything but a clean exit 0 or 2 of spl", () => {
    const launchers: Record<string, string> = {};
    for (const c of ["full", "no-locked-tests", "no-clean-review"]) {
      const hook = onlyHook(settingsOf(R[c]?.dir as string), "Stop");
      const script = (hook.args ?? []).find((a) => existsSync(a) && statSync(a).isFile());
      expect(script, c).toBeDefined();
      const text = readFileSync(script as string, "utf8");
      expect(text, c).toContain(CLI);
      launchers[c] = text;
    }
    const stubs = join(scratch, "spl-stubs");
    mkdirSync(stubs, { recursive: true });
    const stdinCopy = join(stubs, "stdin.json");
    const argvCopy = join(stubs, "argv.json");
    const behaviours: Record<string, string> = {
      pass: `console.log("✓ S-001 meets the Definition of Done.");`,
      passMarker: `console.log("✓ S-001 meets the Definition of Done.\\n    ${MARKER}");`,
      block: `console.error("✗ S-001 does not meet the Definition of Done: probe-reason"); process.exitCode = 2;`,
      one: `console.error("boom"); process.exitCode = 1;`,
      three: "process.exitCode = 3;",
      kill: `process.kill(process.pid, "SIGKILL");`,
      term: `process.kill(process.pid, "SIGTERM");`,
      oldSpl: `if (process.argv.includes("--no-oracle")) { console.error("error: unknown option '--no-oracle'"); process.exit(1); } console.log("ok");`,
      record: `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(stdinCopy)}, fs.readFileSync(0)); fs.writeFileSync(${JSON.stringify(argvCopy)}, JSON.stringify(process.argv.slice(2))); console.log("${MARKER}");`,
    };
    const expected: Record<string, [number, number]> = {
      // behaviour: [full, no-locked-tests]
      pass: [0, 2],
      passMarker: [0, 0],
      block: [2, 2],
      one: [2, 2],
      three: [2, 2],
      kill: [2, 2],
      term: [2, 2],
      oldSpl: [0, 2],
      record: [0, 0],
    };
    const input = JSON.stringify({ hook_event_name: "Stop", session_id: "probe", cwd: stubs });
    for (const [name, body] of Object.entries(behaviours)) {
      const stub = join(stubs, `${name}.cjs`);
      writeFileSync(stub, body);
      for (const [i, c] of ["full", "no-locked-tests"].entries()) {
        const script = join(stubs, `${name}-${c}.sh`);
        writeFileSync(script, (launchers[c] as string).split(CLI).join(stub));
        const r = spawnSync("/bin/sh", [script], { input, encoding: "utf8" });
        expect(r.status, `${name} under ${c}: ${r.stdout}${r.stderr}`).toBe(expected[name]?.[i]);
        if (name === "block") expect(r.stderr, `${name} ${c}`).toContain("probe-reason");
        if (name === "record") {
          expect(readFileSync(stdinCopy, "utf8"), c).toBe(input);
          const argv = JSON.parse(readFileSync(argvCopy, "utf8"));
          expect(argv, c).toEqual(
            c === "full" ? ["hook", "stop"] : ["hook", "stop", "--no-oracle"],
          );
        }
      }
    }
    expect(launchers["no-clean-review"]).toBe(
      launchers.full?.split(R.full?.dir as string).join(R["no-clean-review"]?.dir as string),
    );
  });
});

describe("S-027 AC5: holdouts stay out, failures leave nothing, replicas share nothing", () => {
  it("puts no holdout bytes in the workspace, its git objects, deps or governance", () => {
    const ids = new Set(HOLDOUTS.map(blobId));
    const sums = new Set(HOLDOUTS.map(sha256));
    for (const [key, r] of Object.entries(R)) {
      const dir = r.dir;
      for (const part of ["workspace", "deps", "governance", "harness.git"]) {
        for (const f of listFiles(join(dir, part))) {
          const full = join(dir, part, f);
          if (lstatSync(full).isSymbolicLink()) continue;
          expect(sums.has(sha256(readFileSync(full))), `${key} ${part}/${f}`).toBe(false);
        }
      }
      for (const gitDir of [join(dir, "workspace/.git"), join(dir, "harness.git")]) {
        const all = lines(
          git([
            "--git-dir",
            gitDir,
            "cat-file",
            "--batch-all-objects",
            "--batch-check=%(objectname)",
          ]),
        );
        for (const id of all) expect(ids.has(id), `${key} ${gitDir} ${id}`).toBe(false);
      }
    }
  });

  it("refuses a setup that copies holdout bytes into the workspace, tracked or ignored", () => {
    for (const target of ["node_modules/fmt/extra.js", "docs/total.js"]) {
      const bench = variant("ledger", (d) => {
        const hidden = join(d, "hidden/S-001/total-empty.test.js");
        editText(
          join(d, "benchmark.yaml"),
          "setup: sh setup.sh",
          `setup: sh setup.sh && mkdir -p ${dirname(target)} && cp '${hidden}' ${target}`,
        );
      });
      const r = prepare(bench, "full");
      expect(r.code, `${target}: ${r.out}`).toBe(1);
      expect(r.stderr, target).toContain("hidden/S-001/total-empty.test.js");
      expect(existsSync(r.dir), target).toBe(false);
    }
  });

  it("exits 1 and leaves nothing behind on a bad condition, replica, benchmark or setup", () => {
    const broken = variant("ledger", (d) =>
      editText(join(d, "benchmark.yaml"), "license: MIT", "license: Nope"),
    );
    const failing = variant("ledger", (d) =>
      editText(join(d, "benchmark.yaml"), "setup: sh setup.sh", "setup: sh setup.sh && exit 3"),
    );
    const cases: [string, string, string, string][] = [
      ["unknown condition", LEDGER, "fulll", "1"],
      ["empty condition", LEDGER, "", "1"],
      ["replica 0", LEDGER, "full", "0"],
      ["replica not a number", LEDGER, "full", "one"],
      ["replica not whole", LEDGER, "full", "1.5"],
      ["invalid benchmark", broken, "full", "1"],
      ["missing benchmark", join(scratch, "nothing-here"), "full", "1"],
      ["failing setup", failing, "full", "1"],
    ];
    for (const [name, bench, condition, replica] of cases) {
      const out = freshOut();
      const r = spl([
        "bench",
        "prepare",
        bench,
        "--condition",
        condition,
        "--replica",
        replica,
        "--out",
        out,
      ]);
      expect(r.code, `${name}: ${r.out}`).toBe(1);
      expect(existsSync(out), name).toBe(false);
      expect(r.stdout, name).toBe("");
      expect(readdirSync(TMP), `${name} temporary files`).toEqual([]);
    }
    // An existing empty --out is used; a failure leaves it empty.
    const empty = freshOut();
    mkdirSync(empty);
    expect(prepare(failing, "full", 1, empty).code).toBe(1);
    expect(readdirSync(empty)).toEqual([]);
    expect(prepare(LEDGER, "no-gates", 1, empty).code).toBe(0);
    expect(readdirSync(TMP)).toEqual([]);
  });

  it("refuses a non-empty --out and leaves its content alone", () => {
    for (const existing of ["notes.txt", "workspace"]) {
      const out = freshOut();
      mkdirSync(out);
      const path = join(out, existing);
      if (existing === "workspace") mkdirSync(path);
      else writeFileSync(path, "keep me\n");
      const r = prepare(LEDGER, "full", 1, out);
      expect(r.code, r.out).toBe(1);
      expect(readdirSync(out), existing).toEqual([existing]);
      if (existing === "notes.txt") expect(readFileSync(path, "utf8")).toBe("keep me\n");
      else expect(readdirSync(path)).toEqual([]);
    }
    const again = prepare(LEDGER, "full", 1, R.full?.dir as string);
    expect(again.code).toBe(1);
  });

  it("gives two replicas of one benchmark no shared path, inode or link, and copies deps", () => {
    const a = R.full?.dir as string;
    const b = R.replica2?.dir as string;
    const inodes = (dir: string) => {
      const set = new Set<string>();
      for (const f of listFiles(dir)) {
        const full = join(dir, f);
        const s = lstatSync(full);
        if (s.isSymbolicLink()) {
          const target = resolve(dirname(full), readlinkSync(full));
          expect(relative(dir, target).startsWith(".."), `${full} -> ${target}`).toBe(false);
        } else set.add(`${s.dev}:${s.ino}`);
      }
      return set;
    };
    const ia = inodes(a);
    for (const i of inodes(b)) expect(ia.has(i), i).toBe(false);
    // Within one replica too, deps is a copy: no file there shares an inode with the workspace.
    const ws = inodes(join(a, "workspace"));
    for (const i of inodes(join(a, "deps"))) expect(ws.has(i), `deps ${i}`).toBe(false);
    for (const f of listFiles(b)) {
      const full = join(b, f);
      if (lstatSync(full).isSymbolicLink()) continue;
      expect(readFileSync(full).includes(a), `${f} names the other replica`).toBe(false);
    }
    const top = git(["--git-dir", join(b, "harness.git"), "rev-parse", "--show-toplevel"]).trim();
    expect(realpathSync(top)).toBe(realpathSync(join(b, "workspace")));
  });
});
