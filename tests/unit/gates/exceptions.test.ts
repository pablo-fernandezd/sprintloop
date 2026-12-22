import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readApprovedExceptions, transitionException } from "../../../src/gates/exceptions.js";

const STATES = ["in_progress", "merged"];
const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Unit",
  GIT_AUTHOR_EMAIL: "unit@example.invalid",
  GIT_COMMITTER_NAME: "Unit",
  GIT_COMMITTER_EMAIL: "unit@example.invalid",
};
const savedEnv = { ...process.env };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.env = { ...savedEnv };
});

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

function commit(dir: string, files: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
}

const record = (id: string, story = "S-001") =>
  `---\nid: ${id}\nstory: ${story}\nrule: status_transition\ncase: { from: in_progress, to: merged }\napproved_by: A person\napproved_on: 2026-01-02\napproved_in: https://example.invalid/${id}\n---\n`;
const at = (id: string, sub = "") => `${sub}.sprint/exceptions/${id}.md`;

function repo(branch = "main"): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-exc-"));
  dirs.push(dir);
  process.env = { ...ENV };
  git(dir, "init", "-q", "-b", branch);
  commit(dir, { "a.txt": "a\n" });
  return dir;
}

const ids = (dir: string) => {
  const r = readApprovedExceptions(dir, STATES);
  return r.ok ? r.records.map((x) => x.id) : r.message;
};

describe("readApprovedExceptions", () => {
  it("prefers origin/HEAD's target to origin/main and main", () => {
    const dir = repo();
    const remote = mkdtempSync(join(tmpdir(), "spl-exc-remote-"));
    dirs.push(remote);
    git(remote, "init", "-q", "--bare");
    git(dir, "remote", "add", "origin", remote);
    git(dir, "checkout", "-q", "-b", "trunk");
    commit(dir, { [at("X-001")]: record("X-001") });
    git(dir, "push", "-q", "origin", "main", "trunk");
    git(dir, "fetch", "-q", "origin");
    expect(ids(dir)).toEqual([]);
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    expect(ids(dir)).toEqual(["X-001"]);
  });

  it("reads a project in a subfolder and shows its paths from the project root", () => {
    const dir = repo();
    commit(dir, { [at("X-001", "app/")]: record("X-001"), [at("X-002")]: record("X-002") });
    git(dir, "checkout", "-q", "-b", "work");
    commit(dir, { [at("X-001", "app/")]: null });
    const r = readApprovedExceptions(join(dir, "app"), STATES);
    expect(r.ok && r.records.map((x) => x.id)).toEqual(["X-001"]);
    expect(r.ok && r.notes).toEqual([
      'ignored: ".sprint/exceptions/X-001.md" is not on the default branch ' +
        `(main at ${git(dir, "rev-parse", "--short=7", "main")}) as it is here; only records merged there count`,
    ]);
  });

  it("skips other files and folders, and fails on a record that is not a regular file", () => {
    const dir = repo();
    commit(dir, { ".sprint/exceptions/README.txt": "x", [at("X-001")]: record("X-001") });
    commit(dir, { ".sprint/exceptions/old/X-002.md": record("X-002") });
    expect(ids(dir)).toEqual(["X-001"]);
    symlinkSync("X-001.md", join(dir, at("X-003")));
    commit(dir, {});
    expect(ids(dir)).toMatch(/X-003\.md on main at \w{7} is not a regular file/);
  });

  it("fails on a record whose id differs from its file name", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-002") });
    expect(ids(dir)).toContain("id must match the file name");
  });

  it("fails outside a git repository and in a shallow clone", () => {
    const plain = mkdtempSync(join(tmpdir(), "spl-exc-plain-"));
    dirs.push(plain);
    expect(readApprovedExceptions(plain, STATES).ok).toBe(false);
    const dir = repo();
    commit(dir, { "b.txt": "b\n" });
    const clone = mkdtempSync(join(tmpdir(), "spl-exc-clone-"));
    dirs.push(clone);
    git(clone, "clone", "-q", "--depth", "1", `file://${dir}`, "c");
    expect(ids(join(clone, "c"))).toContain("shallow");
  });
});

describe("transitionException", () => {
  it("finds only the exact story and transition, and says why it found none", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-001") });
    expect(transitionException(dir, STATES, "S-001", "in_progress", "merged").record?.id).toBe(
      "X-001",
    );
    expect(transitionException(dir, STATES, "S-002", "in_progress", "merged").record).toBe(
      undefined,
    );
    expect(transitionException(dir, STATES, "S-001", "merged", "in_progress").lines).toEqual([]);
    const none = repo("trunk");
    expect(transitionException(none, STATES, "S-001", "in_progress", "merged").lines).toEqual([
      "approved exceptions not read: no default branch (origin/HEAD, origin/main or main)",
    ]);
  });
});

describe("readApprovedExceptions: the default branch's tip and refs", () => {
  const stale = (dir: string) => {
    const r = readApprovedExceptions(dir, STATES);
    return r.ok ? { ids: r.records.map((x) => x.id), notes: r.notes } : r.message;
  };

  it("ignores a record that a merged branch added and removed again", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "-b", "side");
    commit(dir, { [at("X-009")]: record("X-009") });
    const added = git(dir, "rev-parse", "HEAD");
    commit(dir, { [at("X-009")]: null });
    git(dir, "checkout", "-q", "main");
    git(dir, "merge", "-q", "--no-ff", "--no-edit", "side");
    git(dir, "checkout", "-q", "-b", "work", added);
    const r = stale(dir);
    expect(typeof r === "object" && r.ids).toEqual([]);
    expect(typeof r === "object" && r.notes.join("\n")).toMatch(
      /ignored: "\.sprint\/exceptions\/X-009\.md" at the merge base .* not on the tip of main/,
    );
  });

  it("ignores a record that the default branch changed or removed after the merge base", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-001"), [at("X-002")]: record("X-002") });
    git(dir, "checkout", "-q", "-b", "work");
    git(dir, "checkout", "-q", "main");
    commit(dir, { [at("X-001")]: null, [at("X-002")]: record("X-002", "S-002") });
    git(dir, "checkout", "-q", "work");
    expect(stale(dir)).toMatchObject({ ids: [] });
    git(dir, "merge", "-q", "--no-edit", "main");
    expect(stale(dir)).toMatchObject({ ids: ["X-002"] });
  });

  it("does not follow origin/HEAD to a local branch", () => {
    const dir = repo();
    const remote = mkdtempSync(join(tmpdir(), "spl-exc-remote-"));
    dirs.push(remote);
    git(remote, "init", "-q", "--bare");
    git(dir, "remote", "add", "origin", remote);
    git(dir, "push", "-q", "origin", "main");
    git(dir, "fetch", "-q", "origin");
    git(dir, "checkout", "-q", "-b", "work");
    commit(dir, { [at("X-001")]: record("X-001") });
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/work");
    expect(stale(dir)).toMatchObject({ ids: [] });
  });

  it("fails closed when origin/main is broken, instead of reading a local main", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-001") });
    git(dir, "update-ref", "--no-deref", "refs/remotes/origin/main", git(dir, "rev-parse", "HEAD"));
    const ref = join(dir, ".git", "refs", "remotes", "origin", "main");
    writeFileSync(ref, `${"d".repeat(40)}\n`);
    expect(ids(dir)).toContain("no merge base");
  });
});

describe("readApprovedExceptions: files unlike the default branch (S-070)", () => {
  const notes = (dir: string) => {
    const r = readApprovedExceptions(dir, STATES);
    return r.ok
      ? r.notes.map((n) => JSON.parse(/"(?:[^"\\]|\\.)*"/.exec(n)?.[0] ?? ""))
      : r.message;
  };

  it("names a link only when it changes, and no file whose name is not UTF-8", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-001"), ".sprint/exceptions/old/a.txt": "a\n" });
    symlinkSync("a.txt", join(dir, ".sprint/exceptions/old/link"));
    const odd = Buffer.concat([
      Buffer.from(`${dir}/.sprint/exceptions/old/`),
      Buffer.from([0xfe, 0x2e]),
    ]);
    writeFileSync(odd, "odd\n");
    commit(dir, {});
    expect(notes(dir)).toEqual([]);
    rmSync(join(dir, ".sprint/exceptions/old/link"));
    symlinkSync("b.txt", join(dir, ".sprint/exceptions/old/link"));
    expect(notes(dir)).toEqual([".sprint/exceptions/old/link"]);
  });

  it("names a file that only the index or only the work tree changes", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-001"), [at("X-002")]: record("X-002") });
    writeFileSync(join(dir, at("X-001")), record("X-001", "S-002"));
    git(dir, "add", "-A");
    writeFileSync(join(dir, at("X-001")), record("X-001"));
    writeFileSync(join(dir, at("X-002")), record("X-002", "S-002"));
    git(dir, "update-index", "--assume-unchanged", at("X-002"));
    expect(notes(dir)).toEqual([at("X-001"), at("X-002")]);
  });

  it("shows line separators in a name escaped", () => {
    const dir = repo();
    const name = ".sprint/exceptions/a\u2028b\u2029.txt";
    mkdirSync(join(dir, ".sprint/exceptions"), { recursive: true });
    writeFileSync(join(dir, name), "x\n");
    expect(notes(dir)).toEqual([name]);
    const r = readApprovedExceptions(dir, STATES);
    expect(r.ok && r.notes.join("")).not.toMatch(/[\u2028\u2029]/);
  });
});

describe("readApprovedExceptions: what is in the place of origin/main (S-070)", () => {
  const place = (dir: string) => {
    mkdirSync(join(dir, ".git/refs/remotes/origin"), { recursive: true });
    return join(dir, ".git/refs/remotes/origin/main");
  };

  it("fails on a link that leads nowhere", () => {
    const dir = repo();
    symlinkSync("nowhere", place(dir));
    expect(ids(dir)).toMatch(/origin\/main .*cannot be read/);
  });

  it("fails at once on a FIFO, or on a link to one", () => {
    const dir = repo();
    const fifo = join(dir, ".git", "fifo");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    symlinkSync(fifo, place(dir));
    expect(ids(dir)).toMatch(/origin\/main .*cannot be read/);
    rmSync(place(dir));
    expect(spawnSync("mkfifo", [place(dir)]).status).toBe(0);
    expect(ids(dir)).toMatch(/origin\/main .*cannot be read/);
  });

  it("fails at once on a FIFO at origin/HEAD", () => {
    const dir = repo();
    const head = join(place(dir), "..", "HEAD");
    expect(spawnSync("mkfifo", [head]).status).toBe(0);
    expect(ids(dir)).toMatch(/origin\/HEAD .*cannot be read/);
  });

  it("gives no note for a record that a sparse checkout leaves out", () => {
    const dir = repo();
    commit(dir, { [at("X-001")]: record("X-001") });
    git(dir, "update-index", "--skip-worktree", at("X-001"));
    rmSync(join(dir, at("X-001")));
    const r = readApprovedExceptions(dir, STATES);
    expect(r).toMatchObject({ ok: true, notes: [] });
    git(dir, "update-index", "--no-skip-worktree", at("X-001"));
    const again = readApprovedExceptions(dir, STATES);
    expect(again.ok && again.notes).toHaveLength(1);
  });
});
