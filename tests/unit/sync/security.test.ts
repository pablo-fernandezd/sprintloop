import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { printable, repoFromRemote } from "../../../src/cli/sync.js";
import { checkBaseUrl, GitHubClient } from "../../../src/sync/github/client.js";
import { checkProjectFile, writeIssueNumber } from "../../../src/sync/github/writeback.js";

const STORY = "---\nid: S-001\ntitle: A\n---\n\nBody.\n";
let root = "";
let outside = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-sync-sec-"));
  outside = mkdtempSync(join(tmpdir(), "spl-sync-out-"));
  mkdirSync(join(root, ".sprint/stories"), { recursive: true });
  writeFileSync(join(root, ".sprint/stories/S-001.md"), STORY);
  writeFileSync(join(outside, "victim.txt"), "victim\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("writeIssueNumber and symlinks", () => {
  it("ignores a planted .spl-sync symlink and leaves its target alone", () => {
    const file = join(root, ".sprint/stories/S-001.md");
    symlinkSync(join(outside, "victim.txt"), `${file}.spl-sync`);
    writeIssueNumber(file, root, 7);
    expect(readFileSync(file, "utf8")).toBe("---\nid: S-001\ntitle: A\nissue: 7\n---\n\nBody.\n");
    expect(readFileSync(join(outside, "victim.txt"), "utf8")).toBe("victim\n");
    expect(readdirSync(join(root, ".sprint/stories")).sort()).toEqual([
      "S-001.md",
      "S-001.md.spl-sync",
    ]);
  });

  it("refuses a story file that is a symlink, inside or outside .sprint/", () => {
    const link = join(root, ".sprint/stories/S-002.md");
    symlinkSync(join(outside, "victim.txt"), link);
    expect(() => writeIssueNumber(link, root, 7)).toThrow(/refusing/);
    rmSync(link);
    symlinkSync(join(root, ".sprint/stories/S-001.md"), link);
    expect(() => checkProjectFile(link, root)).toThrow(/refusing/);
    expect(readFileSync(join(outside, "victim.txt"), "utf8")).toBe("victim\n");
  });

  it("refuses a symlinked stories folder and a symlinked .sprint/", () => {
    mkdirSync(join(outside, "stories"));
    writeFileSync(join(outside, "stories/S-003.md"), STORY);
    symlinkSync(join(outside, "stories"), join(root, ".sprint/other"));
    expect(() => checkProjectFile(join(root, ".sprint/other/S-003.md"), root)).toThrow(/refusing/);

    const second = mkdtempSync(join(tmpdir(), "spl-sync-root-"));
    try {
      symlinkSync(join(root, ".sprint"), join(second, ".sprint"));
      const file = join(second, ".sprint/stories/S-001.md");
      expect(() => writeIssueNumber(file, second, 7)).toThrow(/refusing/);
      expect(readFileSync(join(root, ".sprint/stories/S-001.md"), "utf8")).toBe(STORY);
    } finally {
      rmSync(second, { recursive: true, force: true });
    }
  });

  it("leaves no temporary file behind when the write is refused", () => {
    const file = join(root, ".sprint/stories/S-001.md");
    writeFileSync(file, "---\nid: S-001\nissue: 3\n---\n");
    expect(() => writeIssueNumber(file, root, 7)).toThrow();
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });
});

describe("tokens and URLs", () => {
  const run = (token: string) => {
    const dir = mkdtempSync(join(tmpdir(), "spl-sync-tok-"));
    cpSync("tests/fixtures/locked/S-015/board", dir, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_API_URL: "http://127.0.0.1:59999" };
    delete env.GH_TOKEN;
    env.GITHUB_TOKEN = token;
    const r = spawnSync(
      process.execPath,
      ["dist/cli.js", "sync", "push", "--repo", "acme/widgets", "--dir", dir],
      { encoding: "utf8", env },
    );
    rmSync(dir, { recursive: true, force: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it.each([
    ["too short", "abc123"],
    ["an inner line break", "ghp_firstlinefirstline12\nghp_secondlinesecond34"],
    ["an inner space", "ghp_aaaaaaaaaaaa bbbbbbbbbbbbbbbb"],
  ])("rejects a token with %s without printing it", (_name, token) => {
    const r = run(token);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/token is not valid/);
    for (const part of token.split(/\s/)) expect(r.out).not.toContain(part);
  });

  it("trims the token and reports a network error by its code only", () => {
    const r = run("  ghp_0123456789abcdefghijklmnop\r\n");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/request failed \([A-Z_]+\)/);
    expect(r.out).not.toContain("ghp_0123456789abcdefghijklmnop");
  });

  it("prints validation problems without control characters", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-sync-val-"));
    try {
      mkdirSync(join(dir, ".sprint/stories"), { recursive: true });
      writeFileSync(
        join(dir, ".sprint/stories/S-001.md"),
        "---\nid: S-001\ntitle: [\x1b]52;c;eA==\x07\n---\n",
      );
      const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_TOKEN: "ghp_0123456789abcdefghij" };
      const r = spawnSync(
        process.execPath,
        ["dist/cli.js", "sync", "push", "--repo", "acme/widgets", "--dir", dir],
        { encoding: "utf8", env },
      );
      expect(r.status).toBe(1);
      expect(`${r.stdout}${r.stderr}`).toContain("S-001.md");
      const out = `${r.stdout}${r.stderr}`;
      expect(out.includes("\x1b") || out.includes("\x07")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts http only for loopback hosts", () => {
    for (const ok of ["http://127.0.0.1:8080", "http://localhost:1", "http://[::1]:3"]) {
      expect(() => checkBaseUrl(ok)).not.toThrow();
    }
    for (const bad of ["http://api.github.com", "http://10.0.0.5:8080", "http://ghe.example/api"]) {
      expect(() => checkBaseUrl(bad)).toThrow(/https/);
    }
  });

  it("masks the URL-encoded token as well", () => {
    const client = new GitHubClient("https://x", "ghp_a/b+c=d0123456789abcdef", "o/r");
    expect(client.mask("x ghp_a%2Fb%2Bc%3Dd0123456789abcdef y")).toBe("x *** y");
  });

  it("drops credentials from the origin remote before echoing it", () => {
    const ok = repoFromRemote("https://user:secret@github.com/acme/widgets.git", "github.com");
    expect(ok).toBe("acme/widgets");
    expect(() => repoFromRemote("https://secret@host", "github.com")).toThrow();
    try {
      repoFromRemote("https://secret@host", "github.com");
    } catch (err) {
      expect((err as Error).message).not.toContain("secret");
    }
  });

  it("replaces control characters in printed text, keeping line breaks", () => {
    expect(printable("a\x1b]52;c;x\x07b\r\nc\x9bd")).toBe("a?]52;c;x?b?\nc?d");
    expect(printable("a\u202Eb\u2028c\nd\u200De\u{E0001}f")).toBe("a?b?c\nd?e?f");
    expect(existsSync(root)).toBe(true);
  });
});
