// How the gates start git (S-070): settings that the acceptance tests do not name.
import { spawnSync } from "node:child_process";
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { branchLockedCheck } from "../../../../src/gates/dod/branch.js";
import { gitCeiling } from "../../../../src/gates/dod/ceiling.js";
import { Git, GitError, workTree } from "../../../../src/gates/dod/oracle.js";

const dirs: string[] = [];
beforeEach(() => {
  vi.stubEnv("PATH", PATH);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-git-")));
  dirs.push(dir);
  return dir;
}

/** The system's git, not a wrapper that the session's PATH may hold. */
const PATH = "/usr/local/bin:/usr/bin:/bin";
const ENV = {
  ...process.env,
  PATH,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "U",
  GIT_AUTHOR_EMAIL: "u@example.invalid",
  GIT_COMMITTER_NAME: "U",
  GIT_COMMITTER_EMAIL: "u@example.invalid",
};
function git(dir: string, args: string[], input = ""): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV, input });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function repo(): string {
  const dir = temp();
  git(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  return dir;
}
function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

describe("Git.run", () => {
  it("runs no signature program for a signed commit", () => {
    const dir = repo();
    const raw = git(dir, ["cat-file", "commit", "HEAD"]);
    const signature = "gpgsig -----BEGIN PGP SIGNATURE-----\n \n -----END PGP SIGNATURE-----";
    const signed = raw.replace(/^(committer .*)$/m, `$1\n${signature}`);
    const id = git(dir, ["hash-object", "-t", "commit", "-w", "--stdin"], `${signed}\n`);
    git(dir, ["update-ref", "HEAD", id]);
    const ran = join(dir, ".git", "ran");
    git(dir, ["config", "log.showSignature", "true"]);
    git(dir, ["config", "gpg.program", script(join(dir, ".git", "gpg"), `touch "${ran}"`)]);
    git(dir, ["log", "--format=%H"]);
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);
    expect(new Git(dir).run(["log", "--format=%H"])).toBe(`${id}\n`);
    expect(existsSync(ran)).toBe(false);
  });

  it("fetches no missing object", () => {
    const dir = repo();
    const ran = join(dir, ".git", "ran");
    const pack = script(join(dir, ".git", "upload"), `touch "${ran}"; exit 1`);
    git(dir, ["config", "core.repositoryFormatVersion", "1"]);
    git(dir, ["config", "extensions.partialClone", "origin"]);
    git(dir, ["config", "remote.origin.url", dir]);
    git(dir, ["config", "remote.origin.promisor", "true"]);
    git(dir, ["config", "remote.origin.uploadpack", pack]);
    const missing = "1".repeat(40);
    expect(() => git(dir, ["cat-file", "blob", missing])).toThrow();
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);
    expect(() => new Git(dir).run(["cat-file", "blob", missing])).toThrow(GitError);
    expect(existsSync(ran)).toBe(false);
  });

  it("fails with a message when no absolute PATH entry holds git", () => {
    const dir = repo();
    script(join(dir, "git"), "exit 0");
    vi.stubEnv("PATH", `.:${dir}/none`);
    expect(() => new Git(dir).run(["version"])).toThrow("git is not in an absolute PATH entry");
  });

  it("says the same outside a repository whatever git's own message says", () => {
    const bin = temp();
    const said = "fatal: not a git repository (or any parent up to mount point /mnt)";
    script(join(bin, "git"), `echo "${said}" >&2; exit 128`);
    vi.stubEnv("PATH", `${bin}:${PATH}`);
    expect(() => new Git(temp()).run(["rev-parse"])).toThrow(
      "git rev-parse failed: fatal: not a git repository (or any of the parent directories): .git",
    );
  });

  it("reads history from the commits, and allows no transport by any name", () => {
    expect(new Git(repo()).run(["config", "core.commitGraph"])).toBe("false\n");
    const bin = temp();
    script(join(bin, "git"), 'echo "$GIT_NO_LAZY_FETCH $GIT_ALLOW_PROTOCOL"');
    vi.stubEnv("PATH", `${bin}:${PATH}`);
    expect(new Git(temp()).run(["version"])).toMatch(/^1 none-[0-9a-f]{32}\n$/);
  });

  it("lists the configuration that git uses, whatever GIT_CONFIG names", () => {
    const dir = repo();
    writeFileSync(join(dir, "other"), "[a]\n\tb = c\n");
    vi.stubEnv("GIT_CONFIG", join(dir, "other"));
    expect(new Git(dir).run(["config", "core.bare"])).toBe("false\n");
  });

  it.each(["HEAD", "packed-refs"])("fails at once when .git/%s is a FIFO", (name) => {
    const dir = repo();
    const sub = join(dir, "app");
    mkdirSync(sub);
    rmSync(join(dir, ".git", name), { force: true });
    expect(spawnSync("mkfifo", [join(dir, ".git", name)]).status).toBe(0);
    for (const at of [dir, sub]) {
      expect(() => new Git(at, Date.now() + 5000).run(["rev-parse", "HEAD"])).toThrow(
        `${name} is not a regular file`,
      );
    }
    // Also in a folder of another user.
    expect(() => gitCeiling(sub, (process.getuid?.() ?? 0) + 1)).toThrow("not a regular file");
  });

  it("sets, and unsets, the variables that it is given, over those of the process", () => {
    const dir = repo();
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "spl.name");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "one");
    const read = (vars?: NodeJS.ProcessEnv) =>
      new Git(dir, undefined, vars).run(["config", "--default", "none", "spl.name"]);
    expect(read()).toBe("one\n");
    expect(read({ GIT_CONFIG_VALUE_0: "two" })).toBe("two\n");
    expect(read({ GIT_CONFIG_COUNT: undefined })).toBe("none\n");
    const other = new Git(dir, undefined, { GIT_DIR: join(dir, "none") });
    expect(() => other.run(["rev-parse", "HEAD"])).toThrow(GitError);
  });

  it("keeps git's exit code on the error", () => {
    const status = (args: string[]) => {
      try {
        new Git(repo()).run(args);
      } catch (err) {
        return (err as GitError).status;
      }
    };
    expect(status(["symbolic-ref", "-q", "refs/heads/main"])).toBe(1);
    expect(status(["cat-file", "blob", "nothing"])).toBe(128);
  });
});

describe("Git.run's message", () => {
  it("is git's own error, and names the fetch that gets a missing object", () => {
    const dir = repo();
    const tree = git(dir, ["rev-parse", "HEAD^{tree}"]);
    rmSync(join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    for (const args of [
      ["ls-tree", "-r", "HEAD"],
      ["log", "HEAD", "--", "a.txt"],
    ]) {
      const run = () => new Git(dir).run(args);
      expect(run).toThrow(/ failed: (fatal|error): .*git fetch --refetch --no-filter/);
      expect(run).not.toThrow(/hint/);
    }
  });

  it("names the command, not an option before it", () => {
    expect(() =>
      new Git(repo()).run(["--literal-pathspecs", "rev-parse", "--verify", "x"]),
    ).toThrow(/^git rev-parse failed/);
  });
});

describe("workTree", () => {
  it("runs no filter of the configuration, whatever its name", () => {
    const dir = repo();
    const ran = join(dir, ".git", "ran");
    const clean = script(join(dir, ".git", "clean"), `touch "${ran}"; cat; echo more`);
    const drivers = ["plain", "with=equals", "with.dot", "With Space", "unset", "unspecified"];
    for (const driver of drivers) {
      git(dir, ["config", "--file", ".git/config", `filter.${driver}.clean`, clean]);
      git(dir, ["config", "--file", ".git/config", `filter.${driver}.required`, "true"]);
    }
    writeFileSync(
      join(dir, ".gitattributes"),
      "* filter=with=equals\na.txt filter=unspecified\nreturn* filter=unset\n",
    );
    writeFileSync(join(dir, '"quoted.txt'), "a\n");
    writeFileSync(join(dir, "return.txt\r"), "a\n");
    const a = `100644 ${git(dir, ["rev-parse", "HEAD:a.txt"])}`;
    const files = workTree(new Git(dir), ["."], new Map());
    for (const name of ["a.txt", '"quoted.txt', "return.txt\r"]) expect(files.get(name)).toBe(a);
    expect(existsSync(ran)).toBe(false);
  });

  it("gives a link's own blob, and fails on a line feed unless told otherwise", () => {
    const dir = repo();
    symlinkSync("a.txt", join(dir, "link"));
    writeFileSync(join(dir, "b\nc.txt"), "a\n");
    git(dir, ["add", "-A"]);
    const top = new Git(dir);
    const a = git(dir, ["rev-parse", "HEAD:a.txt"]);
    expect(() => workTree(top, ["."], new Map())).toThrow("newline");
    expect(workTree(top, ["."], new Map(), true)).toEqual(
      new Map([
        ["a.txt", `100644 ${a}`],
        ["b\nc.txt", `100644 ${a}`],
        ["link", `120000 ${git(dir, ["rev-parse", ":link"])}`],
      ]),
    );
  });
});

describe("gitCeiling", () => {
  it("is undefined without another user's folder above, or for a folder of another user", () => {
    const uid = process.getuid?.() ?? 0;
    const dir = temp();
    expect(gitCeiling(dir, uid + 1)).toBeUndefined();
    expect(gitCeiling(dir, undefined)).toBeUndefined();
  });

  it("takes a .git folder for a repository only when it holds one's files", () => {
    const uid = process.getuid?.() ?? 0;
    const other = join(temp(), "a:b");
    const dir = join(other, "app");
    mkdirSync(join(dir, ".git"), { recursive: true });
    const statOf = fs.statSync;
    vi.spyOn(fs, "statSync").mockImplementation(((path: string, ...rest: []) => {
      const st = statOf(path, ...rest);
      if (path === other) st.uid = 4242;
      return st;
    }) as typeof fs.statSync);
    syncBuiltinESMExports();
    try {
      expect(() => gitCeiling(dir, uid)).toThrow("not a git repository");
      for (const name of ["objects", "refs"]) mkdirSync(join(dir, ".git", name));
      expect(() => gitCeiling(dir, uid)).toThrow("not a git repository");
      const head = join(dir, ".git", "HEAD");
      for (const text of ["", "x\n", "ref: heads/main\n", "0123abc\n"]) {
        writeFileSync(head, text);
        expect(() => gitCeiling(dir, uid), text).toThrow("not a git repository");
      }
      for (const text of ["ref: refs/heads/main\n", "ref:\trefs/x", `${"0a".repeat(20)}\n`]) {
        writeFileSync(head, text);
        expect(gitCeiling(dir, uid), text).toBe(other);
      }
      rmSync(head);
      symlinkSync("nowhere", head);
      expect(() => gitCeiling(dir, uid)).toThrow("not a git repository");
      rmSync(head);
      symlinkSync("HEAD", head); // cannot be looked at
      expect(() => gitCeiling(dir, uid)).toThrow("not a git repository");
      rmSync(head);
      symlinkSync("refs/heads/main", head);
      expect(gitCeiling(dir, uid)).toBe(other);
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
    }
  });
});

describe("branchLockedCheck with spec commits of unrelated histories", () => {
  it("says so, instead of git's message", () => {
    const dir = repo();
    const add = (path: string) => {
      mkdirSync(join(dir, "tests/acceptance"), { recursive: true });
      writeFileSync(join(dir, path), "x\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "test: lock"]);
    };
    mkdirSync(join(dir, ".sprint"));
    const paths = 'oracle:\n  protected_paths:\n    - "tests/acceptance/**"\n';
    writeFileSync(join(dir, ".sprint/workflow.yaml"), paths);
    add("tests/acceptance/S-001.a.txt");
    git(dir, ["checkout", "-q", "--orphan", "other"]);
    git(dir, ["rm", "-rqf", "."]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", "chore: other root"]);
    add("tests/acceptance/S-001.b.txt");
    git(dir, ["checkout", "-q", "main"]);
    git(dir, ["merge", "-q", "--no-edit", "--allow-unrelated-histories", "other"]);
    const r = branchLockedCheck(dir, ["S-001"]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/spec commits come from unrelated histories/);
  });
});
