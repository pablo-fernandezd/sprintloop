import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type Dep,
  eachDep,
  hashMatches,
  kindMatches,
  prepare,
  staysIn,
} from "../../../src/bench/checkout.js";

const scratch = mkdtempSync(join(tmpdir(), "s051-unit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
let n = 0;

/** A snapshot like npm's: a package with a command, a .bin link to it and a folder link. */
function snapshot() {
  const root = join(scratch, `d${n++}`);
  mkdirSync(join(root, "node_modules/pkg/lib"), { recursive: true });
  mkdirSync(join(root, "node_modules/.bin"));
  mkdirSync(join(root, "other"));
  writeFileSync(join(root, "node_modules/pkg/lib/cli.js"), "#!/bin/sh\necho hi\n");
  chmodSync(join(root, "node_modules/pkg/lib/cli.js"), 0o755);
  writeFileSync(join(root, "node_modules/pkg/package.json"), "{}\n");
  symlinkSync("../pkg/lib/cli.js", join(root, "node_modules/.bin/cli"));
  symlinkSync("pkg", join(root, "node_modules/alias"));
  return { root, tops: new Set(readdirSync(root)) };
}

describe("staysIn", () => {
  const { root, tops } = snapshot();
  const inside = (path: string, text: string) => staysIn(root, path, text, tops);

  it("accepts npm's relative links to a file and to a folder", () => {
    expect(inside("node_modules/.bin/cli", "../pkg/lib/cli.js")).toBe(true);
    expect(inside("node_modules/alias", "pkg")).toBe(true);
    expect(inside("node_modules/x", "../other")).toBe(true);
  });

  it("follows other links inside the snapshot, as the kernel does", () => {
    expect(inside("node_modules/.bin/y", "../alias/lib/cli.js")).toBe(true);
    expect(inside("node_modules/.bin/z", "cli")).toBe(true);
  });

  it("refuses absolute targets and targets not in normal form", () => {
    for (const text of [
      join(root, "node_modules/pkg/lib/cli.js"),
      "../pkg/./lib/cli.js",
      "./cli",
      "../pkg//lib/cli.js",
      "../alias/../pkg/lib/cli.js",
      "../pkg/lib/../lib/cli.js",
      "",
      "a\0b",
    ])
      expect(inside("node_modules/.bin/t", text), text).toBe(false);
  });

  it("refuses a target that resolves to the snapshot's root or above it", () => {
    expect(inside("node_modules/up", "..")).toBe(false);
    expect(inside("node_modules/.bin/t", "../..")).toBe(false);
    expect(inside("node_modules/.bin/t", "../../../outside")).toBe(false);
  });

  it("refuses a path that leaves the snapshot and comes back by its name", () => {
    const back = `../../../${root.split("/").at(-1)}/node_modules/pkg/lib/cli.js`;
    expect(inside("node_modules/.bin/t", back)).toBe(false);
  });

  it("refuses dangling targets, loops and targets too long to resolve", () => {
    expect(inside("node_modules/.bin/t", "../pkg/lib/none.js")).toBe(false);
    symlinkSync("loop-b", join(root, "node_modules/loop-a"));
    symlinkSync("loop-a", join(root, "node_modules/loop-b"));
    expect(inside("node_modules/t", "loop-a")).toBe(false);
    expect(inside("node_modules/.bin/t", `${"a/".repeat(3000)}x`)).toBe(false);
  });

  it("refuses the #118 chains: a self link then .., and a link to the parent", () => {
    symlinkSync(".", join(root, "node_modules/s0"));
    expect(inside("node_modules/s0", ".")).toBe(true);
    expect(inside("node_modules/g", "s0/../../outside")).toBe(false);
    expect(inside("node_modules/p", "..")).toBe(false);
  });

  it("refuses a target that resolves outside the listed top-level entries", () => {
    expect(staysIn(root, "node_modules/x", "../other", new Set(["node_modules"]))).toBe(false);
  });
});

describe("kindMatches and hashMatches", () => {
  const { root, tops } = snapshot();
  const link = (text: string): Dep => ({ link: text });
  const file = (text: string): Dep => ({ bytes: Buffer.from(text), mode: 0o644 });

  it("takes a link whose text stays inside for a link, and a file for a file", () => {
    expect(kindMatches(root, "node_modules/.bin/cli", link("../pkg/lib/cli.js"), tops)).toBe(true);
    expect(kindMatches(root, "node_modules/pkg/package.json", file("{}\n"), tops)).toBe(true);
  });

  it("refuses a file whose bytes would read as a link inside, and a link that would not", () => {
    expect(kindMatches(root, "node_modules/.bin/cli", file("../pkg/lib/cli.js"), tops)).toBe(false);
    expect(kindMatches(root, "node_modules/pkg/package.json", link("{}\n"), tops)).toBe(false);
    expect(kindMatches(root, "x", null, tops)).toBe(false);
  });

  it("matches a link's text or a file's bytes against the hash recorded for its path only", () => {
    const hashes = { a: sha256("../pkg/lib/cli.js"), b: sha256("{}\n") };
    expect(hashMatches(hashes, "a", link("../pkg/lib/cli.js"))).toBe(true);
    expect(hashMatches(hashes, "a", file("../pkg/lib/cli.js"))).toBe(true);
    expect(hashMatches(hashes, "b", link("../pkg/lib/cli.js"))).toBe(false);
    expect(hashMatches(hashes, "c", file("{}\n"))).toBe(false);
    expect(hashMatches(hashes, "constructor", file("{}\n"))).toBe(false);
    expect(hashMatches(hashes, "a", null)).toBe(false);
  });
});

describe("eachDep", () => {
  it("lists folders before what they hold and reads links and files without following", () => {
    const { root } = snapshot();
    const seen: [string, Dep | "dir"][] = [];
    eachDep(root, (path, dep) => seen.push([path, dep]));
    const byPath = Object.fromEntries(seen);
    expect(byPath["node_modules/.bin/cli"]).toEqual({ link: "../pkg/lib/cli.js" });
    expect(byPath["node_modules/alias"]).toEqual({ link: "pkg" });
    expect(byPath["node_modules/pkg/lib/cli.js"]).toEqual({
      bytes: Buffer.from("#!/bin/sh\necho hi\n"),
      mode: 0o755,
    });
    const paths = seen.map(([p]) => p);
    expect(paths.indexOf("node_modules/pkg")).toBeLessThan(paths.indexOf("node_modules/pkg/lib"));
    expect(paths.filter((p) => p.startsWith("node_modules/alias/"))).toEqual([]);
  });

  it("gives null for a FIFO, without opening it to read", () => {
    const { root } = snapshot();
    const fifo = join(root, "node_modules/fifo");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    const seen: Record<string, Dep | "dir"> = {};
    eachDep(root, (path, dep) => {
      seen[path] = dep;
    });
    expect(seen["node_modules/fifo"]).toBeNull();
  });

  it("throws when the folder to read is a link or missing", () => {
    const { root } = snapshot();
    const linked = join(scratch, `l${n++}`);
    symlinkSync(root, linked);
    expect(() => eachDep(linked, () => {})).toThrow(/changed while it was read/);
    expect(() => eachDep(join(scratch, "none"), () => {})).toThrow();
  });
});

describe("prepare's copy of deps (S-051)", () => {
  function preparation(deps: string) {
    const hashes: Record<string, string> = {};
    eachDep(deps, (path, dep) => {
      if (dep && dep !== "dir") hashes[path] = sha256("link" in dep ? dep.link : dep.bytes);
    });
    return {
      gitDir: join(scratch, "no-git"),
      start: new Map<string, string>(),
      bench: { pinned: { config: [], tests: [] } },
      deps,
      prepared: { hashes: { deps: hashes } },
    };
  }
  const tree = () => {
    const dir = join(scratch, `t${n++}`);
    mkdirSync(join(dir, "node_modules/stale"), { recursive: true });
    writeFileSync(join(dir, "kept.txt"), "kept\n");
    return dir;
  };

  it("copies each link with its text, each file with its bytes and mode, and keeps the rest", () => {
    const { root } = snapshot();
    const dir = tree();
    prepare(dir, preparation(root));
    expect(readlinkSync(join(dir, "node_modules/.bin/cli"))).toBe("../pkg/lib/cli.js");
    expect(readlinkSync(join(dir, "node_modules/alias"))).toBe("pkg");
    const cli = join(dir, "node_modules/pkg/lib/cli.js");
    expect(lstatSync(cli).isFile()).toBe(true);
    expect(statSync(cli).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(dir, "node_modules/pkg/package.json"), "utf8")).toBe("{}\n");
    expect(readdirSync(join(dir, "node_modules")).sort()).toEqual([".bin", "alias", "pkg"]);
    expect(readdirSync(join(dir, "other"))).toEqual([]);
    expect(readFileSync(join(dir, "kept.txt"), "utf8")).toBe("kept\n");
  });

  it("throws on a link with another text, a file in a link's place, or a missing entry", () => {
    for (const change of [
      (d: string) => {
        rmSync(join(d, "node_modules/.bin/cli"));
        symlinkSync("../pkg/package.json", join(d, "node_modules/.bin/cli"));
      },
      (d: string) => {
        rmSync(join(d, "node_modules/.bin/cli"));
        writeFileSync(join(d, "node_modules/.bin/cli"), "../pkg/lib/cli.js");
      },
      (d: string) => rmSync(join(d, "node_modules/pkg/package.json")),
    ]) {
      const { root } = snapshot();
      const p = preparation(root);
      change(root);
      expect(() => prepare(tree(), p)).toThrow(/is not what prepare.json records/);
    }
  });

  it("throws on a link whose recorded text no longer stays inside the checkout", () => {
    const { root } = snapshot();
    symlinkSync("../pkg/lib/none.js", join(root, "node_modules/.bin/gone"));
    expect(() => prepare(tree(), preparation(root))).toThrow(/node_modules\/.bin\/gone/);
  });
});
