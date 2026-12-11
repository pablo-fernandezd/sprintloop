import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import { setupFilesOf, trustedChanges } from "../../../../src/gates/pr/trusted.js";

describe("setupFilesOf", () => {
  it("reads no entry when the configuration names none", () => {
    expect(setupFilesOf("export default { test: { include: ['a'] } };", "x")).toEqual([]);
  });

  it("reads a string or a list for each key, without a leading ./", () => {
    const text = `export default { test: { setupFiles: ["./a.ts", 'b.ts'], globalSetup: "./c.ts" } };`;
    expect(setupFilesOf(text, "x")).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("reads an empty list as no entry", () => {
    expect(setupFilesOf("export default { test: { setupFiles: [] } };", "x")).toEqual([]);
  });

  it("normalises an entry as Vitest resolves it", () => {
    const text = `export default { test: { setupFiles: ["tests/./a.ts", "tests//b.ts"] } };`;
    expect(setupFilesOf(text, "x")).toEqual(["tests/a.ts", "tests/b.ts"]);
  });

  it("reads this repository's shape: an import from vitest/config, defineConfig, comments, numbers", () => {
    const text = [
      'import { defineConfig } from "vitest/config";',
      "",
      "export default defineConfig({",
      "  test: {",
      '    include: ["tests/**/*.test.ts"],',
      '    // setupFiles: ["no.ts"] in a comment is not read',
      "    /* globalSetup */ testTimeout: 60_000,",
      "    setupFiles: ['./s/a.ts'],",
      "    pool: null, watch: false,",
      "  },",
      "});",
      "",
    ].join("\n");
    expect(setupFilesOf(text, "x")).toEqual(["s/a.ts"]);
  });

  it("fails closed on a string that holds a setup key, being outside the allow list", () => {
    const quoted = `const s = "globalSetup: 'no.ts'";\nexport default { test: {} };`;
    expect(() => setupFilesOf(quoted, "x")).toThrow(/cannot be read/);
  });

  it.each([
    ["a root key", 'export default { root: "sub", test: { setupFiles: ["a.ts"] } };'],
    ["a relative import", 'import shared from "./shared";\nexport default { test: shared };'],
    ["a relative require", 'const s = require("../s");\nexport default { test: s };'],
    ["a dynamic import", 'export default { test: (await import("./s.js")).default };'],
    ["shorthand", 'const setupFiles = ["a.ts"];\nexport default { test: { setupFiles } };'],
    ["a computed key", 'export default { test: { ["setupFiles"]: ["a.ts"] } };'],
    [
      "a later assignment",
      'const c = { test: {} };\nc.test.globalSetup = ["a.ts"];\nexport default c;',
    ],
    [
      "a list with more code after it",
      'export default { test: { setupFiles: ["a.ts"].concat(["b.ts"]) } };',
    ],
    [
      "a string with more code after it",
      'export default { test: { globalSetup: "tests/" + "b.ts" } };',
    ],
    [
      "a regex literal hiding a key",
      "const r = /'/;\nexport default { test: { setupFiles: ['a.ts'] }, x: /'/ };",
    ],
    ["a folder entry", 'export default { test: { setupFiles: ["tests/setup/"] } };'],
    ["the project itself", 'export default { test: { globalSetup: "./" } };'],
    ["a query", 'export default { test: { setupFiles: ["s.ts?x"] } };'],
    ["a hash", 'export default { test: { setupFiles: ["s.ts#x"] } };'],
    ["a backslash", 'export default { test: { setupFiles: ["s\\\\a.ts"] } };'],
    ["a concatenated key", 'export default { test: { ["setup" + "Files"]: ["a.ts"] } };'],
    ["a quoted key", 'export default { test: { "setupFiles": ["a.ts"] } };'],
    ["a template key", "export default { test: { [`setupFiles`]: ['a.ts'] } };"],
    ["an escaped key", 'export default { test: { setup\\u0046iles: ["a.ts"] } };'],
    ["an object spread", "export default { test: { ...shared } };"],
    ["a variable import", 'const p = "./s.mjs";\nexport default (await import(p)).default;'],
    ["a subpath import", 'import shared from "#shared";\nexport default { test: shared };'],
    ["a bare import", 'import { shared } from "shared-config";\nexport default { test: shared };'],
    ["another import from vitest", 'import shared from "vitest/config";\nexport default shared;'],
    ["a JSON read", 'export default { test: JSON.parse(readFileSync("t.json", "utf8")) };'],
    ["an alias", 'export default { test: { alias: { "a.ts": "b.ts" }, setupFiles: ["a.ts"] } };'],
    ["projects", 'export default { test: { projects: ["packages/*"] } };'],
    ["a workspace", 'export default { test: { workspace: ["packages/*"] } };'],
    [
      "a duplicate key",
      'export default { test: { setupFiles: [] }, test: { setupFiles: ["a.ts"] } };',
    ],
    ["a method", "export default { test: { setup() {} } };"],
    ["an export from", 'export { default } from "./other.mjs";'],
    [
      "a setup key nested deeper",
      'export default { test: { poolOptions: { setupFiles: ["a.ts"] } } };',
    ],
  ])("fails closed on %s", (_, text) => {
    expect(() => setupFilesOf(text, "x")).toThrow(/cannot be read|outside/);
  });

  it.each([
    ["a variable", "setupFiles: files"],
    ["a spread", 'setupFiles: ["a.ts", ...more]'],
    ["a template literal", "globalSetup: `a.ts`"],
    ["a call", "globalSetup: resolve('a.ts')"],
    ["an empty string", 'setupFiles: [""]'],
  ])("fails closed on %s", (_, entry) => {
    expect(() => setupFilesOf(`export default { test: { ${entry} } };`, "x")).toThrow(
      /cannot be read/,
    );
  });

  it("fails closed on a key outside test, and on a path outside the project", () => {
    expect(() => setupFilesOf('export default { setupFiles: ["a.ts"] };', "x")).toThrow();
    expect(() =>
      setupFilesOf('export default { test: { setupFiles: ["../a.ts"] } };', "x"),
    ).toThrow(/outside/);
    expect(() => setupFilesOf('export default { test: { globalSetup: "/a.ts" } };', "x")).toThrow(
      /outside/,
    );
  });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
function commit(dir: string, files: Record<string, string | null>, link?: [string, string]) {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    if (text === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
  if (link) {
    rmSync(join(dir, link[0]), { force: true });
    symlinkSync(link[1], join(dir, link[0]));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "c");
  return git(dir, "rev-parse", "HEAD").trim();
}
const config = (list: string) => `export default { test: { setupFiles: ${list} } };\n`;

describe("trustedChanges", () => {
  function repo(): { dir: string; base: string } {
    const dir = mkdtempSync(join(tmpdir(), "spl-trusted-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    const base = commit(dir, {
      "vitest.config.ts": config('["s/a.ts"]'),
      "s/a.ts": "1\n",
      "s/b.ts": "1\n",
      "s/c.ts": "1\n",
    });
    return { dir, base };
  }

  it("names a setup file that only the pull request's base lists, past the merge base", () => {
    const { dir, base } = repo();
    git(dir, "checkout", "-q", "-b", "topic");
    commit(dir, { "s/b.ts": "2\n" });
    git(dir, "checkout", "-q", "main");
    const newer = commit(dir, { "vitest.config.ts": config('["s/a.ts", "s/b.ts"]') });
    git(dir, "checkout", "-q", "topic");
    const g = new Git(dir);
    expect(trustedChanges(g, "", base)).toEqual([]);
    expect(trustedChanges(g, "", base, newer).join("\n")).toMatch(/s\/b\.ts/);
  });

  it("fails closed on a listed entry that is a link, a folder or no file", () => {
    for (const [list, link] of [
      ['["s/l.ts"]', ["s/l.ts", "c.ts"]],
      ['["s"]', undefined],
      ['["s/none.ts"]', undefined],
    ] as const) {
      const { dir } = repo();
      git(dir, "checkout", "-q", "-b", "topic");
      const base = commit(dir, { "vitest.config.ts": config(list) }, link ? [...link] : undefined);
      commit(dir, { "s/c.ts": "2\n" });
      expect(() => trustedChanges(new Git(dir), "", base), list).toThrow(/not a regular file/);
    }
  });
});
