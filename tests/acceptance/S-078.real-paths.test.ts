// Acceptance tests for S-078. Locked oracle: do not edit while S-078 is in progress.
//
// PreToolUse judges the path that a command really reaches: after the line joins that bash and the
// program it starts make (AC1), past a `(` that follows a word character (AC2), in time (AC3), with a
// word of backslashes read as no path (AC4), through links (AC5), and through links whose target
// does not exist yet (AC6). AC7 is the suites of the earlier stories; here, a list of everyday
// commands stays allowed.
//
// The project is S-047's fixture: S-471 and S-473 are in progress, `specs/accept/**` and
// `data/golden/**` are protected. Every call goes to the built hook as JSON on stdin; no command
// runs. No network.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const LOCKED = "specs/accept/S-471.a.txt";
const GOLDEN = "data/golden/S-471/one.json";
const STORY = ".sprint/stories/S-471.md";

let busy = ""; // the project, with two stories in progress
let idle = ""; // the same project with none
let home = "";

function link(dir: string, target: string | Buffer, name: string | Buffer) {
  const at = Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(name)]);
  symlinkSync(target, at);
}

function project(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-")));
  cpSync(FIXTURE, dir, { recursive: true });
  for (const d of [".git", "src/lib", "docs"]) mkdirSync(join(dir, d));
  writeFileSync(join(dir, ".git/HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dir, "notes.md"), "notes\n");
  writeFileSync(join(dir, "docs/guide.md"), "guide\n");
  // Links to files that exist.
  link(dir, LOCKED, "to-locked");
  link(dir, "to-locked", "to-locked-twice");
  link(dir, `../../${GOLDEN}`, "src/lib/to-golden");
  link(dir, "../specs/accept", "src/to-folder");
  link(dir, STORY, "to-story");
  link(dir, "../to-story", "src/to-story-twice");
  link(dir, join(dir, ".sprint/workflow.yaml"), "to-workflow");
  link(dir, "../.sprint", "src/to-sprint");
  link(dir, ".git", "to-git");
  link(dir, "main.ts", "src/to-main");
  link(dir, "../docs", "src/to-docs");
  // Links to files that do not exist yet.
  link(dir, "specs/accept/S-471.new.txt", "new-locked");
  link(dir, "../new-locked", "src/new-locked-twice");
  link(dir, join(dir, "data/golden/S-471/two.json"), "new-golden");
  link(dir, "../specs/accept/./nested/../nested/new.txt", "src/new-nested");
  link(dir, "src/to-folder/S-471.b.txt", "new-through-folder");
  link(dir, "src/new.ts", "new-source");
  link(dir, "../new-source", "docs/new-source-twice");
  link(dir, "specs/accept-old.txt", "new-sibling");
  link(dir, "loop-b", "loop-a");
  link(dir, "loop-a", "loop-b");
  // A folder and a link whose names are not UTF-8, on the way to a protected folder.
  const odd = Buffer.from([0x6f, 0xff]);
  mkdirSync(Buffer.concat([Buffer.from(`${dir}/`), odd]));
  link(dir, odd, "to-odd");
  link(dir, "../specs/accept/S-471.odd.txt", Buffer.concat([odd, Buffer.from("/next")]));
  link(dir, Buffer.concat([odd, Buffer.from("/next")]), "new-odd");
  return dir;
}

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "spl-s078-home-")));
  busy = project();
  idle = project();
  const stories = join(idle, ".sprint/stories");
  for (const name of readdirSync(stories)) {
    const text = readFileSync(join(stories, name), "utf8");
    writeFileSync(join(stories, name), text.replace("status: in_progress", "status: specified"));
  }
});
afterAll(() => {
  for (const dir of [busy, idle, home]) {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  }
});

interface Answer {
  decision: "allow" | "deny";
  reason: string;
  ms: number;
}

const asked = new Map<string, Answer>();
/** The hook's answer to one call; the same call is asked once (no call changes the project). */
function ask(tool: string, input: Record<string, unknown>, cwd = busy): Answer {
  const key = JSON.stringify([tool, input, cwd]);
  const answer = asked.get(key) ?? run(tool, input, cwd);
  asked.set(key, answer);
  return answer;
}

function run(tool: string, input: Record<string, unknown>, cwd: string): Answer {
  const start = Date.now();
  const r = spawnSync(process.execPath, [HOOK], {
    cwd,
    input: JSON.stringify({
      session_id: "s",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: input,
    }),
    encoding: "utf8",
    env: { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: home },
  });
  const ms = Date.now() - start;
  if (r.status === 0) {
    expect(r.stdout.trim()).toBe("");
    return { decision: "allow", reason: "", ms };
  }
  expect(r.status, r.stderr).toBe(2);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  expect(out.permissionDecision).toBe("deny");
  return { decision: "deny", reason: out.permissionDecisionReason, ms };
}
const bash = (command: string, cwd = busy) => ask("Bash", { command }, cwd);
const label = (command: string) => JSON.stringify(command).slice(0, 160);

/** Denied for what the call reaches, not because the hook could not read it. */
function expectDenied(command: string) {
  const r = bash(command);
  expect(r.decision, label(command)).toBe("deny");
  expect(r.reason, label(command)).toMatch(/S-471/);
  expect(r.reason, label(command)).not.toMatch(/fail closed/);
}
const expectAllowed = (command: string) => {
  const r = bash(command);
  expect(r.decision, `${label(command)}: ${r.reason}`).toBe("allow");
};

describe("S-078 AC1: a line join that the program makes after bash", () => {
  const joins: [string, string][] = [
    ["CR and LF", "\\\r\n"],
    ["CR", "\\\r"],
    ["U+2028", "\\\u2028"],
    ["U+2029", "\\\u2029"],
    ["three backslashes and two line breaks", "\\\\\\\n\n"],
    ["bash's join and then CR and LF", "\\\n\\\r\n"],
    ["more backslashes and line breaks", "\\\\\\\n\\\\\\\n\n\n"],
  ];

  it.each(joins)("%s: denies a protected path or the workflow state split there", (_name, j) => {
    for (const command of [
      `python3 -c "open('specs/acc${j}ept/S-471.a.txt', 'w')"`,
      `node -e "require('fs').rmSync('data/gol${j}den/S-471/one.json')"`,
      `sh -c "rm specs/acc${j}ept/S-471.a.txt"`,
      `eval "rm data/gol${j}den/S-471/one.json"`,
      `python3 -c "open('.spr${j}int/stories/S-471.md', 'w')"`,
      `node -e "require('fs').rmSync('.g${j}it/HEAD')"`,
    ]) {
      expectDenied(command);
    }
  });

  it.each(joins)("%s: allows the same program on a file that no rule protects", (_name, j) => {
    expectAllowed(`python3 -c "open('src/ma${j}in.ts', 'w')"`);
    expectAllowed(`sh -c "npm run build && ${j} npm test"`);
  });

  it("denies a path split by one join that starts right after another line break", () => {
    expectDenied(`python3 -c "x = 1\\\n\n.spr\\\r\nint/stories/S-471.md"`);
    expectDenied(`node -e "a\\\n\n.g\\\u2028it/HEAD"`);
  });
});

describe("S-078 AC2: a `(` that follows a word character", () => {
  it.each(["@", "?", "*", "+", "!"])("reads what follows `%s(` as no comment", (c) => {
    for (const command of [
      `echo ${c}(#|x); rm ${LOCKED}`,
      `echo ${c}(#|x) && echo x > ${GOLDEN}`,
      `echo a${c}(#); cp notes.md ${STORY}`,
      // The name is quoted in the middle, so only a reader that goes past the \`#\` sees it whole.
      `echo ${c}(#|x); rm sp"ec"s/acc'ep't/S-471.a.txt`,
      `echo ${c}(x|#y); rm sp"ec"s/acc'ep't/S-471.a.txt`,
      `echo ${c}(x)#; rm sp"ec"s/acc'ep't/S-471.a.txt`,
      `ls # it's\necho ${c}(#); rm sp"ec"s/acc'ep't/S-471.a.txt`,
    ]) {
      expectDenied(command);
    }
    // `?` and `*` are wildcards in the project's root too, so those two calls stay denied.
    if (!"?*".includes(c)) expectAllowed(`echo ${c}(#|x); rm src/main.ts`);
  });

  it("still reads a comment as one", () => {
    expectAllowed(`ls src # see ${LOCKED}`);
    expectAllowed(`(ls src) # see ${LOCKED}`);
    expectDenied(`ls src # it's\nrm sp"ec"s/acc'ep't/S-471.a.txt`);
    expectDenied(`a=(1 # it's\n2); rm sp"ec"s/acc'ep't/S-471.a.txt`);
  });
});

describe("S-078 AC3: a very long command", () => {
  const cases: [string, number, (text: string) => string][] = [
    ["$'", 300_000, (t) => t],
    ["$'", 300_000, (t) => `echo ${t}`],
    ["$'", 300_000, (t) => `rm ${LOCKED} ${t}`],
    ["\\", 500_000, (t) => t],
    ["\\", 500_000, (t) => `echo ${t}`],
    ["\\", 500_000, (t) => `rm ${LOCKED} ${t}`],
  ];
  it.each(cases)("%s, %i times: answers within 5 seconds, as for ten (%#)", (part, n, command) => {
    const few = bash(command(part.repeat(10)));
    const many = bash(command(part.repeat(n)));
    expect(many.decision).toBe(few.decision);
    expect(many.ms).toBeLessThan(5000);
  });

  it("allows the backslashes alone and denies them with a protected path", () => {
    expect(bash(`echo ${"\\".repeat(500_000)}`).decision).toBe("allow");
    expect(bash(`rm ${LOCKED} ${"\\".repeat(500_000)}`).decision).toBe("deny");
  });
});

describe("S-078 AC4: a word made only of backslashes", () => {
  it.each([
    'sh -c "npm run build && \\\\\nnpm test"',
    'python3 -c "x = 1 + \\\\\n2"',
    "python3 -c \"print('\\\\')\" > /tmp/o",
    "cut -d'\\' -f1 src/main.ts > /tmp/o",
    'echo "\\\\" > /tmp/o',
  ])("names no path: %j", (command) => {
    expectAllowed(command);
    for (const more of [`rm ${GOLDEN}; ${command}`, `${command}\necho x > ${STORY}`]) {
      expectDenied(more);
    }
  });
});

describe("S-078 AC5: the decision is the one for the file reached", () => {
  const reached: [string, string][] = [
    ["to-locked", LOCKED],
    ["to-locked-twice", LOCKED],
    ["src/lib/to-golden", GOLDEN],
    ["src/to-folder/nested/c.txt", "specs/accept/nested/c.txt"],
    ["src/to-folder/new.txt", "specs/accept/new.txt"],
    ["src/to-docs/../specs/accept/S-473.b.txt", "specs/accept/S-473.b.txt"],
    ["to-story", STORY],
    ["src/to-story-twice", STORY],
    ["to-workflow", ".sprint/workflow.yaml"],
    ["src/to-sprint/stories/S-472.md", ".sprint/stories/S-472.md"],
    ["to-git/HEAD", ".git/HEAD"],
    ["to-git/hooks/new", ".git/hooks/new"],
    ["src/to-main", "src/main.ts"],
    ["src/to-docs/guide.md", "docs/guide.md"],
  ];
  const free = (file: string) => /^(src|docs)\//.test(file);

  it.each(reached)("Bash: %s is judged as %s", (name, file) => {
    for (const command of [
      (p: string) => `echo x > ${p}`,
      (p: string) => `cp notes.md ${p}`,
      (p: string) => `tee ${p} < notes.md`,
      (p: string) => `python3 tool.py ${p}`,
      (p: string) => `sort --output=${p} notes.md`,
      (p: string) => `sh -c 'rm -f "${p}"'`,
    ]) {
      const through = bash(command(name));
      const direct = bash(command(join(busy, file)));
      const said = label(command(name));
      expect(direct.decision, said).toBe(free(file) ? "allow" : "deny");
      expect({ ...through, ms: 0 }, said).toEqual({ ...direct, ms: 0 });
    }
    // Named from the project's root, the file gives the same reason too.
    const [near, far] = [bash(`echo x > ${file}`), bash(`echo x > ${join(busy, file)}`)];
    expect({ ...near, ms: 0 }).toEqual({ ...far, ms: 0 });
  });

  it.each(reached)("Edit, Write, MultiEdit and NotebookEdit: %s is judged as %s", (name, file) => {
    const edit = { old_string: "status: in_progress", new_string: "status: verified" };
    const calls: [string, (p: string) => Record<string, unknown>][] = [
      ["Edit", (p) => ({ file_path: p, ...edit })],
      ["Write", (p) => ({ file_path: p, content: "---\nstatus: verified\n---\n" })],
      ["MultiEdit", (p) => ({ file_path: p, edits: [edit] })],
      ["NotebookEdit", (p) => ({ notebook_path: p, new_source: "x" })],
    ];
    for (const [tool, input] of calls) {
      const through = ask(tool, input(name));
      const direct = ask(tool, input(join(busy, file)));
      expect({ ...through, ms: 0 }, tool).toEqual({ ...direct, ms: 0 });
      if (free(file)) expect(through.decision, tool).toBe("allow");
      // S-472 is not in progress, so an Edit of `in_progress` changes nothing in it.
      else if (tool === "Write" || !file.includes("S-472")) expect(through.decision).toBe("deny");
    }
  });

  it("follows a link named from a folder that the command enters, or inside a longer word", () => {
    for (const command of [
      "cd src && cp ../notes.md to-story-twice",
      "cd src && echo x > lib/to-golden",
      "cd src/lib && echo x > to-golden",
      "sh -c 'cd src; echo x > to-story-twice'",
      "sort -oto-story notes.md",
      "tee docs/guide.md,to-story src/{main.ts,to-story-twice}",
      "cp notes.md src/to-st*",
    ]) {
      expectDenied(command);
    }
    for (const command of [
      "cd src && cp ../notes.md to-main",
      "cd src && echo x > to-docs/guide.md",
      "sort -osrc/to-main notes.md",
    ]) {
      expectAllowed(command);
    }
  });

  it("leaves reads, edits that keep the status, and a project with nothing in progress", () => {
    for (const command of ["cat to-story to-locked", "grep -rn x src/to-folder", "ls -l to-git"]) {
      expectAllowed(command);
    }
    const keep = { file_path: "to-story", old_string: "## Story", new_string: "## The story" };
    expect(ask("Edit", keep).decision).toBe("allow");
    for (const name of ["to-locked", "src/lib/to-golden", "to-story", "to-workflow"]) {
      expect(bash(`cp notes.md ${name}`, idle).decision, name).toBe("allow");
      expect(ask("Write", { file_path: name, content: "x" }, idle).decision, name).toBe("allow");
    }
  });
});

describe("S-078 AC6: a link whose target does not exist yet", () => {
  const calls: [string, (p: string) => Record<string, unknown>][] = [
    ["Edit", (p) => ({ file_path: p, old_string: "", new_string: "x" })],
    ["Write", (p) => ({ file_path: p, content: "x" })],
    ["MultiEdit", (p) => ({ file_path: p, edits: [{ old_string: "", new_string: "x" }] })],
    ["NotebookEdit", (p) => ({ notebook_path: p, new_source: "x" })],
    ["Bash", (p) => ({ command: `echo x > ${p}` })],
    ["Bash", (p) => ({ command: `cp notes.md ${p}` })],
    ["Bash", (p) => ({ command: `python3 -c "open('${p}', 'w')"` })],
  ];

  it.each([
    ["new-locked", "specs/accept/S-471.new.txt"],
    ["src/new-locked-twice", "specs/accept/S-471.new.txt"],
    ["new-golden", "data/golden/S-471/two.json"],
    ["src/new-nested", "specs/accept/nested/new.txt"],
    ["new-through-folder", "specs/accept/S-471.b.txt"],
    ["new-odd", "specs/accept/S-471.odd.txt"],
    ["to-odd/next", "specs/accept/S-471.odd.txt"],
  ])("denies a write through %s as a write to %s", (name, file) => {
    for (const [tool, input] of calls) {
      const through = ask(tool, input(name));
      expect(through.decision, tool).toBe("deny");
      expect(through.reason, tool).toContain(file);
      expect({ ...through, ms: 0 }).toEqual({ ...ask(tool, input(join(busy, file))), ms: 0 });
    }
  });

  it.each(["new-source", "docs/new-source-twice", "new-sibling", "loop-a"])(
    "allows a write through %s, which reaches no protected path",
    (name) => {
      for (const [tool, input] of calls)
        expect(ask(tool, input(name)).decision, tool).toBe("allow");
    },
  );
});

describe("S-078 AC7: everyday commands stay allowed", () => {
  it.each([
    "npm run build && \\\n  npm test",
    "npx tsc -p tsconfig.json --outDir /tmp/out",
    "sed -i 's/a\\.b/c/' src/main.ts",
    "git add -A && git commit -m 'feat(api): add x (part 1)'",
    "docker run --rm -v /tmp:/data img:1 \\\n  ls /data",
    "gcc -I. -L/usr/lib -o /tmp/out src/main.c",
    "grep -c 'a\\\\b' src/main.ts > /tmp/o",
    "printf '%s\\n' one two | sort -u -o /tmp/sorted",
    "curl -s https://example.invalid/a -o /tmp/a # don't retry",
    "node -e \"console.log('a' + (1 + 2))\"",
    "make -C docs all 2>&1 | tail -n 5",
    "cd src && npx prettier --write main.ts lib/util.ts",
    "ln -s main.ts src/alias.ts",
    "cp docs/guide.md src/to-docs/copy.md",
  ])("%j", (command) => {
    expectAllowed(command);
  });
});
