import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// S-063: the hooks read a project's `.sprint/` only when the current user or root owns its
// folder and its `.sprint` (the link and where it leads); only the root the launcher checked
// (SPRINTLOOP_PROJECT_ROOT) is the launch project the Stop hook's ownership check exempts; and
// text read from a project's files is printed escaped and cut at 200 characters.
//
// No second user is needed: tests/fixtures/locked/S-063/owner-preload.mjs, loaded with
// `node --import`, makes `statSync` or `lstatSync` report uid 4242 (or root) for chosen paths.

const CLI = resolve("dist/cli.js");
const LAUNCHER = resolve("plugin/hooks/spl-hook.sh");
const README = resolve("plugin/README.md");
const PRELOAD = pathToFileURL(resolve("tests/fixtures/locked/S-063/owner-preload.mjs")).href;
const PROJECT = resolve("tests/fixtures/locked/S-014/project");
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";
const NODE_DIR = dirname(process.execPath);
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    openTree(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

function openTree(dir: string): void {
  try {
    chmodSync(dir, 0o755);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) openTree(join(dir, e.name));
    }
  } catch {
    // best effort before removal
  }
}

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A getent in `bin` that lists a second member, so a folder its group can write is always shared. */
function sharedGroup(bin: string): void {
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  writeFileSync(
    join(bin, "getent"),
    '#!/bin/sh\nu=$(id -un); g=$(id -g)\n[ "$1" = group ] && echo "$u:x:$g:$u,other" || echo "$u:x:$(id -u):$g::/:/bin/sh"\n',
    { mode: 0o755 },
  );
}

/** A copy of S-014's fixture project at `dir`, with `inProgress` in progress and one DoD step. */
function project(dir: string, inProgress: string[], step = "node tools/step.mjs amber 0"): string {
  mkdirSync(dir, { recursive: true });
  cpSync(PROJECT, dir, { recursive: true });
  for (const id of inProgress) {
    const file = join(dir, ".sprint", "stories", `${id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, "status: in_progress"));
  }
  const workflow = join(dir, ".sprint", "workflow.yaml");
  const text = readFileSync(workflow, "utf8").replace(
    /- node tools\/step\.mjs amber 0/,
    `- "${step}"`,
  );
  writeFileSync(workflow, text);
  return dir;
}

/** Adds lines to the project's workflow.yaml (`roles`, or protected paths after the others). */
function addProtected(dir: string, patterns: string[]): void {
  const workflow = join(dir, ".sprint", "workflow.yaml");
  const extra = patterns.map((p) => `    - ${JSON.stringify(p)}\n`).join("");
  const text = readFileSync(workflow, "utf8").replace(
    /(\s+- "tests\/fixtures\/locked\/\*\*"\n)/,
    `$1${extra}`,
  );
  writeFileSync(workflow, text);
}

function addRoles(dir: string, tier: string): void {
  const workflow = join(dir, ".sprint", "workflow.yaml");
  const text = readFileSync(workflow, "utf8");
  writeFileSync(workflow, `${text.trimEnd()}\nroles:\n  implementer:\n    tier: ${tier}\n`);
}

/** Moves the project's `.sprint/` to `store/` and leaves a `.sprint` link to it. */
function linkSprint(dir: string): string {
  const store = join(dir, "store");
  renameSync(join(dir, ".sprint"), store);
  symlinkSync(store, join(dir, ".sprint"));
  return join(dir, ".sprint");
}

type Owners = { stat4242?: string[]; lstat4242?: string[]; stat0?: string[]; lstat0?: string[] };
type Run = { owners?: Owners; env?: Record<string, string | undefined>; cwd?: string };

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV };
  for (const name of Object.keys(env)) {
    if (/^(S063_|SPRINTLOOP_|CLAUDE_PROJECT_DIR$)/.test(name)) delete env[name];
  }
  return env;
}

/** `spl hook <event>` with the owner preload, the input as JSON on stdin. */
function hook(event: string, input: Record<string, unknown>, run: Run = {}) {
  const env = baseEnv();
  const o = run.owners ?? {};
  env.S063_STAT_UID_4242 = (o.stat4242 ?? []).join("\n");
  env.S063_LSTAT_UID_4242 = (o.lstat4242 ?? []).join("\n");
  env.S063_STAT_UID_0 = (o.stat0 ?? []).join("\n");
  env.S063_LSTAT_UID_0 = (o.lstat0 ?? []).join("\n");
  for (const [name, value] of Object.entries(run.env ?? {})) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  const r = spawnSync(process.execPath, ["--import", PRELOAD, CLI, "hook", event], {
    cwd: run.cwd ?? tmpdir(),
    env,
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function writeCall(cwd: string, file: string) {
  return {
    session_id: "s063",
    hook_event_name: "PreToolUse",
    tool_name: "Write",
    tool_input: { file_path: file, content: "x\n" },
    cwd,
  };
}

const reasonOf = (stdout: string): string =>
  String(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason);

const quiet = (r: { status: number | null; stdout: string; stderr: string }) => {
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toBe("");
  expect(r.stderr).toBe("");
};

describe("S-063 AC1: a project another user owns is not used", () => {
  it("PreToolUse: denied when the user or root owns the project, allowed when another user owns its folder", () => {
    const p = project(join(temp("s063-a-"), "proj"), ["S-301"]);
    const file = join(p, "tests", "acceptance", "S-301.alpha.txt");
    const env = { CLAUDE_PROJECT_DIR: p };
    const own = hook("pre-tool-use", writeCall(p, file), { env });
    expect(own.status).toBe(2);
    expect(reasonOf(own.stdout)).toContain("S-301");
    const root = hook("pre-tool-use", writeCall(p, file), { env, owners: { stat0: [p] } });
    expect(root.status).toBe(2);
    expect(reasonOf(root.stdout)).toContain("S-301");
    quiet(hook("pre-tool-use", writeCall(p, file), { env, owners: { stat4242: [p] } }));
    // Found from the tool call's target alone, with the cwd and the launch folder elsewhere.
    const away = temp("s063-away-");
    const far = { CLAUDE_PROJECT_DIR: away };
    expect(hook("pre-tool-use", writeCall(away, file), { env: far }).status).toBe(2);
    quiet(hook("pre-tool-use", writeCall(away, file), { env: far, owners: { stat4242: [p] } }));
  });

  it("PreToolUse: a .sprint link that another user owns, or that leads to a folder another user owns, is not read", () => {
    const p = project(join(temp("s063-b-"), "proj"), ["S-302"]);
    const sprint = linkSprint(p);
    const file = join(p, "tests", "fixtures", "locked", "S-302", "new.txt");
    const env = { CLAUDE_PROJECT_DIR: p };
    const own = hook("pre-tool-use", writeCall(p, file), { env });
    expect(own.status).toBe(2);
    expect(reasonOf(own.stdout)).toContain("S-302");
    const rooted = { lstat0: [sprint], stat0: [sprint] };
    expect(hook("pre-tool-use", writeCall(p, file), { env, owners: rooted }).status).toBe(2);
    quiet(hook("pre-tool-use", writeCall(p, file), { env, owners: { lstat4242: [sprint] } }));
    quiet(hook("pre-tool-use", writeCall(p, file), { env, owners: { stat4242: [sprint] } }));
  });

  it("PreToolUse: nothing from another user's project is read or printed, not even a broken workflow", () => {
    const p = project(join(temp("s063-c-"), "proj"), []);
    writeFileSync(join(p, ".sprint", "workflow.yaml"), "oracle: [\n  unclosed-marker-zq\n");
    const file = join(p, "src", "app.txt");
    const env = { CLAUDE_PROJECT_DIR: p };
    const own = hook("pre-tool-use", writeCall(p, file), { env });
    expect(own.status).toBe(2);
    expect(reasonOf(own.stdout)).toContain("workflow.yaml");
    quiet(hook("pre-tool-use", writeCall(p, file), { env, owners: { stat4242: [p] } }));
  });

  it("PostToolUse: another user's project with a changed locked file does not block", () => {
    const p = project(join(temp("s063-d-"), "proj"), ["S-301"]);
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: p, env: baseEnv(), encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    };
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    writeFileSync(join(p, "tests", "acceptance", "S-301.alpha.txt"), "changed\n");
    const input = {
      session_id: "s063",
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "true" },
      tool_response: {},
      cwd: p,
    };
    const env = { CLAUDE_PROJECT_DIR: p };
    const own = hook("post-tool-use", input, { env });
    expect(own.status).toBe(2);
    expect(own.stderr).toContain("S-301.alpha.txt");
    quiet(hook("post-tool-use", input, { env, owners: { stat4242: [p] } }));
    quiet(hook("post-tool-use", input, { env, owners: { lstat4242: [join(p, ".sprint")] } }));
  });

  it("model routing: another user's nearer project is skipped for the user's own one above it", () => {
    const outer = project(join(temp("s063-e-"), "outer"), []);
    addRoles(outer, "light");
    const inner = project(join(outer, "work", "inner"), []);
    addRoles(inner, "strong");
    const input = {
      session_id: "s063",
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: { subagent_type: "sprintloop:implementer", prompt: "go" },
      cwd: inner,
    };
    const models = { SPRINTLOOP_MODEL_LIGHT: "model-a", SPRINTLOOP_MODEL_STRONG: "model-b" };
    const env = { CLAUDE_PROJECT_DIR: inner, ...models };
    const model = (r: { stdout: string }) =>
      JSON.parse(r.stdout).hookSpecificOutput.updatedInput.model;
    expect(model(hook("pre-tool-use", input, { env }))).toBe("model-b");
    expect(model(hook("pre-tool-use", input, { env, owners: { stat4242: [inner] } }))).toBe(
      "model-a",
    );
    const sprint = join(inner, ".sprint");
    expect(model(hook("pre-tool-use", input, { env, owners: { stat4242: [sprint] } }))).toBe(
      "model-a",
    );
  });

  it("Stop: another user's nearer project is skipped for the user's own one above it", () => {
    const outer = project(join(temp("s063-f-"), "outer"), ["S-301"], "node tools/step.mjs cedar 1");
    const inner = project(join(outer, "work", "inner"), []);
    const input = { session_id: "s063", hook_event_name: "Stop", cwd: inner };
    const env = { CLAUDE_PROJECT_DIR: inner };
    const own = hook("stop", input, { env, cwd: inner });
    expect(own.status, own.stderr).toBe(0);
    expect(existsSync(join(outer, "run.log"))).toBe(false);
    const other = hook("stop", input, { env, cwd: inner, owners: { stat4242: [inner] } });
    expect(other.status).toBe(2);
    expect(other.stderr).toContain("cedar failed");
    expect(readFileSync(join(outer, "run.log"), "utf8")).toBe("cedar\n");
  });

  it("Stop and SessionEnd: another user's project, even the launch folder's, runs and records nothing", () => {
    const p = project(join(temp("s063-g-"), "proj"), ["S-301"], "node tools/step.mjs birch 1");
    const env = { CLAUDE_PROJECT_DIR: p, SPRINTLOOP_PROJECT_ROOT: p };
    const owners = { stat4242: [p] };
    const stop = { session_id: "s063", hook_event_name: "Stop", cwd: p };
    expect(hook("stop", stop, { env, cwd: p }).status).toBe(2);
    rmSync(join(p, "run.log"), { force: true });
    const other = hook("stop", stop, { env, cwd: p, owners });
    expect(other.status, other.stderr).toBe(0);
    expect(other.stderr).toBe("");
    expect(existsSync(join(p, "run.log"))).toBe(false);
    const end = { session_id: "s063", hook_event_name: "SessionEnd", reason: "other", cwd: p };
    expect(hook("session-end", end, { env, cwd: p, owners }).status).toBe(0);
    expect(existsSync(join(p, ".sprint", "ledger.jsonl"))).toBe(false);
    expect(hook("session-end", end, { env, cwd: p }).status).toBe(0);
    expect(readFileSync(join(p, ".sprint", "ledger.jsonl"), "utf8")).toContain("S-301");
  });
});

describe("S-063 AC2: only the root the launcher checked is the launch project", () => {
  /** A project with S-301 in progress whose folder all users can write (the check refuses it). */
  function openProject(): string {
    const p = project(join(temp("s063-h-"), "proj"), ["S-301"], "node tools/step.mjs maple 0");
    chmodSync(p, 0o777);
    return p;
  }
  const stopIn = (p: string, root: string | undefined) =>
    hook(
      "stop",
      { session_id: "s063", hook_event_name: "Stop", cwd: p },
      { cwd: p, env: { CLAUDE_PROJECT_DIR: p, SPRINTLOOP_PROJECT_ROOT: root } },
    );

  // The exempt project's Definition of Done runs (its step writes run.log; the fixture is not a
  // git checkout, so the oracle check after it fails); a refused one runs nothing.
  const ran = (p: string) => existsSync(join(p, "run.log"));

  it("exempts the project named by SPRINTLOOP_PROJECT_ROOT, also through a link", () => {
    const p = openProject();
    const r = stopIn(p, p);
    expect(r.stderr).not.toContain("writable");
    expect(readFileSync(join(p, "run.log"), "utf8")).toBe("maple\n");
    rmSync(join(p, "run.log"));
    const link = join(temp("s063-link-"), "to-proj");
    symlinkSync(p, link);
    expect(stopIn(p, link).stderr).not.toContain("writable");
    expect(ran(p)).toBe(true);
  });

  it("exempts nothing without the variable, or when it names another project or a folder without .sprint/", () => {
    const p = openProject();
    const none = stopIn(p, undefined);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain(p);
    expect(none.stderr).toContain("writable");
    const q = project(join(temp("s063-q-"), "other"), []);
    for (const root of [q, join(p, "src"), join(p, "missing"), ""]) {
      const r = stopIn(p, root);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("writable");
    }
    expect(ran(p)).toBe(false);
  });

  /** A stub `spl` that records the variable it got, as `<unset>` when it has none. */
  function stub(file: string, marks: string, name: string): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      `#!/bin/sh\nprintf '%s' "\${SPRINTLOOP_PROJECT_ROOT-<unset>}" > '${join(marks, name)}'\ncat > /dev/null\nexit 0\n`,
      { mode: 0o755 },
    );
  }

  function launch(start: string, pathBin: string, inherited: string) {
    const env = baseEnv();
    Object.assign(env, {
      CLAUDE_PROJECT_DIR: start,
      PATH: `${pathBin}:${NODE_DIR}:${SYSTEM_PATH}`,
      SPRINTLOOP_PROJECT_ROOT: inherited,
    });
    return spawnSync("/bin/sh", [LAUNCHER, "stop"], {
      cwd: start,
      env,
      input: "{}",
      encoding: "utf8",
    });
  }

  it("the launcher passes the physical root to the project's own spl, and removes the variable for spl from PATH", () => {
    const base = temp("s063-l-");
    const marks = join(base, "marks");
    mkdirSync(marks);
    const pathBin = join(base, "pathbin");
    stub(join(pathBin, "spl"), marks, "path");
    const p = project(join(base, "real", "proj"), []);
    stub(join(p, "node_modules", ".bin", "spl"), marks, "own");
    symlinkSync(join(base, "real"), join(base, "alias"));
    const r = launch(join(base, "alias", "proj", "src"), pathBin, "/inherited/value");
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(marks, "own"), "utf8")).toBe(p);
    expect(existsSync(join(marks, "path"))).toBe(false);
    // Sprintloop's own repository: dist/cli.js.
    const s = project(join(base, "self"), []);
    writeFileSync(join(s, "package.json"), '{"name":"sprintloop"}\n');
    mkdirSync(join(s, "dist"));
    const script = `require("fs").writeFileSync(${JSON.stringify(join(marks, "self"))}, process.env.SPRINTLOOP_PROJECT_ROOT ?? "<unset>");`;
    writeFileSync(join(s, "dist", "cli.js"), `${script}\n`);
    writeFileSync(join(s, "dist", "package.json"), '{"type":"commonjs"}\n');
    expect(launch(s, pathBin, "/inherited/value").status).toBe(0);
    expect(readFileSync(join(marks, "self"), "utf8")).toBe(s);
    // No project: spl from PATH, without the inherited variable.
    const away = join(base, "away");
    mkdirSync(away);
    expect(launch(away, pathBin, "/inherited/value").status).toBe(0);
    expect(readFileSync(join(marks, "path"), "utf8")).toBe("<unset>");
    rmSync(join(marks, "path"));
    // A stopped walk (the project is writable by its group): spl from PATH, without it.
    chmodSync(p, 0o775);
    sharedGroup(pathBin);
    expect(launch(join(p, "src"), pathBin, p).status).toBe(0);
    expect(readFileSync(join(marks, "path"), "utf8")).toBe("<unset>");
  });
});

describe("S-063 AC3: text read from a project is escaped and cut", () => {
  it("a protected path pattern with control characters or line breaks is shown escaped", () => {
    const p = project(join(temp("s063-i-"), "proj"), ["S-301"]);
    const names = ["ab\u001b[2Jcd", "ef\ngh", "ij\u2028kl", "mn\u0007op"];
    addProtected(
      p,
      names.map((n) => `tests/${n}/**`),
    );
    for (const name of names) {
      const file = join(p, "tests", name, "f.txt");
      const r = hook("pre-tool-use", writeCall(p, file), { env: { CLAUDE_PROJECT_DIR: p } });
      expect(r.status).toBe(2);
      const reason = reasonOf(r.stdout);
      expect(reason).toContain("S-301");
      expect(reason).not.toMatch(CONTROL);
      expect(reason).toContain(name.slice(0, 2));
      expect(reason).toContain(name.slice(-2));
      expect(r.stderr.trimEnd()).not.toMatch(CONTROL);
    }
  });

  it("a protected path pattern over 200 characters is cut with a mark", () => {
    const p = project(join(temp("s063-j-"), "proj"), ["S-302"]);
    const long = "q".repeat(230);
    addProtected(p, [`tests/${long}/**`]);
    const file = join(p, "tests", long, "f.txt");
    const r = hook("pre-tool-use", writeCall(p, file), { env: { CLAUDE_PROJECT_DIR: p } });
    expect(r.status).toBe(2);
    const reason = reasonOf(r.stdout);
    expect(reason).toContain("S-302");
    // The pattern's first 200 characters are `tests/` and 194 `q`, then a mark before the quote.
    expect(reason).toMatch(/"tests\/q{194}[^q"]+"/);
    expect(reason).not.toContain("q".repeat(195));
  });

  it("a story file's path with control characters, or too long, is shown escaped and cut", () => {
    const p = project(join(temp("s063-k-"), "proj"), ["S-301"]);
    const odd = join(p, ".sprint", "stories", "S-399\u001b]0;x\u0007.md");
    writeFileSync(odd, "---\nid: [\n---\n");
    const file = join(p, "tests", "acceptance", "S-301.alpha.txt");
    const r = hook("pre-tool-use", writeCall(p, file), { env: { CLAUDE_PROJECT_DIR: p } });
    expect(r.status).toBe(2);
    const reason = reasonOf(r.stdout);
    expect(reason).toContain("S-399");
    expect(reason).not.toMatch(CONTROL);
    rmSync(odd);
    const longName = `S-398${"9".repeat(220)}.md`;
    writeFileSync(join(p, ".sprint", "stories", longName), "---\nid: [\n---\n");
    const cut = hook("pre-tool-use", writeCall(p, file), { env: { CLAUDE_PROJECT_DIR: p } });
    expect(cut.status).toBe(2);
    expect(reasonOf(cut.stdout)).toContain("S-398");
    expect(reasonOf(cut.stdout)).not.toContain("9".repeat(220));
  });

  it("Stop: a refused folder's name is shown escaped", () => {
    const p = project(join(temp("s063-m-"), "pro\u001b[1mj"), ["S-301"]);
    chmodSync(p, 0o777);
    const input = { session_id: "s063", hook_event_name: "Stop", cwd: p };
    const r = hook("stop", input, { cwd: p, env: { CLAUDE_PROJECT_DIR: p } });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("pro");
    expect(r.stderr.trimEnd()).not.toMatch(CONTROL);
  });
});

describe("S-063 AC4: the user's own project through the launcher works as before", () => {
  it("denies a locked file and blocks a failing stop", () => {
    const base = temp("s063-n-");
    const p = project(join(base, "proj"), ["S-301"], "node tools/step.mjs larch 1");
    const shim = join(p, "node_modules", ".bin", "spl");
    mkdirSync(dirname(shim), { recursive: true });
    writeFileSync(shim, `#!/bin/sh\nexec '${process.execPath}' '${CLI}' "$@"\n`, { mode: 0o755 });
    const env = baseEnv();
    Object.assign(env, { CLAUDE_PROJECT_DIR: p, PATH: `${NODE_DIR}:${SYSTEM_PATH}` });
    const run = (event: string, input: Record<string, unknown>) =>
      spawnSync("/bin/sh", [LAUNCHER, event], {
        cwd: p,
        env,
        input: JSON.stringify(input),
        encoding: "utf8",
        timeout: 120_000,
      });
    const file = join(p, "tests", "acceptance", "S-301.alpha.txt");
    const pre = run("pre-tool-use", writeCall(p, file));
    expect(pre.status, pre.stderr).toBe(2);
    expect(reasonOf(pre.stdout)).toContain("S-301");
    const stop = run("stop", { session_id: "s063", hook_event_name: "Stop", cwd: p });
    expect(stop.status).toBe(2);
    expect(stop.stderr).toContain("larch failed");
  });
});

describe("S-063 AC5: the README and the launcher's message", () => {
  it("the README names SPRINTLOOP_PROJECT_ROOT and promises nothing about a stopped walk", () => {
    const text = readFileSync(README, "utf8").replace(/\s+/g, " ");
    expect(text).toContain("SPRINTLOOP_PROJECT_ROOT");
    expect(text).toMatch(/another user/);
    expect(text).not.toMatch(/nothing in or above it runs/i);
  });

  it("the launcher's message for a stopped walk does not suggest putting spl on PATH", () => {
    const base = temp("s063-o-");
    const p = project(join(base, "proj"), []);
    chmodSync(p, 0o775);
    const groupBin = join(base, "groupbin");
    sharedGroup(groupBin);
    const env = baseEnv();
    Object.assign(env, {
      CLAUDE_PROJECT_DIR: p,
      PATH: `${groupBin}:${NODE_DIR}:${SYSTEM_PATH}`,
    });
    const r = spawnSync("/bin/sh", [LAUNCHER, "stop"], {
      cwd: p,
      env,
      input: "{}",
      encoding: "utf8",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(p);
    expect(r.stderr).not.toMatch(/put spl on PATH/i);
    expect(r.stderr).toMatch(/chmod -R g-w,o-w/);
  });
});
