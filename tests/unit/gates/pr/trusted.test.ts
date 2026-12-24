import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    ["an alias", 'export default { test: { alias: { a: "b.ts" }, setupFiles: ["a.ts"] } };'],
    [
      "an alias list",
      'export default { test: { alias: [{ find: "a.ts", replacement: "b.ts" }] } };',
    ],
    ["sequence.setupFiles", 'export default { test: { sequence: { setupFiles: "list" } } };'],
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

  it("reads CRLF line ends as this repository might write them", () => {
    const text = '// a\r\nexport default { test: { setupFiles: ["s/a.ts"] } };\r\n';
    expect(setupFilesOf(text, "x")).toEqual(["s/a.ts"]);
  });

  const plain =
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { setupFiles: ["a.ts"] } });\n';
  it.each([
    [
      "U+2028 after a line comment",
      'export default { test: { setupFiles: ["a.ts"], // x\u2028 setupFiles: ["b.ts"],\n} };',
    ],
    [
      "U+2029 after a line comment",
      'export default { test: { setupFiles: ["a.ts"], // x\u2029 root: "s",\n} };',
    ],
    [
      "a lone CR after a line comment",
      'export default { test: { setupFiles: ["a.ts"], // x\r globalSetup: "b.ts",\n} };',
    ],
    ["a byte order mark", `\ufeff${plain}`],
    ["a non-ASCII key", 'export default { test: { s\u00e9tupFiles: ["a.ts"] } };'],
    ["a non-ASCII string", 'export default { test: { setupFiles: ["\u00e9.ts"] } };'],
    ["a raw CR in a string", 'export default { test: { setupFiles: ["a\r.ts"] } };'],
    ["__proto__ at the top", 'export default { __proto__: { test: { setupFiles: ["a.ts"] } } };'],
    ["__proto__ under test", 'export default { test: { __proto__: { setupFiles: ["a.ts"] } } };'],
    ["a constructor key", "export default { constructor: { test: {} } };"],
    ["a prototype key", "export default { test: { prototype: {} } };"],
    [
      "a duplicate setupFiles key",
      'export default { test: { setupFiles: ["a.ts"], setupFiles: ["b.ts"] } };',
    ],
    [
      "an import from another module",
      'import { defineConfig } from "./tests/shared.mjs";\nexport default defineConfig({ test: {} });',
    ],
    ["code after the export", `${plain}eval("x");\n`],
    ["an import after the export", `${plain}import { x } from "vitest/config";\n`],
  ])("fails closed on %s, in an otherwise accepted config", (_, text) => {
    expect(() => setupFilesOf(text, "x")).toThrow(/cannot be read/);
  });

  it("accepts the plain config those cases start from", () => {
    expect(setupFilesOf(plain, "x")).toEqual(["a.ts"]);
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
  vi.unstubAllEnvs();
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
const patterns = () => ["tests/acceptance/**"];
const WORKFLOW =
  'oracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n';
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
    expect(trustedChanges(g, "", patterns, base)).toEqual([]);
    expect(trustedChanges(g, "", patterns, base, newer).join("\n")).toMatch(/s\/b\.ts/);
  });

  it("with a merge, compares its tree with the base branch's commit, and reads both", () => {
    const { dir, base } = repo();
    const workflow = (limit: number) => `limits:\n  max_pr_changed_lines: ${limit}\n`;
    git(dir, "checkout", "-q", "-b", "topic");
    // HEAD's own configuration, which the merge does not keep.
    commit(dir, { "vitest.config.ts": config('["s/c.ts"]'), "s/c.ts": "2\n" });
    git(dir, "checkout", "-q", "main");
    const tip = commit(dir, {
      "vitest.config.ts": config('["s/a.ts", "s/b.ts"]'),
      ".sprint/workflow.yaml": workflow(5),
      ".nvmrc": "24\n",
    });
    const merge = commit(dir, {
      "s/b.ts": "3\n",
      "s/c.ts": "3\n",
      ".sprint/workflow.yaml": workflow(6),
    });
    git(dir, "checkout", "-q", "topic");
    const changes = trustedChanges(new Git(dir), "", patterns, tip, base, merge);
    expect(changes).toEqual([
      '"s/b.ts" (a setup file of the base branch\'s Vitest configuration)',
      '".sprint/workflow.yaml": "limits.max_pr_changed_lines"',
    ]);
  });

  it("with a merge, reads the configuration of the pull request's base too", () => {
    const { dir, base } = repo();
    const tip = commit(dir, { "vitest.config.ts": config('["s/b.ts"]') });
    const merge = commit(dir, { "s/a.ts": "2\n", "s/c.ts": "2\n" });
    const named = ['"s/a.ts" (a setup file of the base\'s Vitest configuration)'];
    expect(trustedChanges(new Git(dir), "", patterns, tip, base, merge)).toEqual(named);
    expect(trustedChanges(new Git(dir), "", patterns, tip, tip, merge)).toEqual([]);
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
      expect(() => trustedChanges(new Git(dir), "", patterns, base), list).toThrow(
        /not a regular file/,
      );
    }
  });
});

describe("trustedChanges, what checkout or Node would load instead", () => {
  function repo(files: Record<string, string> = {}): string {
    const dir = mkdtempSync(join(tmpdir(), "spl-trusted-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, {
      "package.json": '{ "name": "ordinary", "type": "module" }\n',
      "vitest.config.ts": config('["s/a.ts"]'),
      "s/a.ts": "1\n",
      "s/b.ts": "1\n",
      ...files,
    });
    git(dir, "checkout", "-q", "-b", "topic");
    return dir;
  }
  const run = (dir: string) => () =>
    trustedChanges(new Git(dir), "", patterns, git(dir, "rev-parse", "main").trim());

  it("reads this repository's shape with ordinary attributes and package name: nothing named", () => {
    const dir = repo({ ".gitattributes": "*.ts text eol=lf\n" });
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)()).toEqual([]);
  });

  it.each([
    ["ident on the config", { ".gitattributes": "vitest.config.ts ident\n" }],
    ["ident through a macro", { ".gitattributes": "[attr]stamp ident\nvitest.config.ts stamp\n" }],
    ["a filter on the config", { ".gitattributes": "*.ts filter=x\n" }],
    [
      "an encoding on the config",
      { ".gitattributes": "vitest.config.ts working-tree-encoding=ISO-8859-1\n" },
    ],
    ["ident on a listed setup file", { ".gitattributes": "s/a.ts ident\n" }],
    ["a nested .gitattributes", { "s/.gitattributes": "a.ts ident\n" }],
  ])("fails closed on %s at the base", (_, files) => {
    const dir = repo(files);
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)).toThrow(/attribute/);
  });

  it("fails closed on an attribute that only the head adds", () => {
    const dir = repo();
    commit(dir, { ".gitattributes": "vitest.config.ts ident\n" });
    expect(run(dir)).toThrow(/attribute/);
  });

  it.each([
    ["the root package named vitest", { "package.json": '{ "name": "vitest" }\n' }],
    ["the root package named vite", { "package.json": '{ "name": "vite" }\n' }],
    ["action/'s package named vitest", { "action/package.json": '{ "name": "vitest" }\n' }],
    ["action/'s package named vite", { "action/package.json": '{ "name": "vite" }\n' }],
  ])("fails closed on %s", (_, files) => {
    const dir = repo(files);
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)).toThrow(/named vite/);
  });

  it("fails closed on a package name that only the head sets", () => {
    const dir = repo();
    commit(dir, { "package.json": '{ "name": "vitest" }\n' });
    expect(run(dir)).toThrow(/named vitest/);
  });

  it.each([
    ["ident on the root package.json", { ".gitattributes": "package.json ident\n" }],
    [
      "ident on action/'s package.json",
      {
        "action/package.json": '{ "name": "x" }\n',
        ".gitattributes": "action/package.json ident\n",
      },
    ],
    [
      "ident on a file of action/",
      { "action/run.sh": "true\n", "action/.gitattributes": "run.sh ident\n" },
    ],
  ])("fails closed on %s at the base", (_, files) => {
    const dir = repo(files);
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)).toThrow(/attribute ident: set/);
  });

  it("fails closed on ident that only the head puts on package.json", () => {
    const dir = repo();
    commit(dir, { ".gitattributes": "package.json ident\n" });
    expect(run(dir)).toThrow(/attribute ident/);
  });

  it("fails closed on a setup file's own scope named vitest", () => {
    const dir = repo({ "s/package.json": '{ "name": "vitest" }\n' });
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)).toThrow(/above s is named vitest/);
  });

  it("reads a package.json that starts with a byte order mark", () => {
    const dir = repo({ "package.json": '\ufeff{ "name": "ordinary" }\n' });
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)()).toEqual([]);
  });

  it("an ordinary package under action/ is its scope, whatever the root's name", () => {
    const dir = repo({ "action/package.json": '{ "name": "spl-action" }\n' });
    commit(dir, { "s/b.ts": "2\n" });
    expect(run(dir)()).toEqual([]);
  });

  it("names the file and quotes an attribute value that is not a plain word", () => {
    const dir = repo({ "action/a b.sh": "x\n", ".sprint/workflow.yaml": WORKFLOW });
    commit(dir, { ".gitattributes": '"action/a b.sh" eol=a"b\n' });
    expect(run(dir)()).toEqual([
      `"action/a b.sh" (attribute eol: unspecified at the merge base, "a\\"b" at HEAD)`,
    ]);
  });
});

describe("trustedChanges, options and bytes", () => {
  function change(before: string, after: string): string[] {
    const dir = mkdtempSync(join(tmpdir(), "spl-trusted-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    const base = commit(dir, { "vitest.config.ts": before });
    commit(dir, { "vitest.config.ts": after });
    return trustedChanges(new Git(dir), "", patterns, base).slice(1);
  }
  const marked = (key: string) =>
    `"vitest.config.ts": "${key}" (an option that can load code or change what a test asserts)`;

  it("tells a number past the largest from null, and an empty object from none", () => {
    const huge = `export default { test: { bail: ${"9".repeat(400)} } };\n`;
    expect(change("export default { test: { bail: null } };\n", huge)).toEqual([
      marked("test.bail"),
    ]);
    expect(change("export default {};\n", "export default { css: {} };\n")).toEqual([
      marked("css"),
    ]);
  });

  it("names a plain option without the mark", () => {
    const [a, b] = [1, 2].map((n) => `export default { test: { testTimeout: ${n} } };\n`);
    expect(change(a ?? "", b ?? "")).toEqual(['"vitest.config.ts": "test.testTimeout"']);
  });

  it("shows each byte of a name that is not UTF-8", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-trusted-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "action"));
    const name = Buffer.concat([Buffer.from("action/\u00e9"), Buffer.from([0xff, 0x0a])]);
    writeFileSync(Buffer.concat([Buffer.from(`${dir}/`), name]), "x\n");
    const base = commit(dir, { ".sprint/workflow.yaml": WORKFLOW });
    commit(dir, { ".gitattributes": "action/* -text\n" });
    expect(trustedChanges(new Git(dir), "", patterns, base)).toEqual([
      '"action/\\xc3\\xa9\\xff\\n" (attribute text: unspecified at the merge base, unset at HEAD)',
    ]);
  });

  /** main holds `files`; a topic branch is checked out. */
  function forked(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "spl-trusted-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    commit(dir, { ".sprint/workflow.yaml": WORKFLOW, ...files });
    git(dir, "checkout", "-q", "-b", "topic");
    return dir;
  }
  const changes = (dir: string) => {
    const [base, main] = [git(dir, "merge-base", "main", "HEAD"), git(dir, "rev-parse", "main")];
    return trustedChanges(new Git(dir), "", patterns, base.trim(), main.trim());
  };

  it("tells apart two changed names that differ only in a byte that is not UTF-8", () => {
    const dir = forked({ "action/a.sh": "x\n" });
    for (const byte of [0xfe, 0xff]) {
      writeFileSync(Buffer.concat([Buffer.from(`${dir}/action/n`), Buffer.from([byte])]), "x\n");
    }
    commit(dir, {});
    expect(changes(dir)).toEqual([
      '"action/n\\xfe" (how the locked tests run)',
      '"action/n\\xff" (how the locked tests run)',
    ]);
  });

  it("compares the attributes of a file that only the pull request's base has", () => {
    const dir = forked({ "s/a.ts": "1\n" });
    git(dir, "checkout", "-q", "main");
    commit(dir, { "tests/acceptance/S-1.new.test.ts": "1\n" });
    git(dir, "checkout", "-q", "topic");
    commit(dir, { ".gitattributes": "tests/acceptance/** eol=crlf\n" });
    expect(changes(dir)).toEqual([
      '"tests/acceptance/S-1.new.test.ts" (attribute eol: unspecified at the merge base, crlf at HEAD)',
    ]);
  });

  const locked = (attrs: string, file = "S-1.a.test.ts") =>
    `"tests/acceptance/${file}" (attribute ${attrs})`;

  it("tells a value that is a state's word from the state, when it comes and when it goes", () => {
    const file = { "tests/acceptance/S-1.a.test.ts": "1\n" };
    const [state, value] = ["*.ts -text ident\n", "*.ts\ttext=unset ident=set\r\n"];
    const comes = forked({ ...file, "tests/.gitattributes": state });
    commit(comes, { "tests/.gitattributes": value });
    expect(changes(comes)).toEqual([
      locked(
        'text: unset at the merge base, the value "unset" at HEAD; ident: set at the merge base, the value "set" at HEAD',
      ),
    ]);
    const goes = forked({ ...file, ".gitattributes": "[attr]m filter=unspecified\n*.ts m\n" });
    commit(goes, { ".gitattributes": "* -diff\n" });
    expect(changes(goes)).toEqual([
      locked('filter: the value "unspecified" at the merge base, unspecified at HEAD'),
    ]);
    // The line that holds the value does not change: another file overrides it.
    const covered = forked({ ...file, ".gitattributes": "* text=unset\n" });
    commit(covered, { "tests/.gitattributes": "* -text\n" });
    expect(changes(covered)).toEqual([
      locked('text: the value "unset" at the merge base, unset at HEAD'),
    ]);
    // Nothing that the locked run reads gets another value.
    const same = forked({ ...file, ".gitattributes": "* text=unset\n" });
    commit(same, { ".gitattributes": "* text=unset\n*.md -text\n" });
    expect(changes(same)).toEqual([]);
  });

  it("tells them apart for a file that only the pull request's base has", () => {
    const dir = forked({ ".gitattributes": "*.ts -text\n" });
    git(dir, "checkout", "-q", "main");
    commit(dir, { "tests/acceptance/S-1.new.test.ts": "1\n" });
    git(dir, "checkout", "-q", "topic");
    commit(dir, { ".gitattributes": "*.ts text=unset\n" });
    expect(changes(dir)).toEqual([
      locked('text: unset at the merge base, the value "unset" at HEAD', "S-1.new.test.ts"),
    ]);
  });

  it("leaves comments, patterns, other values and other attributes alone", () => {
    const dir = forked({});
    const lines = [
      "# a text=set",
      "  # b eol=unset",
      "text=set -diff",
      "*.c diff=set",
      "*.d eol=settle",
    ];
    commit(dir, { ".gitattributes": `${lines.join("\n")}\n` });
    expect(changes(dir)).toEqual([]);
  });

  /**
   * A topic branch behind `main`: `ours` is the topic's commit, `theirs` the later one on main.
   * The merge's result is a tree, as `spl check pr` makes it.
   */
  function behind(ours: Record<string, string>, theirs: Record<string, string>) {
    const dir = forked({
      "vitest.config.ts": "export default { test: { testTimeout: 1 } };\n",
      "action/a.sh": "1\n",
      "tests/acceptance/S-1.a.test.ts": "1\n",
      "locked/a.ts": "1\n",
    });
    const base = git(dir, "rev-parse", "HEAD").trim();
    commit(dir, ours);
    git(dir, "checkout", "-q", "main");
    const tip = commit(dir, theirs);
    git(dir, "checkout", "-q", "topic");
    const merge = git(dir, "merge-tree", "--write-tree", tip, "HEAD").trim();
    const run = (paths = patterns) => trustedChanges(new Git(dir), "", paths, tip, base, merge);
    return { run };
  }

  it("with a merge, names a path of the judge that the merge changes, not one of main alone", () => {
    const same = { "action/same.sh": "1\n" }; // Both sides add it, so the merge changes nothing there.
    const ours = { "action/ours.sh": "1\n", ...same };
    const { run } = behind(ours, { "action/a.sh": "2\n", ...same });
    expect(run()).toEqual(['"action/ours.sh" (how the locked tests run)']);
  });

  it("with a merge, compares the attributes of its result with the base branch's", () => {
    const eol = { ".gitattributes": "*.sh eol=lf\n" };
    expect(behind({ "s/x.ts": "1\n" }, eol).run()).toEqual([]);
    // main adds a file that the topic's new line covers: only the merge has both.
    const added = { "tests/acceptance/S-2.b.test.ts": "1\n", ...eol };
    const { run } = behind({ "tests/.gitattributes": "S-2* -text\n" }, added);
    expect(run()).toEqual([
      locked("text: unspecified at the base branch, unset at the merge", "S-2.b.test.ts"),
    ]);
  });

  it("with a merge, compares the options of its result with the base branch's", () => {
    const config = (n: number, more = "") => ({
      "vitest.config.ts": `export default { test: { testTimeout: ${n} }${more} };\n`,
    });
    expect(behind({ "s/x.ts": "1\n" }, config(2)).run()).toEqual([]);
    expect(behind(config(3), { "s/x.ts": "1\n" }).run()).toEqual([
      '"vitest.config.ts" (Vitest configuration)',
      '"vitest.config.ts": "test.testTimeout"',
    ]);
  });

  it("covers the protected paths that it is given, and reads them only for an attribute", () => {
    const { run } = behind({ ".gitattributes": "locked/* eol=crlf\n" }, { "s/x.ts": "1\n" });
    expect(run()).toEqual([]);
    expect(run(() => ["locked/**"])).toEqual([
      '"locked/a.ts" (attribute eol: unspecified at the base branch, crlf at the merge)',
    ]);
    const other = behind({ "s/y.ts": "1\n" }, { "s/x.ts": "1\n" });
    const unread = () => {
      throw new Error("read");
    };
    expect(other.run(unread)).toEqual([]);
  });

  it("fails when git cannot compare the trees, and does not answer that nothing changed", () => {
    const dir = forked({ "action/a.sh": "1\n" });
    commit(dir, { ".gitattributes": "*.md -text\n" });
    expect(changes(dir)).toEqual([]);
    const bin = mkdtempSync(join(tmpdir(), "spl-trusted-bin-"));
    dirs.push(bin);
    const script = [
      "#!/bin/sh",
      'case " $* " in *" diff-tree "*) exit 1 ;; esac',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion
      'PATH="${PATH#*:}" exec git "$@"',
      "",
    ].join("\n");
    writeFileSync(join(bin, "git"), script, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    expect(() => changes(dir)).toThrow(/git diff-tree failed/);
  });
});
