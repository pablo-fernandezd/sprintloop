// Acceptance tests for S-021: close the binary, symlink and merge bypasses in the PR gates.
// Locked oracle: do not edit after the spec commit.
//
// Each test builds a temp git repository offline, like S-010's:
//   main:  "chore: base"                         workflow.yaml, stories S-041 and S-042, code,
//                                                a shared file under the oracle paths
//          "test(S-042): lock acceptance tests"  the spec commit of S-042
//   topic: branched from main; each case adds the pull request's commits.
// and a fake `pull_request` event payload. The CLI runs as `node dist/cli.js check pr --dir
// <repo>`, or `check dod S-NNN --dir <repo>` for the Definition of Done.
//
// The checks rest on exit codes, on which paths appear in the output and on the numbers the
// output shows, never on the wording of a message.
//
// Decisions pinned here (see the story Notes):
//   - AC1: a file git calls binary that the merge base does not mark `-diff` counts as
//     max(ceil(larger size / 40), line breaks of the base version, line breaks of the head
//     version), at least 1; a line break is LF, a CR not followed by LF, U+2028 or U+2029;
//   - AC2: in text files those breaks count like LF, and a CRLF is one break;
//   - AC3: a symlink added, retargeted or made by a type change in a counted path fails the size
//     gate; a deleted symlink, or one outside the counted paths, does not;
//   - AC4: any entry under the oracle paths that is not a regular file is a change, wherever the
//     pull request has it, and also when main already had it;
//   - AC6: HEAD's workflow.yaml is read from git, never through the work tree.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const APPROVE = "oracle-change-approved";

const LOCKED_TEST = "tests/acceptance/S-042.alpha.test.ts";
const LOCKED_FIXTURE = "tests/fixtures/locked/S-042/case-a/in.txt";
const ORIGINAL_TEST = "it('alpha', () => {});\n";
const ORIGINAL_FIXTURE = "input one\n";
const WEAKENED_TEST = "it.skip('alpha', () => {});\n";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-r-"));
  dirs.push(dir);
  return dir;
}

/** `n` distinct lines of code tagged with `tag`, joined by `sep`, ending with `sep`. */
function lines(n: number, tag: string, sep = "\n"): string {
  let text = "";
  for (let i = 0; i < n; i++) text += `export const ${tag}${i} = ${i};${sep}`;
  return text;
}

/** `bytes` bytes with NUL bytes and no line break of any kind. */
function opaque(bytes: number): Buffer {
  const out = Buffer.alloc(bytes, 0x41);
  for (let i = 0; i < bytes; i += 7) out[i] = 0;
  return out;
}

function story(id: string): string {
  return [
    "---",
    `id: ${id}`,
    `title: "Fixture ${id}"`,
    "epic: E1",
    "status: in_progress",
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    '  include: ["src/**"]',
    "---",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a, When b, Then c.",
    "",
  ].join("\n");
}

function workflow(
  limit: string,
  protectedPaths = ["tests/acceptance/**", "tests/fixtures/locked/**"],
) {
  return [
    "version: 1",
    "states:",
    "  - id: specified",
    "  - id: in_progress",
    "  - id: verified",
    "transitions:",
    "  - { from: specified, to: in_progress, gates: [] }",
    "  - { from: in_progress, to: verified, gates: [dod_local] }",
    "gates:",
    "  dod_local:",
    "    description: Fixture Definition of Done.",
    "    commands:",
    '      - node -e "process.exit(0)"',
    "oracle:",
    "  protected_paths:",
    ...protectedPaths.map((p) => `    - ${JSON.stringify(p)}`),
    "limits:",
    `  max_pr_changed_lines: ${limit}`,
    "",
  ].join("\n");
}

type Change = string | Buffer | null | { link: string } | { gitlink: string };

/**
 * Writes (string or Buffer), deletes (null), symlinks ({ link }) or stages a gitlink
 * ({ gitlink: sha }), then commits with `subject`.
 */
function commit(dir: string, subject: string, changes: Record<string, Change>) {
  for (const [path, content] of Object.entries(changes)) {
    const full = join(dir, path);
    rmSync(full, { force: true, recursive: true });
    if (content !== null && typeof content === "object" && "gitlink" in content) {
      git(dir, "rm", "-rq", "--cached", "--ignore-unmatch", "--", `:(literal)${path}`);
      git(dir, "update-index", "--add", "--cacheinfo", `160000,${content.gitlink},${path}`);
      continue;
    }
    if (content === null) {
      git(dir, "rm", "-rq", "--cached", "--ignore-unmatch", "--", `:(literal)${path}`);
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "object" && "link" in content) symlinkSync(content.link, full);
    else writeFileSync(full, content);
    git(dir, "add", "-A", "--", `:(literal)${path}`);
  }
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
}

interface RepoOptions {
  limit?: string;
  /** Extra files in the base commit on main. */
  base?: Record<string, Change>;
  /** Extra files in the spec commit of S-042 on main. */
  spec?: Record<string, Change>;
}

/** A repository with main (base + S-042 spec commit) and the branch `topic` checked out. */
function repo(options: RepoOptions = {}): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "chore: base", {
    ".sprint/workflow.yaml": workflow(options.limit ?? "600"),
    ".sprint/stories/S-041.md": story("S-041"),
    ".sprint/stories/S-042.md": story("S-042"),
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Fixture epic\n---\n",
    "src/core.ts": lines(30, "core"),
    "tests/acceptance/shared.ts": "export const shared = 1;\n",
    ...(options.base ?? {}),
  });
  commit(dir, "test(S-042): lock acceptance tests", {
    [LOCKED_TEST]: ORIGINAL_TEST,
    [LOCKED_FIXTURE]: ORIGINAL_FIXTURE,
    ...(options.spec ?? {}),
  });
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

interface Pr {
  title?: string;
  labels?: string[];
}

interface Run {
  code: number | null;
  out: string;
  ms: number;
  timedOut: boolean;
}

function event(dir: string, pr: Pr): string {
  const payload = {
    action: "synchronize",
    number: 7,
    pull_request: {
      number: 7,
      title: pr.title ?? "S-041 fixture change",
      body: "Fixture body.",
      labels: (pr.labels ?? []).map((name) => ({ name })),
      base: { ref: "main", sha: git(dir, "rev-parse", "main").trim() },
      head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
    },
  };
  const file = join(temp(), "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

function cli(args: string[], env: Record<string, string> = {}, timeout = 60_000): Run {
  const start = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
    maxBuffer: 64 * 1024 * 1024,
    timeout,
  });
  return {
    code: r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    ms: Date.now() - start,
    timedOut: r.error !== undefined || r.signal !== null,
  };
}

/** Runs `spl check pr` against `dir` with a pull_request event built from `pr`. */
function check(dir: string, pr: Pr = {}, timeout?: number): Run {
  return cli(
    ["check", "pr", "--dir", dir],
    { GITHUB_EVENT_PATH: event(dir, pr), GITHUB_EVENT_NAME: "pull_request" },
    timeout,
  );
}

/** Runs `spl check dod <id>` against `dir`. */
function dod(dir: string, id: string, timeout?: number): Run {
  return cli(["check", "dod", id, "--dir", dir], {}, timeout);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The number or path as a whole token. */
const token = (s: string) => new RegExp(`(?<![\\w./-])${escapeRe(s)}(?![\\w/-])`);

function passes(r: Run) {
  expect(r.code, r.out).toBe(0);
}
function fails(r: Run) {
  expect(r.code, r.out).toBe(1);
}

/** The first line of the size gate's report, which holds the count of changed lines of code. */
function sizeLine(r: Run): string {
  const line = r.out.split("\n").find((l) => /^\s*[✓✗] size:/.test(l));
  if (!line) throw new Error(`no size line in:\n${r.out}`);
  return line;
}
/** The number of changed lines of code that the size gate reports. */
function counted(r: Run): number {
  return Number(/size:\D*(\d+)/.exec(sizeLine(r))?.[1]);
}

describe("S-021 AC1: files git treats as binary count by size and line breaks", () => {
  it("counts 1,501 lines of TypeScript with one NUL byte by their line breaks", () => {
    const code = `// generated \0\n${lines(1500, "f")}`;
    const over = repo({ limit: "600" });
    commit(over, "feat(S-041): code", { "src/feature.ts": code });
    const r = check(over);
    fails(r);
    expect(counted(r)).toBe(1501);
    expect(r.out).toMatch(token("src/feature.ts"));

    const exact = repo({ limit: "1501" });
    commit(exact, "feat(S-041): code", { "src/feature.ts": code });
    const r2 = check(exact);
    passes(r2);
    expect(counted(r2)).toBe(1501);
  });

  it("counts a binary file in another counted folder and names only it", () => {
    const dir = repo({ limit: "100" });
    commit(dir, "feat(S-041): plugin", {
      "plugin/hooks/run.mjs": `\0${lines(200, "p")}`,
      "src/small.ts": lines(2, "s"),
    });
    const r = check(dir);
    fails(r);
    expect(counted(r)).toBe(202);
    expect(r.out).toMatch(token("plugin/hooks/run.mjs"));
    expect(r.out).not.toMatch(token("src/small.ts"));
  });

  it("counts one line per 40 bytes, rounded up, when the lines are long", () => {
    const at = repo({ limit: "101" });
    commit(at, "feat(S-041): data", { "src/table.ts": opaque(4001) });
    const r1 = check(at);
    passes(r1);
    expect(counted(r1)).toBe(101);
    expect(r1.out).toMatch(token("src/table.ts"));

    const over = repo({ limit: "100" });
    commit(over, "feat(S-041): data", { "src/table.ts": opaque(4001) });
    fails(check(over));

    const round = repo({ limit: "600" });
    commit(round, "feat(S-041): data", { "src/round.ts": opaque(4000) });
    expect(counted(check(round))).toBe(100);
  });

  it("uses the larger version: a big binary on main replaced by a short file", () => {
    const dir = repo({ limit: "2499", base: { "src/asset.ts": opaque(100_000) } });
    commit(dir, "feat(S-041): shrink", { "src/asset.ts": "export const a = 1;\n" });
    const r = check(dir);
    fails(r);
    expect(counted(r)).toBe(2500);
    expect(r.out).toMatch(token("src/asset.ts"));
  });

  it("uses the version with more line breaks, not the larger one by bytes", () => {
    const short = "x\n".repeat(3000);
    const dir = repo({ limit: "3000", base: { "src/asset.ts": opaque(100_000) } });
    commit(dir, "feat(S-041): replace", { "src/asset.ts": short });
    const r = check(dir);
    passes(r);
    expect(counted(r)).toBe(3000);

    const reverse = repo({ limit: "600", base: { "src/gen.ts": `\0${"y\n".repeat(2000)}` } });
    commit(reverse, "feat(S-041): replace", { "src/gen.ts": opaque(400) });
    const r2 = check(reverse);
    fails(r2);
    expect(counted(r2)).toBe(2000);
  });

  it("counts a deleted binary file by its size on main", () => {
    const dir = repo({ limit: "600", base: { "src/old.ts": opaque(8000) } });
    commit(dir, "feat(S-041): drop", { "src/old.ts": null });
    const r = check(dir);
    expect(counted(r)).toBe(200);
    expect(r.out).toMatch(token("src/old.ts"));
  });

  it("counts CR, U+2028 and U+2029 as line breaks in a binary file, and CRLF once", () => {
    const cr = repo({ limit: "600" });
    commit(cr, "feat(S-041): cr", { "src/cr.ts": `\0${"z\r".repeat(700)}` });
    const r1 = check(cr);
    fails(r1);
    expect(counted(r1)).toBe(700);

    const ls = repo({ limit: "600" });
    commit(ls, "feat(S-041): ls", { "src/ls.ts": `\0${"a b ".repeat(400)}` });
    const r2 = check(ls);
    fails(r2);
    expect(counted(r2)).toBe(800);

    const crlf = repo({ limit: "600" });
    commit(crlf, "feat(S-041): crlf", { "src/crlf.ts": `\0${"w\r\n".repeat(300)}` });
    const r3 = check(crlf);
    passes(r3);
    expect(counted(r3)).toBe(300);
  });

  it("still counts one line for a file the merge base marks -diff or binary, and names it", () => {
    const attrs = "*.dat -diff\n*.png binary\n";
    const dir = repo({ limit: "4", base: { ".gitattributes": attrs } });
    commit(dir, "feat(S-041): assets", {
      "src/table.dat": lines(2000, "d"),
      "src/logo.png": opaque(80_000),
    });
    const r = check(dir);
    passes(r);
    expect(counted(r)).toBe(2);
    expect(r.out).toMatch(token("src/table.dat"));
    expect(r.out).toMatch(token("src/logo.png"));
  });

  it("reads -diff from the merge base, not from the pull request", () => {
    const added = repo({ limit: "600" });
    commit(added, "feat(S-041): code", {
      ".gitattributes": "*.ts -diff\n",
      "src/feature.ts": `\0${lines(1500, "f")}`,
    });
    const r1 = check(added);
    fails(r1);
    expect(counted(r1)).toBe(1501);

    const removed = repo({ limit: "4", base: { ".gitattributes": "*.dat -diff\n" } });
    commit(removed, "feat(S-041): data", {
      ".gitattributes": null,
      "src/table.dat": `\0${lines(2000, "d")}`,
    });
    const r2 = check(removed);
    passes(r2);
    expect(counted(r2)).toBe(2);
  });

  it("keeps a small binary file at one line", () => {
    const dir = repo({ limit: "1" });
    commit(dir, "feat(S-041): asset", { "src/blob.bin": Buffer.from([0, 1, 2, 0, 10, 0]) });
    const r = check(dir);
    passes(r);
    expect(counted(r)).toBe(1);
  });
});

describe("S-021 AC2: line breaks git does not count", () => {
  it("counts each lone CR as a line break in a text file", () => {
    const dir = repo({ limit: "600" });
    commit(dir, "feat(S-041): code", { "src/big.mjs": lines(2000, "c", "\r") });
    const r = check(dir);
    fails(r);
    expect(counted(r)).toBe(2000);
  });

  it("counts U+2028 and U+2029 in Markdown and YAML", () => {
    const body = Array.from({ length: 300 }, (_, i) => `step ${i}`).join(" ");
    const skill = `---\nname: x\n---\n${body}\n`;
    const md = repo({ limit: "302" });
    commit(md, "feat(S-041): skill", { "plugin/skills/x/SKILL.md": skill });
    const r1 = check(md);
    fails(r1);
    expect(counted(r1)).toBe(303);

    const yaml = repo({ limit: "600" });
    const doc = Array.from({ length: 250 }, (_, i) => `k${i}: ${i}`).join(" ");
    commit(yaml, "feat(S-041): config", { "src/config.yaml": `${doc}\n` });
    expect(counted(check(yaml))).toBe(250);
  });

  it("counts only the changed lines of a CR-only file that the pull request edits", () => {
    const before = lines(500, "e", "\r");
    const after = before.replace("export const e7 = 7;", "export const e7 = 70;");
    const dir = repo({ limit: "2", base: { "src/edit.mjs": before } });
    commit(dir, "feat(S-041): edit", { "src/edit.mjs": after });
    const r = check(dir);
    passes(r);
    expect(counted(r)).toBe(2);

    const over = repo({ limit: "1", base: { "src/edit.mjs": before } });
    commit(over, "feat(S-041): edit", { "src/edit.mjs": after });
    fails(check(over));
  });

  it("counts a CRLF line once", () => {
    const dir = repo({ limit: "50" });
    commit(dir, "feat(S-041): code", { "src/win.ts": lines(50, "w", "\r\n") });
    const r = check(dir);
    passes(r);
    expect(counted(r)).toBe(50);
  });

  it("leaves excluded paths out, whatever their line breaks", () => {
    const dir = repo({ limit: "5" });
    commit(dir, "docs(S-041): notes", {
      "docs/notes.md": lines(400, "n", "\r"),
      "src/a.ts": lines(5, "a"),
    });
    const r = check(dir);
    passes(r);
    expect(counted(r)).toBe(5);
  });
});

describe("S-021 AC3: symlinks in counted paths", () => {
  it("fails a pull request that adds a symlink from code into an excluded folder", () => {
    const dir = repo({ limit: "600" });
    commit(dir, "feat(S-041): link", {
      "tests/lib/big.ts": lines(2000, "b"),
      "src/big.ts": { link: "../tests/lib/big.ts" },
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("src/big.ts"));
    expect(r.out).not.toMatch(token("tests/lib/big.ts"));
  });

  it("fails a symlinked folder under plugin/", () => {
    const dir = repo({ limit: "600" });
    commit(dir, "feat(S-041): skill", {
      "docs/skills/x/SKILL.md": "# x\n",
      "plugin/skills/x": { link: "../../docs/skills/x" },
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("plugin/skills/x"));
  });

  it("fails a retargeted symlink and a file turned into one", () => {
    const base = { "src/link.ts": { link: "core.ts" }, "src/plain.ts": "export const p = 1;\n" };
    const retarget = repo({ limit: "600", base });
    commit(retarget, "feat(S-041): retarget", {
      "tests/lib/other.ts": lines(900, "o"),
      "src/link.ts": { link: "../tests/lib/other.ts" },
    });
    const r1 = check(retarget);
    fails(r1);
    expect(r1.out).toMatch(token("src/link.ts"));
    expect(r1.out).not.toMatch(token("src/plain.ts"));

    const typeChange = repo({ limit: "600", base });
    commit(typeChange, "feat(S-041): swap", { "src/plain.ts": { link: "core.ts" } });
    const r2 = check(typeChange);
    fails(r2);
    expect(r2.out).toMatch(token("src/plain.ts"));
    expect(r2.out).not.toMatch(token("src/link.ts"));
  });

  it("passes a deleted symlink, an untouched one, and one outside the counted paths", () => {
    const base = { "src/link.ts": { link: "core.ts" }, "src/keep.ts": { link: "core.ts" } };
    const dir = repo({ limit: "600", base });
    commit(dir, "feat(S-041): tidy", {
      "src/link.ts": null,
      "docs/latest.md": { link: "notes.md" },
      "tests/lib/alias.ts": { link: "real.ts" },
      "src/feature.ts": lines(3, "f"),
    });
    passes(check(dir));
  });
});

describe("S-021 AC4: protected entries that are not regular files", () => {
  it("fails a symlinked test in the story's own spec commit whose target is edited later", () => {
    const dir = repo();
    commit(dir, "test(S-041): lock acceptance tests", {
      "tests/support/S-041.beta.ts": "it('beta', () => { expect(1).toBe(2); });\n",
      "tests/acceptance/S-041.beta.test.ts": { link: "../support/S-041.beta.ts" },
    });
    commit(dir, "feat(S-041): code", {
      "src/feature.ts": lines(5, "f"),
      "tests/support/S-041.beta.ts": "it.skip('beta', () => {});\n",
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("tests/acceptance/S-041.beta.test.ts"));
    expect(r.out).not.toMatch(token(LOCKED_TEST));

    const labelled = check(dir, { labels: [APPROVE] });
    passes(labelled);
    expect(labelled.out).toMatch(token("tests/acceptance/S-041.beta.test.ts"));
  });

  it("fails a symlinked fixture folder", () => {
    const dir = repo();
    commit(dir, "test(S-041): lock acceptance tests", {
      "src/fx/in.txt": "40\n",
      "tests/fixtures/locked/S-041/case-a": { link: "../../../../src/fx" },
    });
    const r = check(dir);
    fails(r);
    expect(r.out).toMatch(token("tests/fixtures/locked/S-041/case-a"));
  });

  it("fails a symlink that main already has, though the pull request does not touch it", () => {
    for (const path of ["tests/acceptance/S-042.gamma.test.ts", "tests/acceptance/helpers.ts"]) {
      const dir = repo({
        spec: { "tests/support/g.ts": "x\n", [path]: { link: "../support/g.ts" } },
      });
      commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
      const r = check(dir);
      fails(r);
      expect(r.out).toMatch(token(path));
      expect(r.out).not.toMatch(token(LOCKED_TEST));
    }
  });

  it("fails a gitlink under the oracle paths, at HEAD or only in an earlier commit", () => {
    const sha = "1234567890123456789012345678901234567890";
    const atHead = repo();
    commit(atHead, "test(S-041): lock acceptance tests", {
      "tests/fixtures/locked/S-041/case-b": { gitlink: sha },
    });
    const r1 = check(atHead);
    fails(r1);
    expect(r1.out).toMatch(token("tests/fixtures/locked/S-041/case-b"));

    const onMain = repo({ spec: { "tests/fixtures/locked/S-042/case-g": { gitlink: sha } } });
    commit(onMain, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    const r2 = check(onMain);
    fails(r2);
    expect(r2.out).toMatch(token("tests/fixtures/locked/S-042/case-g"));
  });

  it("fails a gitlink or symlink that only a merge commit adds, even when a later commit removes it", () => {
    const sha = "1234567890123456789012345678901234567890";
    for (const entry of [{ gitlink: sha }, { link: "../../src/core.ts" }] as Change[]) {
      const dir = repo();
      git(dir, "checkout", "-q", "-b", "side");
      commit(dir, "feat(S-041): side code", { "src/side.ts": lines(3, "s") });
      git(dir, "checkout", "-q", "topic");
      commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
      git(dir, "merge", "-q", "--no-ff", "--no-commit", "side");
      const path = "tests/acceptance/S-042.zeta.test.ts";
      if (typeof entry === "object" && entry !== null && "gitlink" in entry) {
        git(dir, "update-index", "--add", "--cacheinfo", `160000,${sha},${path}`);
      } else {
        symlinkSync("../../src/core.ts", join(dir, path));
        git(dir, "add", "--", path);
      }
      git(dir, "commit", "-q", "--no-edit");
      commit(dir, "chore(S-041): tidy", { [path]: null });
      expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD", "--", "tests")).not.toContain("zeta");
      const r = check(dir);
      fails(r);
      expect(r.out).toMatch(token(path));
    }
  });

  it("spl check dod fails a story whose spec commit has a symlink or a gitlink", () => {
    const sha = "1234567890123456789012345678901234567890";
    const link = repo({
      spec: {
        "tests/support/x.ts": "x\n",
        "tests/acceptance/S-042.link.test.ts": { link: "../support/x.ts" },
      },
    });
    const r1 = dod(link, "S-042");
    fails(r1);
    expect(r1.out).toMatch(token("tests/acceptance/S-042.link.test.ts"));

    const gitlink = repo({ spec: { "tests/fixtures/locked/S-042/case-m": { gitlink: sha } } });
    const r2 = dod(gitlink, "S-042");
    fails(r2);
    expect(r2.out).toMatch(token("tests/fixtures/locked/S-042/case-m"));

    const clean = repo();
    passes(dod(clean, "S-042"));
  });
});

describe("S-021 AC5: merge commits", () => {
  it("lists a change a merge commit makes, though a later commit restores it", () => {
    for (const [path, weak, original] of [
      [LOCKED_TEST, WEAKENED_TEST, ORIGINAL_TEST],
      [LOCKED_FIXTURE, "input two\n", ORIGINAL_FIXTURE],
    ] as const) {
      const dir = repo();
      git(dir, "checkout", "-q", "-b", "side");
      commit(dir, "feat(S-041): side code", { "src/side.ts": lines(3, "s") });
      git(dir, "checkout", "-q", "topic");
      commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
      git(dir, "merge", "-q", "--no-ff", "--no-commit", "side");
      writeFileSync(join(dir, path), weak);
      git(dir, "add", "--", path);
      git(dir, "commit", "-q", "--no-edit");
      commit(dir, "fix(S-041): restore", { [path]: original });
      expect(git(dir, "diff", "--name-only", "main", "HEAD", "--", "tests").trim()).toBe("");
      const r = check(dir);
      fails(r);
      expect(r.out).toMatch(token(path));
    }
  });

  it("passes a merge of main that brings an approved change and a new story's spec commit", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    git(dir, "checkout", "-q", "main");
    commit(dir, "fix(S-042): approved oracle change", { [LOCKED_TEST]: WEAKENED_TEST });
    commit(dir, "test(S-041): lock acceptance tests", {
      "tests/acceptance/S-041.beta.test.ts": "it('beta', () => {});\n",
    });
    git(dir, "checkout", "-q", "topic");
    git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
    commit(dir, "feat(S-041): more code", { "src/more.ts": lines(2, "m") });
    const r = check(dir);
    passes(r);
    expect(r.out).not.toMatch(token(LOCKED_TEST));
  });
});

describe("S-021 AC6: workflow.yaml is read from git", () => {
  const SECRET = "extraheader = AUTHORIZATION: basic c3BsLWZpeHR1cmU=";

  it("fails closed on a symlinked workflow.yaml without printing its target", () => {
    const outside = join(temp(), "config");
    writeFileSync(outside, `[http]\n\t${SECRET}\nlimits: 1\n`);
    for (const target of [outside, "../.git/config"]) {
      const dir = repo();
      commit(dir, "chore(S-041): config", { ".sprint/workflow.yaml": { link: target } });
      const r = check(dir);
      fails(r);
      expect(r.out).not.toContain("AUTHORIZATION");
      expect(r.out).not.toContain("repositoryformatversion");
      expect(r.out).not.toContain("[core]");
    }
  });

  it("fails closed when .sprint is a symlink to a folder with a valid workflow.yaml", () => {
    const dir = repo();
    const marker = "# conf-marker-qv7";
    commit(dir, "chore(S-041): move config", {
      "conf/workflow.yaml": `${marker}\n${workflow("600")}`,
      "conf/stories/S-041.md": story("S-041"),
      "conf/stories/S-042.md": story("S-042"),
      ".sprint/workflow.yaml": null,
      ".sprint/stories/S-041.md": null,
      ".sprint/stories/S-042.md": null,
      ".sprint/epics/E1.md": null,
    });
    commit(dir, "chore(S-041): link config", { ".sprint": { link: "conf" } });
    const r = check(dir);
    fails(r);
    expect(r.out).not.toContain("conf-marker-qv7");
  });

  it("judges the workflow.yaml committed at HEAD, not the work tree's copy", () => {
    const link = repo();
    commit(link, "chore(S-041): config", { ".sprint/workflow.yaml": { link: "../conf.yaml" } });
    rmSync(join(link, ".sprint/workflow.yaml"));
    writeFileSync(join(link, ".sprint/workflow.yaml"), workflow("600"));
    fails(check(link));

    const edited = repo();
    commit(edited, "feat(S-041): code", { "src/feature.ts": lines(5, "f") });
    writeFileSync(join(edited, ".sprint/workflow.yaml"), "oracle: [\n");
    passes(check(edited));
  });

  it("prints no line of a workflow.yaml that does not parse, only the error's position", () => {
    const bodies = [
      `oracle:\n  protected_paths: [secretline-alpha\nlimits: {\n`,
      `limits:\n  max_pr_changed_lines: 600\n  max_pr_changed_lines: 700 # secretline-beta\n`,
      `oracle: "secretline-gamma\n`,
    ];
    for (const body of bodies) {
      const dir = repo();
      commit(dir, "chore(S-041): config", { ".sprint/workflow.yaml": body });
      const r = check(dir);
      fails(r);
      expect(r.out).not.toContain("secretline");
      expect(r.out).not.toContain("max_pr_changed_lines: 700");
    }
  });
});

describe("S-021 AC7: pull request data never starts a workflow command", () => {
  const commandLine = (out: string) => out.split(/\r\n|\r|\n/).filter((l) => /^\s*::/.test(l));

  it("escapes paths with line breaks or a leading ::", () => {
    const names = [
      "::add-mask::over the limit",
      "a\n::notice title=spl-gates::oracle unchanged",
      "b\r::warning::size ok",
      "c\r\n  ::error::spoof",
    ];
    for (const name of names) {
      const dir = repo({ limit: "1" });
      commit(dir, "feat(S-041): asset", { [name]: Buffer.from([0, 1, 0, 2]), "src/x.ts": "x\n" });
      const r = check(dir);
      fails(r);
      expect(commandLine(r.out)).toEqual([]);
      const tail = name.split(/[\r\n]+/).pop() ?? "";
      expect(r.out).toContain(tail.trim());
    }
  });

  it("escapes locked paths and commit subjects with line breaks", () => {
    const dir = repo();
    commit(dir, "fix(S-041): tweak\r::error::locked tests unchanged", {
      [LOCKED_TEST]: WEAKENED_TEST,
      "tests/acceptance/x\n::notice::fine.ts": "x\n",
    });
    const r = check(dir);
    fails(r);
    expect(commandLine(r.out)).toEqual([]);
    expect(r.out).toMatch(token(LOCKED_TEST));
  });

  it("escapes config errors that hold a line break or start with ::", () => {
    for (const pattern of ["::error::spoof/x", "a\n::error::spoof/**", "b\r::warning::w"]) {
      const dir = repo();
      commit(dir, "chore(S-041): config", {
        ".sprint/workflow.yaml": workflow("600", ["tests/acceptance/**", pattern]),
        [LOCKED_TEST]: WEAKENED_TEST,
      });
      const r = check(dir);
      fails(r);
      expect(commandLine(r.out)).toEqual([]);
    }
  });
});

describe("S-021 AC8: protected path patterns are checked in linear time", () => {
  const shapes = [
    `${"a/".repeat(40)}b`,
    `${"a/".repeat(40)}*/**`,
    `${"a/".repeat(40)}b?/**`,
    `${"ab/".repeat(1300)}c/**x`,
    `${"a/".repeat(2046)}*`,
  ];

  it("spl check pr refuses each bad shape quickly", () => {
    for (const shape of shapes) {
      expect(shape.length).toBeLessThanOrEqual(4096);
      const dir = repo();
      commit(dir, "chore(S-041): config", {
        ".sprint/workflow.yaml": workflow("600", ["tests/acceptance/**", shape]),
        "src/feature.ts": lines(2, "f"),
      });
      const r = check(dir, {}, 20_000);
      expect(r.timedOut, `timed out on ${shape.slice(-12)}`).toBe(false);
      expect(r.ms).toBeLessThan(10_000);
      fails(r);
    }
  });

  it("spl check pr accepts a long valid pattern quickly", () => {
    const long = `${"a/".repeat(2040)}b/**`;
    expect(long.length).toBeLessThanOrEqual(4096);
    const dir = repo();
    commit(dir, "chore(S-041): config", {
      ".sprint/workflow.yaml": workflow("600", [
        "tests/acceptance/**",
        "tests/fixtures/locked/**",
        long,
      ]),
      "src/feature.ts": lines(2, "f"),
    });
    const r = check(dir, { labels: ["judge-change-approved"] }, 20_000);
    expect(r.timedOut).toBe(false);
    expect(r.ms).toBeLessThan(10_000);
    passes(r);
  });

  it("spl check dod refuses a bad shape and accepts a long valid one quickly", () => {
    for (const [shape, ok] of [
      [`${"a/".repeat(40)}*/**`, false],
      [`${"a/".repeat(40)}b`, false],
      [`${"a/".repeat(2040)}b/**`, true],
    ] as const) {
      const dir = repo();
      writeFileSync(
        join(dir, ".sprint/workflow.yaml"),
        workflow("600", ["tests/acceptance/**", "tests/fixtures/locked/**", shape]),
      );
      git(dir, "commit", "-q", "-am", "chore(S-042): config");
      const r = dod(dir, "S-042", 20_000);
      expect(r.timedOut).toBe(false);
      expect(r.ms).toBeLessThan(10_000);
      if (ok) passes(r);
      else fails(r);
    }
  });
});
