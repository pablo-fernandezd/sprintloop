import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Git } from "../../../src/gates/dod/oracle.js";
import { runnerChanges } from "../../../src/gates/pr/judge.js";

// S-046: the base's filter that the spl-locked-tests job runs on the head's package.json and
// lockfile before `npm ci`, which runs outside the isolation.
const FILTER = resolve("action/registry-only.jq");
const PKG = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as Record<string, unknown>;
const LOCK = JSON.parse(readFileSync(resolve("package-lock.json"), "utf8")) as {
  packages: Record<string, Record<string, unknown>>;
};
const KEY = Object.keys(LOCK.packages).find((k) => k !== "") as string;
const ENTRY = LOCK.packages[KEY] as Record<string, unknown>;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const accepts = (pkg: unknown, lock: unknown) =>
  acceptsText(JSON.stringify(pkg), JSON.stringify(lock));
function acceptsText(pkg: string, lock: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), "spl-registry-only-"));
  dirs.push(dir);
  writeFileSync(join(dir, "package.json"), pkg);
  writeFileSync(join(dir, "package-lock.json"), lock);
  const r = spawnSync(
    "jq",
    [
      "-n",
      "-e",
      "--slurpfile",
      "pkg",
      join(dir, "package.json"),
      "-f",
      FILTER,
      join(dir, "package-lock.json"),
    ],
    { encoding: "utf8" },
  );
  return r.status === 0;
}

const withEntry = (key: string, entry: Record<string, unknown>) => ({
  ...LOCK,
  packages: { ...LOCK.packages, [key]: entry },
});
const withSpec = (spec: string) => ({
  ...PKG,
  dependencies: { ...(PKG.dependencies as object), "left-pad": spec },
});

describe("action/registry-only.jq", () => {
  it("accepts this repository's own package.json and lockfile", () => {
    expect(accepts(PKG, LOCK)).toBe(true);
  });

  it("accepts a nested scoped entry with an exact registry tarball", () => {
    const resolved = "https://registry.npmjs.org/@s/b/-/b-1.0.0.tgz";
    expect(
      accepts(PKG, withEntry("node_modules/a/node_modules/@s/b", { ...ENTRY, resolved })),
    ).toBe(true);
  });

  // S-062: an entry is installed only from the package that its folder names.
  describe("the package of an entry's folder", () => {
    const at = (key: string, path: string, extra: Record<string, unknown> = {}) =>
      accepts(PKG, {
        ...LOCK,
        packages: {
          ...LOCK.packages,
          [key]: { ...ENTRY, resolved: `https://registry.npmjs.org/${path}`, ...extra },
        },
      });

    it("accepts its own package's path, with a matching name field or none", () => {
      expect(at("node_modules/p", "p/-/p-1.0.0.tgz")).toBe(true);
      expect(at("node_modules/p", "p/-/other-1.0.0.tgz", { name: "p" })).toBe(true);
      expect(at("node_modules/q/node_modules/p", "p/-/p-1.0.0.tgz")).toBe(true);
      expect(at("node_modules/@s/p", "@s/p/-/p-1.0.0.tgz", { name: "@s/p" })).toBe(true);
      expect(at("node_modules/q/node_modules/@s/p", "@s/p/-/p-1.0.0.tgz")).toBe(true);
      expect(at("node_modules/@node_modules/p", "@node_modules/p/-/p-1.0.0.tgz")).toBe(true);
      expect(at("node_modules/q/node_modules/node_modules", "node_modules/-/n-1.0.0.tgz")).toBe(
        true,
      );
    });

    it("refuses another package's path or name", () => {
      expect(at("node_modules/p", "q/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/p", "p.x/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/p.x", "pax/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/@s/p", "@t/p/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/@s/p", "p/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/q/node_modules/p", "q/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/q/node_modules/@s/p", "@s/q/-/p-1.0.0.tgz")).toBe(false);
      expect(at("node_modules/p", "p/-/p-1.0.0.tgz", { name: "q" })).toBe(false);
      expect(at("node_modules/@s/p", "@s/p/-/p-1.0.0.tgz", { name: "p" })).toBe(false);
      expect(at("node_modules/p", "p/-/p-1.0.0.tgz", { name: null })).toBe(false);
    });
  });

  it("refuses a resolved URL with a trailing newline", () => {
    expect(accepts(PKG, withEntry(KEY, { ...ENTRY, resolved: `${ENTRY.resolved}\n` }))).toBe(false);
  });

  it("refuses lock keys npm would read as a file or a URL", () => {
    for (const key of [
      "node_modules/x.tgz",
      "node_modules/x.tar",
      "node_modules/file:",
      "node_modules/../x",
      "node_modules/x.tgz/node_modules/y",
      "node_modules/x\n",
    ]) {
      expect(accepts(PKG, withEntry(key, ENTRY)), key).toBe(false);
    }
  });

  it("refuses entry keys outside the allow-list", () => {
    for (const extra of ["link", "inBundle", "hasShrinkwrap", "_hasShrinkwrap"]) {
      expect(accepts(PKG, withEntry(KEY, { ...ENTRY, [extra]: true })), extra).toBe(false);
    }
  });

  it("refuses resolved URLs that are not exact registry tarballs", () => {
    for (const resolved of [
      "https://registry.npmjs.org/../../x.tgz",
      "https://registry.npmjs.org/a/-/b.tgz?x",
      "https://example.com/a/-/a-1.0.0.tgz",
      "git+https://github.com/o/r.git",
    ]) {
      expect(accepts(PKG, withEntry(KEY, { ...ENTRY, resolved })), resolved).toBe(false);
    }
  });

  it("refuses package.json specs that are not registry ranges, tags or aliases", () => {
    for (const spec of [
      "git+https://x/y.git",
      "github:o/r",
      "o/r",
      "file:../x",
      ".",
      "x.tgz",
      "^1.0.0\n",
    ]) {
      expect(accepts(withSpec(spec), LOCK), spec).toBe(false);
    }
    for (const spec of ["^1.3.0", "latest", "npm:@s/x@^1", ">=1 <2 || 3"]) {
      expect(accepts(withSpec(spec), LOCK), spec).toBe(true);
    }
  });

  it("refuses an integrity that is not sha512", () => {
    expect(accepts(PKG, withEntry(KEY, { ...ENTRY, integrity: "sha1-AAAA" }))).toBe(false);
  });

  it("refuses a lockfile that holds more than one JSON value", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-registry-only-"));
    dirs.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify(PKG));
    const args = ["-n", "-e", "--slurpfile", "pkg", join(dir, "package.json"), "-f", FILTER];
    for (const text of [
      `${JSON.stringify({})}\n${JSON.stringify(LOCK)}`,
      `${JSON.stringify(LOCK)}\n${JSON.stringify({})}`,
    ]) {
      writeFileSync(join(dir, "package-lock.json"), text);
      const r = spawnSync("jq", [...args, join(dir, "package-lock.json")]);
      expect(r.status).not.toBe(0);
    }
  });

  it("refuses merge-conflict markers in any string or key", () => {
    // npm's parse-conflict-json would split the text at these and merge the pieces.
    for (const marker of ["<<<<<<< ours", "=======", ">>>>>>> theirs", "|||||||"]) {
      expect(accepts(PKG, withEntry(KEY, { ...ENTRY, license: marker })), marker).toBe(false);
      expect(accepts(PKG, withEntry(KEY, { ...ENTRY, [marker]: 1 })), marker).toBe(false);
    }
    expect(accepts({ ...PKG, description: "=======" }, LOCK)).toBe(false);
    // Unanchored: a run in the middle of a string, and a marker as a dependencies or engines key.
    expect(accepts(PKG, withEntry(KEY, { ...ENTRY, license: "x<<<<<<<y" }))).toBe(false);
    expect(accepts(PKG, withEntry(KEY, { ...ENTRY, dependencies: { "=======": "^1.0.0" } }))).toBe(
      false,
    );
    expect(accepts(PKG, withEntry(KEY, { ...ENTRY, engines: { ">>>>>>> x": "1" } }))).toBe(false);
  });

  it("refuses a lockfile whose markers would make npm read a dependency inside license", () => {
    const text = JSON.stringify(withEntry(KEY, { ...ENTRY, license: "x" }), null, 2).replace(
      '"license": "x"',
      '"license": { "m": "<<<<<<< ours"\n, "dependencies": { "evil": "file:evil" }\n, "p": "|||||||" }\n, "funding": "======="\n, "engines": ">>>>>>> theirs"',
    );
    const dir = mkdtempSync(join(tmpdir(), "spl-registry-only-"));
    dirs.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify(PKG));
    writeFileSync(join(dir, "package-lock.json"), text);
    const args = ["-n", "-e", "--slurpfile", "pkg", join(dir, "package.json"), "-f", FILTER];
    const parsed = spawnSync("jq", ["-e", ".", join(dir, "package-lock.json")]);
    expect(parsed.status).toBe(0); // the text is one valid JSON value
    const r = spawnSync("jq", [...args, join(dir, "package-lock.json")]);
    expect(r.status).not.toBe(0);
  });

  it("refuses overrides and workspaces", () => {
    expect(accepts({ ...PKG, overrides: { a: "1" } }, LOCK)).toBe(false);
    expect(accepts({ ...PKG, workspaces: ["x"] }, LOCK)).toBe(false);
  });
});

// S-066: judge.ts holds a copy of the filter's rules, which `spl check pr` uses to name what the
// filter refuses. A rule that only one of them has fails here.
describe("the copy of the filter's rules in src/gates/pr/judge.ts", () => {
  /** What the notice says of these files, unchanged since the base. */
  function notice(pkg: string, lock: string, mode = "100644") {
    const git = {
      lines: (...args: string[]) => [`${args.includes(LOCKFILE) ? mode : "100644"} blob 0`],
      run: ([, spec = ""]: string[]) => (spec.endsWith(LOCKFILE) ? lock : pkg),
    };
    return runnerChanges(git as unknown as Git, "", "base");
  }
  const LOCKFILE = "package-lock.json";
  const sameText = (pkg: string, lock: string) => {
    const { lines, refused } = notice(pkg, lock);
    const shown = JSON.stringify([pkg.slice(0, 300), lock.slice(0, 300), lines]);
    expect(!refused, shown).toBe(acceptsText(pkg, lock));
    return lines;
  };
  const same = (pkg: unknown, lock: unknown) => {
    const lines = sameText(JSON.stringify(pkg), JSON.stringify(lock));
    expect(lines.length === 0, JSON.stringify([pkg, lock, lines])).toBe(accepts(pkg, lock));
    return lines;
  };
  const PACKAGE = { name: "h", dependencies: { a: "^1.0.0" } };
  const lockOf = (packages: unknown, extra: object = {}) => ({
    lockfileVersion: 3,
    packages,
    ...extra,
  });
  const good = (name: string, extra: object = {}) => ({
    version: "1.0.0",
    resolved: `https://registry.npmjs.org/${name}/-/x-1.0.0.tgz`,
    integrity: "sha512-AA==",
    ...extra,
  });
  const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

  it("agrees on this repository's own files, and says nothing of them", () => {
    expect(same(PKG, LOCK)).toEqual([]);
  });

  it("agrees on folders", () => {
    const names = [
      ..."a|a.b|a~b|a_b|0a|@s/a|@0/a|a.tgzz|tgz|tar|a.tgz|a.TGZ|a.tar|a.tar.gz|a.tarxgz|@s.tgz/a".split(
        "|",
      ),
      ..."A|_a|.a|-a|~a|a b|a%|%61|a:|é|@s|@/a|@S/a|@.s/a|@s/a/b|a/|/a|..|a/node_modules/b".split(
        "|",
      ),
      ..."a/node_modules/@s/b|a/node_modules/|a.tgz/node_modules/b|a/node_modules/b.tar".split("|"),
      "",
      "a\n",
      "\na",
      "a\nnode_modules/b",
      "a\u2028",
    ];
    for (const name of names) {
      const last = name.split("/node_modules/").at(-1) as string;
      same(PACKAGE, lockOf({ [`node_modules/${name}`]: good(last) }));
    }
    for (const key of [
      "a",
      "x/node_modules/a",
      "/node_modules/a",
      "node_modules",
      "x\nnode_modules/a",
    ]) {
      same(PACKAGE, lockOf({ [key]: good("a") }));
    }
  });

  it("agrees on specs, in package.json and in each kind of entry", () => {
    const specs: unknown[] = [
      ..."|^1.0.0|~1|1 - 2|>=1 <2 || 3|*|latest|1.x|1.0.0-rc.1+b|npm:a@1|npm:@s/a@^1|npm:a@|v1".split(
        "|",
      ),
      ..."npm:a|npm:A@1|npm:@s/a|npm:a@.x|npm:@s/a@.|npm:a@npm:b@1|npm:a@x.tgz|.|..|./a|a.b|.1".split(
        "|",
      ),
      ..."x.tgz|x.TAR|x.tar.gz|x.tarxgz|xtgz|a/b|a:b|a@1|a#b|1_0|~/a|=1|%31|é".split("|"),
      ..."git+https://x/y.git|github:o/r|file:x|link:x|workspace:*|https://x/y".split("|"),
      "1\n",
      "\n1",
      "a/b\n1",
      "1\r",
      1,
      null,
      true,
      {},
      ["1"],
    ];
    for (const [n, spec] of specs.entries()) {
      const field = FIELDS[n % FIELDS.length] as string;
      same({ [field]: { r: spec } }, lockOf({ "node_modules/a": good("a") }));
      same(PACKAGE, lockOf({ "": { [field]: { r: spec } } }));
      same(PACKAGE, lockOf({ "node_modules/a": good("a", { dependencies: { r: spec } }) }));
    }
    for (const field of FIELDS) {
      for (const value of [null, {}, [], "x", 1, false, { r: "1", s: "o/r" }]) {
        same({ [field]: value }, lockOf({}));
        same(PACKAGE, lockOf({ "": { [field]: value }, "node_modules/a": good("a") }));
        same(PACKAGE, lockOf({ "node_modules/a": good("a", { [field]: value }) }));
      }
    }
  });

  it("agrees on keys, here and in the filter's own list", () => {
    const listed = /keys - \[([^\]]*)\]/.exec(readFileSync(FILTER, "utf8"))?.[1] ?? "";
    const allowed = [...listed.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
    expect(allowed.length).toBeGreaterThan(10);
    const other = "link inBundle hasShrinkwrap overrides workspaces bundleDependencies".split(" ");
    for (const key of [
      ...allowed,
      ...other,
      "bundledDependencies",
      "Version",
      "x",
      "",
      "__proto__",
    ]) {
      for (const value of [null, true, {}]) {
        const extra = Object.fromEntries([[key, value]]);
        const entry = Object.fromEntries([...Object.entries(good("a")), [key, value]]);
        same(PACKAGE, lockOf({ "node_modules/a": entry }));
        same(PACKAGE, lockOf({ "": extra }));
        same(extra, lockOf({}));
      }
    }
  });

  it("agrees on sources, hashes and names", () => {
    const url = "https://registry.npmjs.org/";
    const values: Record<string, unknown[]> = {
      resolved: [
        ..."a/-/a.tgz|a/-/A_~+-.0.tgz|a/-/.tgz|a/-/a.TGZ|a/-/a.tgz?x|a/-/b/a.tgz|b/-/a.tgz|a/-/a.tar"
          .split("|")
          .map((path) => url + path),
        `${url}a/-/a.tgz\n`,
        `${url}a//-/a.tgz`,
        "http://registry.npmjs.org/a/-/a.tgz",
        `x\n${url}a/-/a.tgz`,
        undefined,
        null,
        1,
      ],
      integrity: [
        "sha512-",
        "sha512",
        "SHA512-A",
        " sha512-A",
        "sha1-A sha512-A",
        undefined,
        1,
        [],
      ],
      name: ["a", "b", "", null, undefined, ["a"], "@s/a"],
    };
    for (const [key, list] of Object.entries(values)) {
      for (const value of list) {
        same(PACKAGE, lockOf({ "node_modules/a": good("a", { [key]: value }) }));
      }
    }
    for (const value of [null, [], "x", 1, {}]) {
      same(PACKAGE, lockOf({ "node_modules/a": value }));
      same(PACKAGE, lockOf({ "": value }));
    }
  });

  it("agrees on whole files", () => {
    const ok = { "node_modules/a": good("a") };
    for (const version of [3, 2, "3", null, undefined, [3]]) {
      same(PACKAGE, lockOf(ok, { lockfileVersion: version }));
    }
    for (const packages of [{}, [], null, undefined, "x", 1]) same(PACKAGE, lockOf(packages));
    for (const value of [null, [], {}, 1, "x"]) {
      same(PACKAGE, value);
      same(value, lockOf(ok));
    }
    for (const char of "<=>|") {
      for (const text of [char.repeat(6), char.repeat(7), `a${char.repeat(8)}b`]) {
        same(PACKAGE, lockOf(ok, { name: text }));
        same(PACKAGE, lockOf(ok, { [text]: 1 }));
        same({ x: [{ y: text }] }, lockOf(ok));
      }
    }
  });

  const OK = lockOf({ "node_modules/a": good("a") });
  const PLAIN = JSON.stringify(PACKAGE);
  const UNPARSED = "package-lock.json: does not parse, so its test runner is unknown";

  it("agrees on a byte order mark, and judges the entries after it", () => {
    const bad = lockOf({ "node_modules/a": good("a", { integrity: "sha1-A" }) });
    expect(sameText(PLAIN, `\uFEFF${JSON.stringify(OK)}`)).toEqual([UNPARSED]);
    expect(sameText(PLAIN, `\uFEFF${JSON.stringify(bad)}`)).toEqual([
      UNPARSED,
      '"package-lock.json: node_modules/a" (integrity is not sha512)',
    ]);
    expect(sameText(`\uFEFF${PLAIN}`, JSON.stringify(OK))).toEqual([]);
    sameText(PLAIN, `\uFEFF\uFEFF${JSON.stringify(OK)}`);
    sameText(`\uFEFF\uFEFF${PLAIN}`, JSON.stringify(OK));
  });

  it("agrees on the escapes of surrogates, in either file", () => {
    const high = "\\ud83d";
    const low = "\\ude00";
    for (const text of [
      ...[high, `${high}x`, `${high}${high}${low}`, `${high}\\n`, `${high}\\u0041`, "\\uDBFF"],
      ...[low, `${low}${high}`, high + low, `\\\\${high.slice(1)}`, `\\\\${high}`, "\\ud7ff"],
      ...[`${high}\\\\${low.slice(1)}`, `${high}\\udfff`, `${high}\\udc00${high}\\udc00`],
    ]) {
      const value = `{"x":"${text}",`;
      sameText(PLAIN.replace("{", value), JSON.stringify(OK));
      sameText(PLAIN, JSON.stringify(OK).replace("{", value));
      sameText(PLAIN, JSON.stringify(OK).replace("{", `{"${text}":1,`));
    }
  });

  it("agrees on the forms of lockfileVersion 3", () => {
    for (const version of "3.0|3e0|0.3e1|30E-1|3E+0|3.00000000000000000000|3.1|-3".split("|")) {
      sameText(PLAIN, JSON.stringify(OK).replace(":3,", `:${version},`));
    }
  });

  it("agrees on a number close to 3 that is not the lockfileVersion", () => {
    const dependencies = { r: "3.0000000000000000001" };
    expect(same(PACKAGE, lockOf({ "node_modules/a": good("a", { dependencies }) }))).toEqual([]);
  });

  it("agrees on scopes and names that are node_modules", () => {
    const own = "node_modules/node_modules";
    for (const [key, name] of [
      ["node_modules/@a/node_modules/node_modules/b", "b"],
      ["node_modules/@a/node_modules", "@a/node_modules"],
      ["node_modules/@node_modules/node_modules/node_modules/b", "b"],
      [own, "node_modules"],
      [`${own}/node_modules/b`, "b"],
      [`${own}/b`, "b"],
      [`${own}/${own}`, "node_modules"],
      ["node_modules/@a/node_modules/b", "b"],
      ["node_modules/@a", "@a"],
      ["node_modules/@a/b/c", "c"],
      ["node_modules/a/", "a"],
    ] as const) {
      same(PACKAGE, lockOf({ [key]: good(name) }));
    }
  });

  it("agrees on how deep values nest", () => {
    // jq 1.7 stops at 256 open values and jq 1.8, the CI runner's, at 10,000: the copy has 1.8's.
    const version = spawnSync("jq", ["--version"], { encoding: "utf8" }).stdout;
    const old = /^jq-1\.[0-7]\b/.test(version);
    const at = old ? [200, 10_001, 200_000] : [200, 300, 9_998, 9_999, 10_001, 200_000];
    for (const depth of at) {
      const list = `{"x":${"[".repeat(depth)}${"]".repeat(depth)},`;
      sameText(PLAIN, JSON.stringify(OK).replace("{", list));
      sameText(PLAIN.replace("{", list), JSON.stringify(OK));
      // An object with a key counts twice.
      const objects = `{"x":${'{"a[\\"":'.repeat(depth / 2)}1${"}".repeat(depth / 2)},`;
      sameText(PLAIN, JSON.stringify(OK).replace("{", objects));
    }
    // Values side by side do not add up.
    sameText(PLAIN, JSON.stringify(OK).replace("{", `{"x":[${'{"a":[]},'.repeat(20_000)}1],`));
  });

  it("names a lockfile that is not a regular file", () => {
    for (const mode of ["120000", "040000"]) {
      const { lines, refused } = notice(PLAIN, JSON.stringify(OK), mode);
      expect([lines, refused]).toEqual([['"package-lock.json" (not a regular file)'], true]);
    }
    expect(notice(PLAIN, JSON.stringify(OK), "100755").lines).toEqual([]);
  });

  // Each of these made an earlier form of the notice throw or run out of memory.
  const text = (value: string) => `{"lockfileVersion":3,"packages":{},"x":${value}}`;
  const folder = `node_modules/${"a/node_modules/".repeat(2_500_000)}a`;
  const accepted: Record<string, () => string> = {
    "a folder of 35 MB": () => JSON.stringify(lockOf({ [folder]: good("a") })),
    "a spec of 48 MB": () =>
      JSON.stringify(
        lockOf({ "node_modules/a": good("a", { dependencies: { r: "1".repeat(48e6) } }) }),
      ),
    "a string of 44 MB of backslashes": () => text(`"${"\\\\".repeat(22e6)}"`),
    "a number of 48 MB": () => text("1".repeat(48e6)),
  };
  for (const [what, lock] of Object.entries(accepted)) {
    it(`says nothing of ${what}`, () => {
      expect(notice(PLAIN, lock())).toEqual({ lines: [], refused: false });
    });
  }

  it("lists no entries when packages is not an object", () => {
    for (const packages of [`"${"a".repeat(5e6)}"`, `[${"0,".repeat(1e6)}0]`]) {
      const lock = `{"lockfileVersion":3,"packages":${packages}}`;
      expect(notice(PLAIN, lock).lines).toEqual([
        '"package-lock.json" (packages is not an object)',
      ]);
    }
  });

  it("lists up to a fixed amount of refused entries, and every change to the test runner", () => {
    const names = Array.from({ length: 50_000 }, (_, i) => `node_modules/a${i}`);
    const lock = lockOf({
      [`node_modules/${"b".repeat(1_100_000)}`]: {},
      ...Object.fromEntries(names.map((name) => [name, {}])),
      "node_modules/vitest": good("vitest"),
    });
    const texts: Record<string, string> = {
      "base:package-lock.json": JSON.stringify(lockOf({})),
      "HEAD:package-lock.json": JSON.stringify(lock),
      "HEAD:package.json": PLAIN,
    };
    const git = { lines: () => ["100644 blob 0"], run: ([, spec = ""]: string[]) => texts[spec] };
    const { lines, refused } = runnerChanges(git as unknown as Git, "", "base");
    expect(refused).toBe(true);
    expect(lines[0]).toMatch(/node_modules\/a0"/);
    expect(lines.at(-2)).toBe('"package-lock.json: node_modules/vitest" (changed)');
    const left = Number(/^and (\d+) more that the install refuses$/.exec(lines.at(-1) ?? "")?.[1]);
    expect(lines.length - 2 + left).toBe(names.length + 1);
    expect(lines.join("\n").length).toBeGreaterThan(900_000);
    expect(lines.join("\n").length).toBeLessThan(1_100_000);
  });

  it("says that the install refuses the files when the one refused entry is too long to list", () => {
    const lock = lockOf({ [`node_modules/${"B".repeat(1_100_000)}`]: good("a") });
    const { lines, refused } = notice(PLAIN, JSON.stringify(lock));
    expect([lines, refused]).toEqual([["and 1 more that the install refuses"], true]);
  });

  it("counts a test runner's entry that is nested too deep to compare as changed", () => {
    // Deeper than JSON.stringify goes, and within what the filter reads.
    const deep = `${"[".repeat(9_000)}${"]".repeat(9_000)}`;
    const lock = JSON.stringify(lockOf({ "node_modules/vitest": good("vitest", { os: "DEEP" }) }));
    const { lines, refused } = notice(PLAIN, lock.replace('"DEEP"', deep));
    expect(lines).toEqual(['"package-lock.json: node_modules/vitest" (changed)']);
    expect(refused).toBe(false);
  });

  it("lists the first refused keys and specs of an entry, and counts the others", () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, "o/r"]));
    const long = { ["z".repeat(5_000)]: 1 };
    const entry = good("a", { ...long, ...many, dependencies: many });
    const [line = ""] = same(PACKAGE, lockOf({ "node_modules/a": entry }));
    expect(line).toContain('the key "k18", the key 6 more');
    expect(line).toContain(
      'outside the registry for "k19", a spec outside the registry for 5 more',
    );
    expect(line).toMatch(/"z{200}…"/);
  });
});
