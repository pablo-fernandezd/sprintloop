// Hardening of `spl bench prepare` beyond S-027's acceptance tests (security review round 1 of
// #108): the setup's environment and reach, the workspace's .git and .sprint/, links, --out, the
// root commit's message, and the Stop hook. Runs the built CLI, offline.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const FIXTURES = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const scratch = mkdtempSync(join(tmpdir(), "spl-prepare-unit-"));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

const stubs = join(scratch, "bin");
mkdirSync(stubs);
writeFileSync(join(stubs, "claude"), "#!/bin/sh\necho '1.2.3 (Claude Code)'\n");
chmodSync(join(stubs, "claude"), 0o755);

interface Case {
  setup?: string;
  condition?: string;
  env?: Record<string, string>;
  /** The --out folder, from the case's root folder. */
  out?: (root: string) => string;
  extra?: string[];
}

let n = 0;
/** Prepares a copy of the ledger fixture, with its setup replaced if `setup` is given. */
function prepare(c: Case = {}) {
  const root = join(scratch, `case-${n++}`);
  mkdirSync(root);
  cpSync(join(FIXTURES, "repo.bundle"), join(root, "repo.bundle"));
  cpSync(join(FIXTURES, "ledger"), join(root, "ledger"), { recursive: true });
  const yaml = join(root, "ledger/benchmark.yaml");
  if (c.setup !== undefined) {
    const text = readFileSync(yaml, "utf8");
    writeFileSync(yaml, text.replace("setup: sh setup.sh", `setup: ${c.setup}`));
  }
  const out = c.out ? c.out(root) : join(root, "out");
  const args = ["bench", "prepare", join(root, "ledger"), "--condition", c.condition ?? "full"];
  const r = spawnSync(
    process.execPath,
    [CLI, ...args, "--replica", "1", "--out", out, ...(c.extra ?? [])],
    {
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV, PATH: `${stubs}:${process.env.PATH}`, ...c.env },
    },
  );
  return { code: r.status, out, root, text: `${r.stdout}${r.stderr}` };
}

function git(args: string[], cwd: string): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** Expects prepare to refuse, with a message matching `reason`, and to leave no --out. */
function expectRefused(r: ReturnType<typeof prepare>, reason: RegExp, name: string) {
  expect(r.code, `${name}: ${r.text}`).toBe(1);
  expect(r.text, name).toMatch(reason);
  expect(existsSync(r.out), name).toBe(false);
}

type Hook = { command: string; args?: string[] };
const stopHook = (dir: string): Hook =>
  JSON.parse(readFileSync(join(dir, "governance/writer/settings.json"), "utf8")).hooks.Stop[0]
    .hooks[0];

describe("the setup", () => {
  it("runs without the host's other environment variables, in an empty TMPDIR of its own", () => {
    const r = prepare({
      setup: `printf '%s' "\${SPL_PROBE_TOKEN:-unset}" > seen.tmp && ls -A "$TMPDIR" > tmp.tmp && ls -A "$TMPDIR/.." > parent.tmp`,
      env: { SPL_PROBE_TOKEN: "secret" },
    });
    expect(r.code, r.text).toBe(0);
    expect(readFileSync(join(r.out, "deps/seen.tmp"), "utf8")).toBe("unset");
    expect(readFileSync(join(r.out, "deps/tmp.tmp"), "utf8")).toBe("");
    // The bare clone with the benchmark's history is gone before the setup runs.
    expect(readFileSync(join(r.out, "deps/parent.tmp"), "utf8")).toBe("setup-tmp\n");
  });

  it("refuses a .sprint or a .git at any depth of the workspace, in any condition", () => {
    for (const [setup, condition] of [
      ["mkdir .sprint", "baseline"],
      ["mkdir .sprint", "full"],
      ["ln -s /tmp .sprint", "no-gates"],
      ["ln -s /nonexistent .git", "full"],
      ["mkdir .git", "baseline"],
      ["sh setup.sh && mkdir -p node_modules/fmt/.git", "full"],
      ["mkdir -p vendor/lib && git init -q vendor/lib", "no-gates"],
    ] as const) {
      expectRefused(
        prepare({ setup, condition }),
        /made \S*\.(git|sprint) in the workspace/,
        setup,
      );
    }
  });

  it("refuses a setup that writes beside the workspace", () => {
    for (const setup of [
      "mkdir ../harness.git",
      "mkdir ../governance",
      "ln -s /tmp ../governance",
      "touch ../notes",
    ]) {
      expectRefused(prepare({ setup }), /wrote outside the workspace/, setup);
    }
  });

  it("refuses links that are absolute or leave the workspace, and keeps links inside it", () => {
    for (const setup of [
      "sh setup.sh && ln -s /etc/hostname node_modules/fmt/host",
      "ln -s ../../ledger/hidden/S-001/total-empty.test.js leak.js",
      "mkdir -p a && ln -s ../../x a/up",
      // The kernel resolves s0/.. through the link to the workspace's parent; the text does not.
      "ln -s . s0 && ln -s s0/.. s1",
    ]) {
      expectRefused(prepare({ setup }), /links outside the workspace/, setup);
    }
    const ok = prepare({ setup: "sh setup.sh && mkdir -p a && ln -s ../src/ledger.js a/same.js" });
    expect(ok.code, ok.text).toBe(0);
  });
});

describe("normal-form link targets in the workspace (S-051, #118 item 4)", () => {
  it("refuses a target that is not in normal form even when it resolves inside", () => {
    for (const setup of [
      "ln -s ./package.json alias",
      "ln -s src/../package.json alias",
      "ln -s src//ledger.js alias",
      "ln -s . s0 && ln -s s0/../package.json g",
    ]) {
      expectRefused(prepare({ setup }), /links outside the workspace/, setup);
    }
    const ok = prepare({ setup: "sh setup.sh && ln -s . s0 && ln -s s0/package.json g" });
    expect(ok.code, ok.text).toBe(0);
  });
});

describe("the root commit", () => {
  it("does not pull in the content of a pinned file that the setup turned into a folder", () => {
    const r = prepare({
      setup: "sh setup.sh && rm src/ledger.js && mkdir src/ledger.js && touch src/ledger.js/x.tmp",
    });
    expect(r.code, r.text).toBe(0);
    const tree = git(["ls-tree", "-r", "--name-only", "HEAD"], join(r.out, "workspace"));
    expect(tree).not.toContain("src/ledger.js");
    expect(existsSync(join(r.out, "deps/src/ledger.js/x.tmp"))).toBe(true);
  });

  it("clones the pinned tree with no template, so no system attributes file applies", () => {
    const source = readFileSync(resolve("src/bench/prepare.ts"), "utf8");
    expect(source).toMatch(/"clone", "--bare", "--template=",/);
  });
});

describe("--out", () => {
  it("is refused inside the benchmark, inside the repository, or below a replica or project", () => {
    const clone = join(scratch, "clone");
    git(["clone", "-q", join(FIXTURES, "repo.bundle"), clone], scratch);
    const cases: [string, (root: string) => string, string[]][] = [
      ["benchmark", (root) => join(root, "ledger/hidden/out"), []],
      ["benchmark root", (root) => join(root, "ledger/out"), []],
      ["repository", () => join(clone, "out"), ["--repo", clone]],
      [
        "replica",
        (root) => {
          mkdirSync(join(root, "other"));
          writeFileSync(join(root, "other/prepare.json"), "{}");
          return join(root, "other/out");
        },
        [],
      ],
      [
        "project",
        (root) => {
          mkdirSync(join(root, "proj/.sprint"), { recursive: true });
          return join(root, "proj/out");
        },
        [],
      ],
    ];
    for (const [name, out, extra] of cases) {
      expectRefused(prepare({ out, extra }), /--out must not be (inside|below)/, name);
    }
    const orphan = prepare({ out: (root) => join(root, "no/such/out") });
    expect(orphan.code, orphan.text).toBe(1);
    expect(orphan.text).toMatch(/cannot make/);
    expect(existsSync(join(orphan.root, "no"))).toBe(false);
    const ok = prepare({ extra: ["--repo", clone] });
    expect(ok.code, ok.text).toBe(0);
  });
});

describe("S-082: what the setup leaves", () => {
  it("writes the pinned-paths list new, never through a link that is there already", () => {
    const kept = join(scratch, "kept.txt");
    writeFileSync(kept, "kept\n");
    const r = prepare({ setup: `ln -s ${kept} "$TMPDIR/../pinned-paths"` });
    expectRefused(r, /EEXIST/, "a link at the list's path");
    expect(readFileSync(kept, "utf8")).toBe("kept\n");
  });

  it("refuses a link in deps that stays in the workspace but leaves deps", () => {
    const r = prepare({
      setup: "mkdir -p node_modules/p && ln -s ../../package.json node_modules/p/x",
    });
    expectRefused(r, /deps\/node_modules\/p\/x would link outside deps/, "a link to a pinned file");
  });

  it("names a file that is not UTF-8 with its bytes escaped", () => {
    const r = prepare({ setup: `touch "$(printf 'a\\033\\351b')"` });
    expectRefused(r, /not UTF-8: a\\x1b\\xe9b\n$/, "bytes");
  });

  it("says its message on one line, with a line break or an escape in a name escaped", () => {
    for (const [setup, shown] of [
      [`touch "../$(printf 'a\\nb\\376')"`, /outside the workspace: .*a\\x0ab/],
      [`touch "../$(printf 'a\\033[1mb')"`, /outside the workspace: a\\x1b\[1mb/],
      [`mkdir "$(printf 'c\\nd')" "$(printf 'c\\nd')/.git"`, /made c\\x0ad\/\.git/],
      [`mkfifo "$(printf 'e\\nf')"`, /e\\x0af is not a regular file/],
    ] as const) {
      const r = prepare({ setup });
      expectRefused(r, shown, setup);
      expect(r.text, setup).toMatch(/^✗ spl bench prepare: [^\p{Cc}]+\n$/u);
    }
  });

  it("keeps the benchmark's problems below the message, each on its own line", () => {
    const r = prepare({ setup: "[1]\nunknown_field: 2" });
    expect(r.code).toBe(1);
    const lines = r.text.trimEnd().split("\n");
    expect(lines[0]).toBe("✗ spl bench prepare: the benchmark does not validate:");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines.slice(1)) expect(line).toMatch(/^ {2}\S/);
    // One problem that holds line breaks: each of its lines stays below the message.
    const parse = prepare({ setup: "[1" });
    expect(parse.code).toBe(1);
    const [first, ...below] = parse.text.replace(/\n$/, "").split("\n");
    expect(first).toBe(lines[0]);
    expect(below[0]).toContain("benchmark.yaml: ");
    expect(below.length).toBeGreaterThanOrEqual(2);
    for (const line of below) expect(line).toMatch(/^ {2}/);
  });

  it("says git's error on the message's line, whatever its lines", () => {
    const bin = mkdtempSync(join(scratch, "git-"));
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" read-tree "*) printf 'error: one\\n  two\\n\\nfatal: three\\n' >&2; exit 128;; esac\nexec "${real}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const r = prepare({ env: { PATH: `${bin}:${stubs}:${process.env.PATH}` } });
    expect(r.code, r.text).toBe(1);
    expect(r.text).toMatch(/^✗ [^\n]* failed: error: one; two; fatal: three\n$/);
    expect(existsSync(r.out)).toBe(false);
  });

  it("removes nothing when --out is no longer its folder, and says so on the same line", () => {
    for (const [change, existing] of [
      ["ln -s kept out", false],
      ["ln -s kept out", true],
      ["mv kept out", false],
      ["true", false],
      ["true", true],
    ] as const) {
      const r = prepare({
        setup: `cd ../.. && mkdir kept && touch kept/file && chmod 755 kept && mv out moved && ${change} && exit 3`,
        out: (root) => {
          if (existing) mkdirSync(join(root, "out"));
          return join(root, "out");
        },
      });
      expect(r.code, r.text).toBe(1);
      expect(r.text).toMatch(
        /^✗ [^\n]*setup command failed \(exit 3\) \(and [^\n]*cannot be emptied: it is no longer the folder that prepare made or found\)\n$/,
      );
      const kept = change === "true" ? join(r.root, "kept") : r.out;
      expect(existsSync(r.out)).toBe(kept === r.out);
      expect(readdirSync(kept)).toEqual(["file"]);
      expect(statSync(kept).mode & 0o777).toBe(0o755);
    }
  });

  it("removes its temporary folder and --out when the setup closed folders in them", () => {
    const closed = (at: string) => `mkdir ${at} && touch ${at}/f && chmod 0 ${at}`;
    const tmp = join(scratch, "closed-tmp");
    mkdirSync(tmp);
    const ok = prepare({ setup: closed('"$TMPDIR/x"'), env: { TMPDIR: tmp } });
    expect(ok.code, ok.text).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
    const failed = prepare({ setup: `${closed("shut")} && exit 7`, env: { TMPDIR: tmp } });
    expectRefused(failed, /setup command failed \(exit 7\)\n$/, "a closed folder");
    expect(readdirSync(tmp)).toEqual([]);
  });
});

describe("the replica", () => {
  it("gives the root commit a message that names neither the benchmark nor its commit", () => {
    const r = prepare();
    expect(r.code, r.text).toBe(0);
    const message = git(["log", "--format=%B", "-1"], join(r.out, "workspace"));
    expect(message).not.toMatch(/ledger|ac7ecca/);
    expect(git(["log", "--format=%B", "-1"], join(r.out, "harness.git"))).toBe(message);
  });

  it("makes every governance folder read-only", () => {
    const r = prepare();
    expect(r.code, r.text).toBe(0);
    const walk = (dir: string): string[] => [
      dir,
      ...readdirSync(dir)
        .map((name) => join(dir, name))
        .filter((p) => statSync(p).isDirectory())
        .flatMap(walk),
    ];
    for (const dir of walk(join(r.out, "governance"))) {
      expect(statSync(dir).mode & 0o222, dir).toBe(0);
    }
  });
});

describe("the Stop hook", () => {
  const stop = (dir: string, hook: Hook, command = hook.command) => {
    const ws = join(dir, "workspace");
    return spawnSync(command, hook.args ?? [], {
      input: JSON.stringify({ hook_event_name: "Stop", session_id: "s", cwd: ws }),
      encoding: "utf8",
      cwd: ws,
      env: { ...process.env, ...GIT_ENV, CLAUDE_PROJECT_DIR: ws },
    });
  };

  /** Places S-001 with `status` and a passing Definition of Done, as S-028 will. */
  function place(dir: string, status: string) {
    const ws = join(dir, "workspace");
    const story = readFileSync(join(FIXTURES, "ledger/stories/S-001.md"), "utf8");
    mkdirSync(join(ws, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(ws, ".sprint/stories/S-001.md"),
      story.replace("status: backlog", `status: ${status}`),
    );
    mkdirSync(join(ws, "given/S-001"), { recursive: true });
    cpSync(
      join(FIXTURES, "ledger/given/S-001/total-many.test.js"),
      join(ws, "given/S-001/total-many.test.js"),
    );
    const file = join(ws, ".sprint/workflow.yaml");
    const workflow = parse(readFileSync(file, "utf8"));
    workflow.gates.dod_local.commands = [`"${process.execPath}" -e 0`];
    writeFileSync(file, JSON.stringify(workflow));
    const id = ["-c", "user.name=H", "-c", "user.email=h@example.invalid"];
    git(["add", "-A"], ws);
    git([...id, "commit", "-q", "-m", "test(S-001): place the story"], ws);
  }

  it("blocks when the agent sets its story to done or removes .sprint/, in every Stop condition", () => {
    for (const condition of ["full", "no-locked-tests", "no-clean-review"]) {
      const r = prepare({ condition });
      expect(r.code, r.text).toBe(0);
      place(r.out, "in_progress");
      const hook = stopHook(r.out);
      const passing = stop(r.out, hook);
      expect(passing.status, `${condition} passing: ${passing.stdout}${passing.stderr}`).toBe(0);

      const story = join(r.out, "workspace/.sprint/stories/S-001.md");
      writeFileSync(story, readFileSync(story, "utf8").replace("in_progress", "done"));
      const done = stop(r.out, hook);
      expect(done.status, `${condition} done: ${done.stderr}`).toBe(2);
      expect(done.stderr).toMatch(/no story is in progress/);

      rmSync(join(r.out, "workspace/.sprint"), { recursive: true, force: true });
      const removed = stop(r.out, hook);
      expect(removed.status, `${condition} removed: ${removed.stderr}`).toBe(2);
    }
  });

  it("blocks when the launcher is missing, under sh and under bash", () => {
    const r = prepare();
    expect(r.code, r.text).toBe(0);
    const hook = stopHook(r.out);
    const launcher = join(r.out, "governance/writer/stop.sh");
    expect(hook.args).toContain(launcher);
    const missing = {
      ...hook,
      args: (hook.args ?? []).map((a) => (a === launcher ? `${a}.gone` : a)),
    };
    for (const shell of [hook.command, "bash"]) {
      expect(stop(r.out, missing, shell).status, shell).toBe(2);
    }
  });
});
