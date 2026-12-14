import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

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

function accepts(pkg: unknown, lock: unknown): boolean {
  const dir = mkdtempSync(join(tmpdir(), "spl-registry-only-"));
  dirs.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify(lock));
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
