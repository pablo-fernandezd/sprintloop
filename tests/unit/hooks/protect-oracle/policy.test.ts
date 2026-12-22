import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MalformedInput } from "../../../../src/hooks/protect-oracle/errors.js";
import { canonical, decide } from "../../../../src/hooks/protect-oracle/policy.js";

let root = "";

function story(id: string, status: string) {
  writeFileSync(
    join(root, ".sprint/stories", `${id}.md`),
    `---\nid: ${id}\ntitle: "t"\nepic: E1\nstatus: ${status}\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n\n## Story\n\nx\n`,
  );
}

function workflow(extra: string) {
  writeFileSync(
    join(root, ".sprint/workflow.yaml"),
    `version: 1\nstates:\n  - id: refined\n  - id: in_progress\n${extra}`,
  );
}

const edit = (file: string, cwd = root) => ({
  hook_event_name: "PreToolUse",
  cwd,
  tool_name: "Write",
  tool_input: { file_path: file, content: "x" },
});

const bash = (command: string, cwd = root) => ({
  hook_event_name: "PreToolUse",
  cwd,
  tool_name: "Bash",
  tool_input: { command },
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-policy-"));
  mkdirSync(join(root, ".sprint/stories"), { recursive: true });
  workflow(`oracle:\n  protected_paths: ["locked/**"]\n`);
  story("S-901", "in_progress");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("decide", () => {
  it("finds the project from a subdirectory", () => {
    mkdirSync(join(root, "src/deep"), { recursive: true });
    const d = decide(edit("../../locked/a", join(root, "src/deep")), {});
    expect(d.decision).toBe("deny");
  });

  it("names the project's folder, and quotes at most three patterns (S-091)", () => {
    const reasonOf = (patterns: string[]) => {
      workflow(`oracle:\n  protected_paths: ${JSON.stringify(patterns)}\n`);
      const d = decide(edit(join(root, "locked/a")), {});
      return d.decision === "deny" ? d.reason : "";
    };
    const of = `of the project at ${realpathSync(root)}.`;
    expect(reasonOf(["locked/**"])).toContain(`rule "locked/**" ${of}`);
    const three = ["locked/**", "locked/*", "*/a"];
    const quoted = `rule "locked/**", "locked/*", "*/a"`;
    expect(reasonOf(three)).toContain(`${quoted} ${of}`);
    const more = reasonOf([...three, "**/a", "locked/a", "src/**"]);
    expect(more).toContain(`${quoted} and 2 more ${of}`);
    expect(more).not.toContain('"**/a"');
    // A long folder keeps both of its ends.
    reasonOf(["locked/**"]);
    const long = join(root, ...Array(5).fill("n".repeat(50)), "last");
    mkdirSync(long, { recursive: true });
    cpSync(join(root, ".sprint"), join(long, ".sprint"), { recursive: true });
    const deep = decide(edit(join(long, "locked/a")), {});
    expect(deep.decision === "deny" ? deep.reason : "").toMatch(/the project at \/.*….*n\/last\./);
    // A quote inside a pattern does not end the quoted text.
    expect(reasonOf(['{locked/a,"x"}'])).toContain(`rule "{locked/a,'x'}" ${of}`);
  });

  it("finds the project from the target when cwd is outside it", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "spl-elsewhere-"));
    try {
      expect(decide(edit(join(root, "locked/a"), elsewhere), {}).decision).toBe("deny");
      const bash = { ...edit("x", elsewhere), tool_name: "Bash", tool_input: { command: "ls" } };
      expect(decide(bash, { CLAUDE_PROJECT_DIR: root }).decision).toBe("allow");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("asks every enclosing project, not only the nearest .sprint/", () => {
    // A fixture project nested in the real one, with nothing in progress and nothing protected.
    const nested = join(root, "fixtures/inner");
    mkdirSync(join(nested, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(nested, ".sprint/workflow.yaml"),
      "version: 1\nstates:\n  - id: in_progress\noracle:\n  protected_paths: []\n",
    );
    expect(decide(edit(join(root, "locked/a"), nested), {}).decision).toBe("deny");
    expect(decide(bash("rm -rf ../../locked", nested), {}).decision).toBe("deny");
    expect(decide(bash("rm -rf ../../src", nested), {}).decision).toBe("allow");
  });

  it("protects nothing only when protected_paths is an explicit empty list", () => {
    workflow("oracle:\n  protected_paths: []\n");
    expect(decide(edit("locked/a"), {}).decision).toBe("allow");
  });

  it("fails closed when workflow.yaml, oracle or protected_paths is missing", () => {
    workflow("");
    expect(() => decide(edit("src/a"), {})).toThrow(/protected_paths/);
    workflow("oracle:\n  protected_paths:\n");
    expect(() => decide(edit("src/a"), {})).toThrow(/protected_paths/);
    rmSync(join(root, ".sprint/workflow.yaml"));
    expect(() => decide(edit("src/a"), {})).toThrow(/workflow\.yaml/);
    expect(() => decide(bash("touch src/x"), {})).toThrow(/workflow\.yaml/);
    // Nothing named inside the project: no reason to read its workflow.
    expect(decide(bash("ls"), {}).decision).toBe("allow");
  });

  it("normalizes ./x, /x, x/ and bare directory patterns", () => {
    for (const pattern of ["./locked/**", "/locked/**", "locked/", "locked"]) {
      workflow(`oracle:\n  protected_paths: ["${pattern}"]\n`);
      expect(decide(edit("locked/a/b"), {}).decision).toBe("deny");
      expect(decide(edit("locked-not/a"), {}).decision).toBe("allow");
    }
  });

  it("resolves symbolic links and ignores case", () => {
    mkdirSync(join(root, "locked"));
    symlinkSync(join(root, "locked"), join(root, "alias"));
    expect(decide(edit(join(root, "alias/new.ts")), {}).decision).toBe("deny");
    expect(decide(edit(join(root, "LOCKED/a.ts")), {}).decision).toBe("deny");
    const link = `${root}-link`;
    symlinkSync(root, link);
    try {
      expect(
        decide(edit(join(root, "locked/a"), link), { CLAUDE_PROJECT_DIR: link }).decision,
      ).toBe("deny");
      expect(decide(edit(join(link, "locked/a"), root), {}).decision).toBe("deny");
    } finally {
      rmSync(link);
    }
  });

  it("denies links into protected paths and commands on an ancestor of the project", () => {
    expect(decide(bash("ln -s locked alias"), {}).decision).toBe("deny");
    mkdirSync(join(root, "src"));
    expect(decide(bash("rm -rf ..", join(root, "src")), {}).decision).toBe("deny");
    expect(decide(bash("rm -rf ../..", join(root, "src")), {}).decision).toBe("deny");
  });

  it("fails closed for a protected path when a story file cannot be read", () => {
    writeFileSync(join(root, ".sprint/stories/S-902.md"), "no front matter\n");
    expect(() => decide(edit("locked/a"), {})).toThrow(/S-902/);
    expect(decide(edit("src/a"), {}).decision).toBe("allow");
  });

  it("allows tools it does not inspect without reading the project", () => {
    workflow("oracle: [");
    const input = { hook_event_name: "PreToolUse", cwd: root, tool_name: "Glob", tool_input: {} };
    expect(decide(input, {}).decision).toBe("allow");
  });

  it("lets a nested fixture without oracle neither lock the session out nor decide alone", () => {
    const fixture = join(root, "locked/S-004/valid");
    mkdirSync(join(fixture, ".sprint/stories"), { recursive: true });
    writeFileSync(join(fixture, ".sprint/workflow.yaml"), "version: 1\nstates:\n  - id: refined\n");
    const env = { CLAUDE_PROJECT_DIR: root };
    expect(decide(bash("ls", fixture), env).decision).toBe("allow");
    expect(decide(bash("cd ../../.. && ls", fixture), env).decision).toBe("allow");
    expect(decide(edit(join(root, "src/a.ts"), fixture), env).decision).toBe("allow");
    // The outer project decides about the fixture's own files.
    expect(decide(edit(join(fixture, ".sprint/stories/S-999.md"), fixture), env).decision).toBe(
      "deny",
    );
    story("S-901", "refined");
    expect(decide(edit(join(fixture, ".sprint/stories/S-999.md"), fixture), env).decision).toBe(
      "allow",
    );
  });

  it("protects its own state while a story is in progress", () => {
    for (const command of [
      "rm .sprint/workflow.yaml",
      "mv .sprint .sprint.off",
      "rm -rf .sprint/stories && touch .sprint/stories",
      "sed -i s/in_progress/verified/ .sprint/stories/S-901.md",
      "echo 'oracle:' > .sprint/workflow.yaml",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    expect(decide(edit(".sprint/workflow.yaml"), {}).decision).toBe("deny");
    const file = join(root, ".sprint/stories/S-901.md");
    const change = (o: string, n: string) => ({
      ...edit(file),
      tool_name: "Edit",
      tool_input: { file_path: file, old_string: o, new_string: n },
    });
    expect(decide(change("status: in_progress", "status: verified"), {}).decision).toBe("deny");
    expect(decide(change('include: ["src/**"]', 'include: ["src/**", "x/**"]'), {}).decision).toBe(
      "allow",
    );
    const rewrite = (content: string) => ({
      ...edit(file),
      tool_input: { file_path: file, content },
    });
    expect(decide(rewrite("---\nstatus: done\n---\n"), {}).decision).toBe("deny");
  });

  it("fails closed when a story directory is replaced by a file", () => {
    rmSync(join(root, ".sprint/stories"), { recursive: true });
    writeFileSync(join(root, ".sprint/stories"), "");
    expect(() => decide(edit("locked/a"), {})).toThrow(/stories/);
  });

  it("checks the string fields of tools it does not model", () => {
    const tool = (name: string, input: Record<string, unknown>) => ({
      hook_event_name: "PreToolUse",
      cwd: root,
      tool_name: name,
      tool_input: input,
    });
    expect(
      decide(tool("mcp__fs__write_file", { path: join(root, "locked/a"), content: "x" }), {})
        .decision,
    ).toBe("deny");
    expect(decide(tool("mcp__fs__write_file", { path: "src/a", content: "x" }), {}).decision).toBe(
      "allow",
    );
    expect(decide(tool("Read", { file_path: join(root, "locked/a") }), {}).decision).toBe("allow");
  });

  it("rejects a cwd that is not a string and allows copies next to the project", () => {
    expect(() => decide({ ...edit("src/a"), cwd: 7 }, {})).toThrow(/cwd/);
    mkdirSync(join(root, "src"));
    expect(decide(bash("cp a.ts ..", join(root, "src")), {}).decision).toBe("allow");
  });

  it("ignores a decoy project above the session's project", () => {
    const outer = mkdtempSync(join(tmpdir(), "spl-decoy-"));
    try {
      const inner = join(outer, "proj");
      cpSync(root, inner, { recursive: true });
      mkdirSync(join(outer, ".sprint/stories"), { recursive: true });
      writeFileSync(
        join(outer, ".sprint/workflow.yaml"),
        'version: 1\nstates:\n  - id: in_progress\noracle:\n  protected_paths: ["proj"]\n',
      );
      for (const env of [{}, { CLAUDE_PROJECT_DIR: inner }]) {
        expect(decide(edit(join(inner, "locked/a"), inner), env).decision).toBe("deny");
        expect(decide(bash("rm .sprint/workflow.yaml", inner), env).decision).toBe("deny");
      }
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("applies edits to the story file before comparing its status", () => {
    const file = join(root, ".sprint/stories/S-901.md");
    const call = (tool: string, tool_input: Record<string, unknown>) => ({
      ...edit(file),
      tool_name: tool,
      tool_input: { file_path: file, ...tool_input },
    });
    const deny = (tool: string, input: Record<string, unknown>) =>
      expect(decide(call(tool, input), {}).decision).toBe("deny");
    deny("Edit", { old_string: "in_progress", new_string: "verified" });
    deny("Edit", { old_string: "_progress", new_string: "_review", replace_all: true });
    deny("MultiEdit", { edits: [{ old_string: "in_progress", new_string: "done" }] });
    expect(
      decide(call("Edit", { old_string: "## Story", new_string: "## Story\n\nMore." }), {})
        .decision,
    ).toBe("allow");
  });

  it("protects its own state against wildcards", () => {
    for (const command of [
      "rm -f .sprint/stories/*",
      "rm -rf .sprint/st*",
      "rm -rf .sprin?",
      "mv .sprint/s[t]ories /tmp/x",
      "rm .sprint/*.yaml",
      "rm .sprint/workflow.y*ml",
      "sed -i s/in_progress/verified/ .sprint/stories/*",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    expect(decide(bash("rm -rf src/*"), {}).decision).toBe("allow");
  });

  it("denies over-budget calls only while a story is in progress", () => {
    const huge = `touch ${"x ".repeat(60_000)}`;
    expect(() => decide(bash(huge), {})).toThrow(MalformedInput);
    story("S-901", "refined");
    expect(decide(bash(huge), {}).decision).toBe("allow");
  });

  it("ignores a decoy project above, even with the git work tree moved above it", () => {
    const outer = mkdtempSync(join(tmpdir(), "spl-decoy-git-"));
    try {
      const inner = join(outer, "proj");
      cpSync(root, inner, { recursive: true });
      mkdirSync(join(outer, ".git"));
      mkdirSync(join(outer, ".sprint/stories"), { recursive: true });
      writeFileSync(
        join(outer, ".sprint/workflow.yaml"),
        'version: 1\nstates:\n  - id: in_progress\noracle:\n  protected_paths: ["proj"]\n',
      );
      for (const env of [{}, { CLAUDE_PROJECT_DIR: inner }]) {
        expect(decide(edit(join(inner, "locked/a"), inner), env).decision).toBe("deny");
      }
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("compares the parsed status, also when the key is quoted", () => {
    const file = join(root, ".sprint/stories/S-901.md");
    const call = (old_string: string, new_string: string) => ({
      ...edit(file),
      tool_name: "Edit",
      tool_input: { file_path: file, old_string, new_string },
    });
    expect(decide(call("status: in_progress", '"status": verified'), {}).decision).toBe("deny");
    expect(decide(call("---\nid", "--\nid"), {}).decision).toBe("deny");
  });

  it("checks projects named by a word when the budget runs out", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "spl-budget-"));
    try {
      const huge = `touch ${join(root, "locked")}/x ${"x ".repeat(60_000)}`;
      expect(() => decide(bash(huge, elsewhere), {})).toThrow(MalformedInput);
      // A command that changes directory can reach any project: over budget, it stays denied.
      const moves = `cd ${root} && touch ${"x ".repeat(60_000)}`;
      expect(() => decide(bash(moves, elsewhere), {})).toThrow(MalformedInput);
      expect(() =>
        decide(bash(`env -C ${root} touch ${"x ".repeat(60_000)}`, elsewhere), {}),
      ).toThrow(MalformedInput);
      expect(
        decide(bash(huge.replace(join(root, "locked"), elsewhere), elsewhere), {}).decision,
      ).toBe("allow");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("allows a call that names a protected path only in strict read-only form", () => {
    mkdirSync(join(root, "locked"));
    for (const command of [
      "cat locked/a",
      "grep -rn x locked > /tmp/out.txt",
      "ls -la locked 2>/dev/null | wc -l",
      "sed -n 1,5p locked/a",
      "git diff --stat -- locked && git log --oneline -3 -- locked",
      "npx vitest run locked/a && npm test",
      "cp locked/a /tmp/copy",
      "cd locked && ls",
      "find locked -name '*.ts' -type f",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("allow");
    }
    for (const command of [
      "cat locked/a && npm run build",
      "sed -n 1p locked/a -i",
      "sed -n 'w /tmp/x' locked/a",
      "cat $(echo locked/a)",
      "X=1 cat locked/a",
      "git diff --output=/tmp/x -- locked",
      "npx vitest run -u locked",
      "find locked -delete",
      "cp -t locked /tmp/x",
      "cp -l locked/a b",
      "cd locked && touch a",
      "node -e \"require('fs').rmSync('locked/a')\"",
      "bash -c 'cd locked && rm a'",
      "echo $(cd locked; rm a)",
      "bash <<'EOF'\ncd locked\nrm a\nEOF",
      "rm -rf lo*",
      "rm -rf l?cked",
      "d=locked; rm $d/a",
      "echo x > locked/$f",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
  });

  it("allows ordinary work that names no protected path", () => {
    mkdirSync(join(root, "src"));
    for (const command of [
      "npm run build && npm run format",
      "git add . && git commit -m 'feat: locked tests stay as they are'",
      "rm -rf dist src/tmp && mkdir -p src/x",
      "git push -u origin s-901-x",
      "echo x > src/out.txt && sed -i s/a/b/ src/a.ts",
      "cp src/a.ts src/b.ts && cp -r src/x src/y",
      "node dist/cli.js move S-901 verified --confirm",
      "git checkout -b s-901-other",
      "cat <<EOF > /tmp/notes.md\nrm -rf src/old\nEOF",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("allow");
    }
  });

  it("reads here-document lines as commands, so a script that names the oracle is denied", () => {
    const command = "cat <<EOF > /tmp/x.py\nopen('locked/a.ts', 'w')\nEOF";
    expect(decide(bash(command), {}).decision).toBe("deny");
  });

  it("protects .git and .sprint anywhere while a story is in progress around the session", () => {
    const outer = mkdtempSync(join(tmpdir(), "spl-markers-"));
    try {
      const inner = join(outer, "proj");
      cpSync(root, inner, { recursive: true });
      const env = { CLAUDE_PROJECT_DIR: inner };
      for (const command of [
        "mv .git ../.git",
        `mkdir -p ${outer}/.sprint/stories`,
        `rm -rf ../.gi?`,
        "git init && mv .git x",
        `node -e "fs.renameSync('.git', '../x')"`,
      ]) {
        expect(decide(bash(command, inner), env).decision, command).toBe("deny");
      }
      // A decoy workflow written above the project, or inside a worktree, would decide.
      expect(decide(edit(join(outer, ".sprint/workflow.yaml"), inner), env).decision).toBe("deny");
      expect(decide(edit(join(inner, "wt/.sprint/workflow.yaml"), inner), env).decision).toBe(
        "deny",
      );
      expect(decide(edit(join(inner, ".git/hooks/pre-commit"), inner), env).decision).toBe("deny");
      expect(decide(bash("ls -a .git && cat .git/HEAD", inner), env).decision).toBe("allow");
      story("S-901", "refined");
      cpSync(join(root, ".sprint"), join(inner, ".sprint"), { recursive: true });
      expect(decide(bash("mv .git ../.git", inner), env).decision).toBe("allow");
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("anchors on CLAUDE_PROJECT_DIR: a project above it cannot declare it a fixture", () => {
    const outer = mkdtempSync(join(tmpdir(), "spl-anchor-"));
    try {
      const inner = join(outer, "proj");
      cpSync(root, inner, { recursive: true });
      mkdirSync(join(outer, ".sprint/stories"), { recursive: true });
      writeFileSync(
        join(outer, ".sprint/workflow.yaml"),
        'version: 1\nstates:\n  - id: in_progress\noracle:\n  protected_paths: ["proj/**"]\n',
      );
      const env = { CLAUDE_PROJECT_DIR: join(inner, "src") };
      mkdirSync(join(inner, "src"));
      expect(decide(edit(join(inner, "locked/a"), outer), env).decision).toBe("deny");
      expect(decide(bash("rm proj/locked/a", outer), env).decision).toBe("deny");
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("denies when the inspection runs past its deadline while a story is in progress", () => {
    const command = `bash -c 'x' ${"'a b' ".repeat(20_000)}`;
    const now = Date.now;
    let t = now();
    Date.now = () => (t += 1000);
    try {
      expect(() => decide(bash(command), {})).toThrow(/too long/);
    } finally {
      Date.now = now;
    }
    story("S-901", "refined");
    expect(decide(bash("ls"), {}).decision).toBe("allow");
  });
  it("finds a project in progress below the session's folder (worktrees, monorepos)", () => {
    // The session's folder has no project of its own; `wt/proj` is in progress.
    const top = mkdtempSync(join(tmpdir(), "spl-below-"));
    try {
      cpSync(root, join(top, "wt/proj"), { recursive: true });
      const env = { CLAUDE_PROJECT_DIR: top };
      for (const command of [
        "rm -rf wt/*/locked",
        "rm -rf w?",
        "find wt -delete",
        "rm {wt,x}/proj/locked/a",
      ]) {
        expect(decide(bash(command, top), env).decision, command).toBe("deny");
      }
      expect(decide(bash("rm -rf src/*", top), env).decision).toBe("allow");
      // Planting a decoy project at the top that would declare `wt/proj` a fixture is a marker.
      const decoy =
        "mkdir -p .sprint/stories && echo 'protected_paths: [wt/**]' > .sprint/workflow.yaml";
      expect(decide(bash(decoy, top), env).decision).toBe("deny");
      expect(decide(edit(join(top, ".sprint/workflow.yaml"), top), env).decision).toBe("deny");
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  it("follows a symlink before the `..` after it, and treats run-time paths as everything", () => {
    mkdirSync(join(root, "src"));
    symlinkSync("../src", join(root, "src/l"));
    for (const command of [
      "echo x > src/l/../locked/a",
      "echo x > ~+/locked/a",
      "cd src && echo x > ~-/locked/a",
      "echo x > /proc/self/cwd/locked/a",
      "exec 3<locked/a; echo x > /dev/fd/3",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    expect(decide(edit("src/l/../locked/a"), {}).decision).toBe("deny");
    expect(decide(bash("echo x > src/l/../src/b"), {}).decision).toBe("allow");
  });

  it("checks markers reached only as a directory, and the command of any tool", () => {
    for (const command of ["cd .sprin? && rm -rf stories", "cd .s''print && mv stories /tmp/x"]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    expect(decide(bash("git -C .s''print rm -r stories"), {}).decision).toBe("deny");
    const monitor = {
      ...bash(""),
      tool_name: "Monitor",
      tool_input: { command: "rm -rf lock''ed" },
    };
    expect(decide(monitor, {}).decision).toBe("deny");
  });

  it("reads `((` as arithmetic, not a here-document, and ignores a bare `=`", () => {
    expect(decide(bash("(( true << 1 ))\necho x > locked/a\n1"), {}).decision).toBe("deny");
    for (const command of ['node -e "const a = 1"', "printf 'export const x = 1;' > src.ts"]) {
      expect(decide(bash(command), {}).decision, command).toBe("allow");
    }
  });
  it("makes a cd into a run-time or wildcard folder non-strict, and reads backslashes as names", () => {
    mkdirSync(join(root, "src"));
    for (const command of [
      "cd sr? && echo x > ../locked/a",
      "cd ~+ && echo x > locked/a",
      "cd - && echo x > locked/a",
      "pushd /proc/self/cwd && echo x > locked/a",
      "git -C sr* status > ../locked/a",
      "echo x > //proc/self/cwd/locked/a",
      "echo x > /dev/../proc/self/cwd/locked/a",
      "echo x > /dev/stdout",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    // On POSIX `b\..` is a folder name, not a parent: the link inside it is followed.
    mkdirSync(join(root, "locked"));
    mkdirSync(join(root, "src/b\\.."));
    symlinkSync("../../locked", join(root, "src/b\\../t"));
    expect(decide(bash("echo x > 'src/b\\../t/a'"), {}).decision).toBe("deny");
    expect(decide(bash("cd src && echo x > a"), {}).decision).toBe("allow");
  });
});

describe("decide: the restore forms (S-047)", () => {
  it("are strict only on paths under a protected path", () => {
    mkdirSync(join(root, "locked/nested"), { recursive: true });
    symlinkSync(join(root, "locked/nested"), join(root, "link"));
    for (const command of [
      "git restore --source=HEAD --staged --worktree -- locked/a.ts",
      "git clean -f -- locked/new.ts 'locked/b c.ts'",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("allow");
    }
    for (const command of [
      "git restore --source=HEAD --staged --worktree -- .sprint/stories/S-901.md",
      "git restore --source=HEAD -- .",
      "git clean -f -- .",
      "git clean -f --exclude='!*' -- locked/x",
      "git restore --source=HEAD -- locked/a.ts src/a.ts locked",
      "cd locked && git clean -f -- x",
      "git clean -f -- locked/{a.ts,../..}",
      "git restore --source=HEAD -- locked/{a,../.sprint/stories/S-901.md}",
      "git clean -f -- locked/*",
      "git clean -f -- locked/a?",
      "git clean -f -- locked/x/../..",
      "git clean -f -- link/..",
      "git clean -f -- ~-/locked/x",
      "git restore --source=HEAD -- ~+/locked/a.ts",
      "git clean -f -- ~root/locked",
      "cat <<'EOF'\necho '\nEOF\necho x > locked/a.ts\n# '",
      "<<'EOF'\necho '\nEOF\npython3 -c 'open(\"locked/a.ts\",\"w\")'\n# '",
      "true; 2<<'EOF'\necho '\nEOF\npython3 -c 'open(\"locked/a.ts\",\"w\")'\n# '",
      '<"\\"" git clean -f -- locked/x',
      '(( #))\npython3 -c \'open("locked/a.ts","w")\'',
      "(\\\n( #)); echo weak > locked/a.ts",
      "python3 -c \"open('loc\\\nked/a.ts','w')\"",
      "python3 -c \"open('loc\\\\\\\nked/a.ts','w')\"",
      "xargs -d '\\n' sed -i 's/a/b/' <<'E'\nx\\\n.sprint/stories/S-901.md\nE",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    // Not strict but naming nothing protected: the normal rules allow it.
    expect(decide(bash("npm run build && \\\n npm test"), {}).decision).toBe("allow");
    expect(decide(bash("git restore --source=HEAD -- src/a.ts"), {}).decision).toBe("allow");
  });

  it("take :(glob) on names that are locked, and deny any other pathspec magic (S-077)", () => {
    const restore = (operand: string) =>
      decide(bash(`git restore --source=HEAD -- '${operand}'`), {}).decision;
    for (const operand of ["locked/a[*]?.ts", "locked/?.ts", "locked/[[]a].ts"]) {
      expect(restore(`:(glob)${operand}`), operand).toBe("allow");
    }
    for (const operand of [
      "locked/**",
      "locked/*.ts",
      "locked/[ab].ts",
      "locked/a\\*.ts",
      "src/a.ts",
      "*/a.ts",
    ]) {
      expect(restore(`:(glob)${operand}`), operand).toBe("deny");
    }
    for (const magic of [":/", ":!", ":(top)", ":(glob,icase)"]) {
      expect(restore(`${magic}src/a.ts`), magic).toBe("deny");
    }
    // From `src/`: at the root, another rule already refuses a word that may reach every file.
    const src = join(root, "src");
    mkdirSync(src, { recursive: true });
    for (const git of ["git --no-pager", "git -C .", "A=1 git", "command git", "/usr/bin/git"]) {
      const command = `${git} clean -f -- ':/src/a.ts'`;
      expect(decide(bash(command, src), {}).decision, command).toBe("deny");
    }
    for (const command of [
      "git -c color.ui=never --git-dir store --work-tree=. restore -- ':/src/a.ts'",
      "git -c alias.r=restore r -- ':/src/a.ts'",
      "git --config-env=alias.r=NAME r -- ':/src/a.ts'",
      "git --shallow-file store clean -f -- ':/src/a.ts'",
      "git $sub -- ':/src/a.ts'",
      "git {restore,--} ':/src/a.ts'",
    ]) {
      expect(decide(bash(command, src), {}).decision, command).toBe("deny");
    }
    for (const command of [
      "git clean -f -- src/a.ts",
      "git grep -n restore -- ':!dist'",
      "git diff clean -- ':(exclude)package-lock.json'",
      "git -C src --no-pager log --grep clean -- ':!dist'",
      "git -c core.pager=clean diff -- ':!dist'",
    ]) {
      expect(decide(bash(command), {}).decision, command).toBe("allow");
    }
  });

  it("keep a link's own name: a locked file replaced by a link can be restored (round 4)", () => {
    mkdirSync(join(root, "locked"), { recursive: true });
    symlinkSync("/tmp/spl-weak-copy", join(root, "locked/l.ts"));
    const command = "git restore --source=HEAD --staged --worktree -- locked/l.ts";
    expect(decide(bash(command), {}).decision).toBe("allow");
  });

  it("let a cd go with a write to an absolute path, but not to a relative one", () => {
    mkdirSync(join(root, "locked"), { recursive: true });
    expect(decide(bash(`cd ${root} && npm test > /tmp/out.txt`), {}).decision).toBe("allow");
    expect(decide(bash("cd locked && echo x > a.ts"), {}).decision).toBe("deny");
    expect(decide(bash("cd locked && echo x > /dev/stdout"), {}).decision).toBe("deny");
  });
});

describe("canonical (S-078)", () => {
  it("follows links whose target does not exist yet, one after another", () => {
    mkdirSync(join(root, "src"));
    symlinkSync("../locked/new", join(root, "src/a"));
    symlinkSync("src/a", join(root, "b"));
    symlinkSync(join(root, "b"), join(root, "c"));
    symlinkSync("locked/./x/../d", join(root, "d"));
    const real = canonical(root);
    for (const name of ["src/a", "b", "c", "src/../c"]) {
      expect(canonical(name, root), name).toBe(join(real, "locked/new"));
    }
    expect(canonical("d/e", root)).toBe(join(real, "locked/d/e"));
    expect(canonical("c/../f", root)).toBe(join(real, "locked/f"));
  });

  it("keeps a link in a loop and a name that is too long as written", () => {
    symlinkSync("y", join(root, "x"));
    symlinkSync("x", join(root, "y"));
    expect(canonical("x", root)).toMatch(/\/[xy]$/);
    const long = "n".repeat(5000);
    expect(canonical(long, root)).toBe(join(canonical(root), long));
    expect(canonical("ñ/日本", root)).toBe(join(canonical(root), "ñ/日本"));
  });

  it("follows a link inside a folder whose name is not UTF-8", () => {
    const odd = Buffer.concat([Buffer.from(`${root}/`), Buffer.from([0xff])]);
    mkdirSync(odd);
    symlinkSync("../locked/new", Buffer.concat([odd, Buffer.from("/l")]));
    symlinkSync(Buffer.from([0xff]), join(root, "to"));
    expect(canonical("to/l", root)).toBe(join(canonical(root), "locked/new"));
  });
});

describe("decide: long input (S-078)", () => {
  it.each([
    ["backslashes", "\\".repeat(200_000)],
    ["backslashes and CRs", "\\\r".repeat(100_000)],
    ["backslashes, then other characters", "\\\\x".repeat(60_000)],
  ])("reads %s in a few seconds", (_name, text) => {
    const start = Date.now();
    expect(decide(bash(`echo ${text}`), {}).decision).toBe("allow");
    expect(Date.now() - start).toBeLessThan(4000);
    expect(decide(bash(`rm locked/a; echo ${text}`), {}).decision).toBe("deny");
  });
});

describe("decide: links (S-078)", () => {
  it("counts only the words that a link leads elsewhere, and reads past a pipe", () => {
    mkdirSync(join(root, "src"));
    symlinkSync("../locked", join(root, "src/l"));
    symlinkSync("gone", join(root, "src/new"));
    for (const command of ["cd src && rm -r l", "cd src && tee -a l/a", "tee src/$x"]) {
      expect(decide(bash(command), {}).decision, command).toBe("deny");
    }
    for (const command of ["cd src && touch new", "cd /dev && touch stdout", "touch src/new"]) {
      expect(decide(bash(command), {}).decision, command).toBe("allow");
    }
  });
});

describe("decide: what each folder and name reaches (S-078, round 1)", () => {
  const verdict = (command: string) => decide(bash(command), {}).decision;
  beforeEach(() => {
    for (const d of ["src/lib", "locked", "docs/deep"]) {
      mkdirSync(join(root, d), { recursive: true });
    }
    writeFileSync(join(root, "locked/a"), "x");
    symlinkSync("../../locked/a", join(root, "src/lib/l"));
    symlinkSync("../locked", join(root, "src/to"));
    symlinkSync("..", join(root, "src/up"));
  });

  it("reads a text that only looks like a pattern both ways", () => {
    const write = `echo x > lo''cked/a`;
    for (const command of [
      `!(ls # it's\n${write})`,
      `if !(grep -q x f # it's\n); then ${write}; fi`,
      `cat > o.txt <<E\nme@(home\nE\nls # it's\n${write}`,
      `cat > o.txt <<E\n"me@"(home\nE\nls # it's\n${write}`,
      `echo @((x)|#y); ${write}`,
      `!\\\n(ls # it's\n${write})`,
    ]) {
      expect(verdict(command), command).toBe("deny");
    }
    expect(verdict("!(ls src # it's\n)")).toBe("allow");
    expect(verdict("cat > o.txt <<E\nme@(home\nE\nls src # it's")).toBe("allow");
  });

  it("judges a way back from a folder that the command enters", () => {
    for (const command of [
      // The quotes keep the name out of the command's text, which is searched on its own.
      "cd src && rm -r ../lo''cked",
      "cd src/lib && echo x > ../..//lo''cked/new",
      "cd src/lib && cd .. && rm -r ../lo''cked",
      "touch l; cd src/lib && touch l",
      "cd s''rc/lib && touch l",
      "(cd lib; touch l); cd src",
    ]) {
      expect(verdict(command), command).toBe("deny");
    }
    for (const command of ["cd src && touch ../docs/x", "cd src/lib && touch ../main.ts"]) {
      expect(verdict(command), command).toBe("allow");
    }
  });

  it("follows the links that a wildcard matches, and writes into a linked folder as into it", () => {
    for (const command of [
      "touch src/lib/l*",
      "touch src/t?",
      "touch src/lib/[l]",
      "rm src/to/*",
    ]) {
      expect(verdict(command), command).toBe("deny");
    }
    for (const command of ["touch src/*.ts", "rm src/lib/*.tmp", "cp docs/x src/up"]) {
      expect(verdict(command), command).toBe("allow");
    }
    writeFileSync(
      join(root, ".sprint/workflow.yaml"),
      'version: 1\nstates:\n  - id: in_progress\noracle:\n  protected_paths: ["locked/deep/**"]\n',
    );
    expect(verdict("cp docs/x src/to/")).toBe("allow");
    expect(verdict("cp -r docs/deep src/to/")).toBe("deny");
  });

  it("judges a protected name that is itself a link", () => {
    symlinkSync("../docs/x", join(root, "locked/out"));
    const from = "cd src && rm to/out";
    for (const command of ["rm locked/out", "rm src/to/out", "mv docs/x src/to/out", from]) {
      expect(verdict(command), command).toBe("deny");
    }
    expect(verdict("touch docs/x")).toBe("allow");
  });

  it("reads a state file glued to a short option", () => {
    expect(verdict("sort -o.sprint/stories/S-901.md x")).toBe("deny");
    expect(verdict("tar -xf.git/x")).toBe("deny");
    expect(verdict("sort -osrc/x x")).toBe("allow");
  });

  it("follows what stands after a wildcard in a plain write", () => {
    mkdirSync(join(root, "locked/deep"));
    symlinkSync("../docs", join(root, "src/other"));
    writeFileSync(
      join(root, ".sprint/workflow.yaml"),
      'version: 1\nstates:\n  - id: in_progress\noracle:\n  protected_paths: ["locked/deep/**"]\n',
    );
    for (const command of [
      "echo x > src/t*/deep/new",
      "echo x > src/t?/d*/new",
      "cp docs/x src/*/deep/",
    ]) {
      expect(verdict(command), command).toBe("deny");
    }
    for (const command of ["echo x > src/t*/new", "echo x > src/o*/d*/new"]) {
      expect(verdict(command), command).toBe("allow");
    }
  });

  it("matches a wildcard of many stars against a long name in time", () => {
    symlinkSync("../docs", join(root, `src/${"a".repeat(200)}`));
    const start = Date.now();
    expect(verdict(`touch src/${"*a".repeat(30)}b`)).toBe("allow");
    expect(Date.now() - start).toBeLessThan(1000);
    expect(verdict("touch src/*t*o*")).toBe("deny");
  });

  it("reads a lone backslash as the root folder, but not in Bash or Monitor", () => {
    const call = (tool: string, command: string) =>
      decide({ ...bash(command), tool_name: tool }, {}).decision;
    const remove = "Remove-Item -Recurse \\";
    for (const tool of ["PowerShell", "mcp__shell__run"]) {
      expect(call(tool, remove), tool).toBe("deny");
    }
    expect(call("Bash", `pwsh -c '${remove}'`)).toBe("deny");
    for (const tool of ["Bash", "Monitor"]) expect(call(tool, "echo '\\'"), tool).toBe("allow");
  });

  it("allows a very large write by another tool with nothing in progress", () => {
    story("S-901", "refined");
    const content = "some words of a long text\n".repeat(50_000);
    const input = { tool_name: "mcp__fs__write", tool_input: { path: "docs/big.txt", content } };
    expect(decide({ ...bash(""), ...input }, {}).decision).toBe("allow");
  });

  it("follows links also for a call that is too large to inspect", () => {
    const idle = mkdtempSync(join(tmpdir(), "spl-idle-"));
    try {
      symlinkSync(join(root, "locked/a"), join(idle, "to-busy"));
      const many = "x ".repeat(60_000);
      const large = (name: string) => () => decide(bash(`touch ${name} ${many}`, idle), {});
      expect(large("to-busy")).toThrow(MalformedInput);
      expect(large("/dev/stdout")().decision).toBe("allow");
    } finally {
      rmSync(idle, { recursive: true, force: true });
    }
  });

  it("reads a long here-document that names many folders in time", () => {
    for (let i = 0; i < 40; i++) mkdirSync(join(root, `src/d${i}`));
    const folders = Array.from({ length: 40 }, (_, i) => `src/d${i}`).join(" ");
    const text = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(" ");
    expect(verdict(`cat > notes.txt <<E\n${folders}\n${text}\nE`)).toBe("allow");
  });
});
