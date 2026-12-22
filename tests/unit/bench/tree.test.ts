import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { absolutePath, blobId, cleanEnv, isRemote, readTree } from "../../../src/bench/tree.js";

const BUNDLE = "tests/fixtures/locked/S-026/repo.bundle";
const COMMIT = "3a538c9ddfea46e1c299c1301409d7916a4bdafd";

describe("isRemote", () => {
  it("treats URLs, scp-like addresses and transports as remote, and paths as local", () => {
    for (const s of ["https://h/r.git", "git@h:r.git", "ext::sh -c x", "file:///tmp/r"]) {
      expect(isRemote(s), s).toBe(true);
    }
    for (const s of ["../repo.bundle", "/tmp/repo", "repo", "./a:b"]) {
      expect(isRemote(s), s).toBe(false);
    }
  });
});

describe("readTree", () => {
  it("lists the blobs of the pinned commit by id", () => {
    const tree = readTree(BUNDLE, COMMIT);
    expect(typeof tree).not.toBe("string");
    const paths = [...(tree as Map<string, string[]>).values()].flat().sort();
    expect(paths).toEqual(["README.md", "package.json", "src/calc.js", "test/calc.test.js"]);
    expect((tree as Map<string, string[]>).get("9d4e0c75346a6e98322c4c3a9846c6352b780966")).toEqual(
      ["test/calc.test.js"],
    );
  });

  it("clones with no template folder, so nothing of the host's reaches the copy", () => {
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const dir = mkdtempSync(join(tmpdir(), "s082-git-"));
    const { PATH } = process.env;
    writeFileSync(
      join(dir, "git"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/log'\nexec '${real}' "$@"\n`,
    );
    chmodSync(join(dir, "git"), 0o755);
    process.env.PATH = `${dir}:${PATH}`;
    try {
      expect(typeof readTree(BUNDLE, COMMIT)).not.toBe("string");
      const clones = readFileSync(join(dir, "log"), "utf8")
        .split("\n")
        .filter((l) => / clone /.test(l));
      expect(clones).toHaveLength(1);
      expect(clones[0]).toMatch(/ --template= /);
    } finally {
      process.env.PATH = PATH;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns an error for a remote source, a missing source and a missing commit", () => {
    expect(readTree("https://example.invalid/r.git", COMMIT)).toMatch(/--repo/);
    expect(readTree("tests/fixtures/locked/S-026/none.bundle", COMMIT)).toMatch(/cannot read/);
    expect(readTree(BUNDLE, "f".repeat(40))).toMatch(/does not hold/);
  });
});

describe("blobId", () => {
  it("matches git's SHA-1 blob ids, and uses SHA-256 for 64-character ids", () => {
    expect(blobId(Buffer.from("hello\n"), 40)).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(blobId(Buffer.from(""), 64)).toBe(
      "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813",
    );
  });
});

describe("cleanEnv", () => {
  it("ignores the system and global git configuration and the system attributes file", () => {
    const env = cleanEnv();
    expect(env.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    expect(env.GIT_ATTR_NOSYSTEM).toBe("1");
    expect(
      Object.keys(env)
        .filter((k) => k.startsWith("GIT_"))
        .sort(),
    ).toEqual([
      "GIT_ATTR_NOSYSTEM",
      "GIT_CONFIG_GLOBAL",
      "GIT_CONFIG_NOSYSTEM",
      "GIT_TERMINAL_PROMPT",
    ]);
  });
});

describe("absolutePath", () => {
  it("keeps only the absolute entries, in order", () => {
    expect(absolutePath("node_modules/.bin:/usr/bin::.:/bin:")).toBe("/usr/bin:/bin");
    expect(absolutePath(":/a/b:./c:/d")).toBe("/a/b:/d");
    expect(absolutePath("")).toBe("");
    expect(absolutePath(undefined)).toBe("");
  });
});
