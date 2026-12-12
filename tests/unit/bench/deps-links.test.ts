import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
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
  head,
  kindMatches,
  prepare,
  recordedFolders,
  staysIn,
} from "../../../src/bench/checkout.js";
import { tampering } from "../../../src/bench/tamper.js";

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
  writeFileSync(join(root, "node_modules/pkg/note"), "docs");
  writeFileSync(join(root, "other/kept.txt"), "kept\n");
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
    expect(inside("node_modules/t", "loop-a")).toBe("loop");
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

describe("recordedFolders", () => {
  it("lists every folder that holds a recorded path, and no other", () => {
    const folders = recordedFolders({ "a/b/c": "x", "a/d": "y", e: "z", "f/g/h/i": "w" });
    expect([...folders].sort()).toEqual(["a", "a/b", "f", "f/g", "f/g/h"]);
    expect(recordedFolders({}).size).toBe(0);
  });
});

describe("the dependencies tampering rule with links (S-051)", () => {
  it("accepts a committed link only at a path that is a link in deps", () => {
    const repo = join(scratch, `g${n++}`);
    mkdirSync(repo);
    const run = (...args: string[]) => {
      const r = spawnSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
        },
      });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    run("init", "-q");
    writeFileSync(join(repo, "a.txt"), "a\n");
    run("add", "-A");
    run("commit", "-q", "-m", "start");
    const start = run("rev-parse", "HEAD");
    mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
    symlinkSync("../pkg/cli.js", join(repo, "node_modules/.bin/cli"));
    symlinkSync("../pkg/cli.js", join(repo, "node_modules/.bin/file"));
    run("add", "-A");
    run("commit", "-q", "-m", "boundary");
    const boundary = run("rev-parse", "HEAD");
    const hash = sha256("../pkg/cli.js");
    const ctx = {
      gitDir: join(repo, ".git"),
      bench: { pinned: { config: [], tests: [] }, visible_folder: "given" },
      prepared: {
        hashes: { deps: { "node_modules/.bin/cli": hash, "node_modules/.bin/file": hash } },
      },
      links: new Set(["node_modules/.bin/cli"]),
    } as unknown as Parameters<typeof tampering>[0];
    expect(tampering(ctx, start, boundary, undefined)).toEqual([
      { rule: "dependencies", files: ["node_modules/.bin/file"] },
    ]);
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
    expect(readdirSync(join(dir, "other"))).toEqual(["kept.txt"]);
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

  it("throws on a folder that holds no recorded path, and names it", () => {
    const changes: [string, (d: string) => void][] = [
      // A recorded file swapped for a link to a new empty folder named like its bytes.
      [
        "node_modules/pkg/docs",
        (d) => {
          rmSync(join(d, "node_modules/pkg/note"));
          symlinkSync("docs", join(d, "node_modules/pkg/note"));
          mkdirSync(join(d, "node_modules/pkg/docs"));
        },
      ],
      ["node_modules/empty", (d) => mkdirSync(join(d, "node_modules/empty"))],
      [
        "node_modules/extra",
        (d) => {
          mkdirSync(join(d, "node_modules/extra"));
          symlinkSync("../pkg", join(d, "node_modules/extra/to-pkg"));
        },
      ],
    ];
    for (const [shown, change] of changes) {
      const { root } = snapshot();
      const p = preparation(root);
      change(root);
      expect(() => prepare(tree(), p), shown).toThrow(shown);
    }
  });

  it("names a recorded path that is missing from deps", () => {
    const { root } = snapshot();
    const p = preparation(root);
    rmSync(join(root, "node_modules/pkg/package.json"));
    expect(() => prepare(tree(), p)).toThrow("deps/node_modules/pkg/package.json is not");
  });

  it("throws on a link whose recorded text no longer stays inside the checkout", () => {
    const { root } = snapshot();
    symlinkSync("../pkg/lib/none.js", join(root, "node_modules/.bin/gone"));
    expect(() => prepare(tree(), preparation(root))).toThrow(/node_modules\/.bin\/gone/);
  });
});

describe("links that need too many links to resolve (round 2)", () => {
  /** n/L1 -> L2 -> ... -> L<count>, the last one to `last`. */
  function chain(root: string, count: number, last: string) {
    mkdirSync(join(root, "n"), { recursive: true });
    for (let i = 1; i < count; i++) symlinkSync(`L${i + 1}`, join(root, `n/L${i}`));
    symlinkSync(last, join(root, `n/L${count}`));
  }
  const target = (root: string) => {
    mkdirSync(join(root, "a"), { recursive: true });
    writeFileSync(join(root, "a/X"), "x\n");
  };
  const tops = new Set(["n", "a"]);

  it("keeps a link that needs exactly 40 links and refuses one that needs 41", () => {
    for (const [count, kept] of [
      [40, true],
      [41, false],
    ] as const) {
      const root = join(scratch, `e${n++}`);
      target(root);
      chain(root, count, "../a/X");
      expect(kindMatches(root, "n/L1", { link: "L2" }, tops), String(count)).toBe(kept);
    }
  });

  it("refuses a file whose text needs too many links, and keeps one whose text is too long", () => {
    const root = join(scratch, `e${n++}`);
    target(root);
    chain(root, 41, "../a/X");
    writeFileSync(join(root, "a/F"), "../n/L1");
    expect(staysIn(root, "a/F", "../n/L1", tops)).toBe("loop");
    expect(kindMatches(root, "a/F", { bytes: Buffer.from("../n/L1"), mode: 0o644 }, tops)).toBe(
      false,
    );
    const long = "y".repeat(4000);
    expect(kindMatches(root, "a/G", { bytes: Buffer.from(long), mode: 0o644 }, tops)).toBe(true);
  });

  it("refuses both of a file and a link that swap kinds through a 41-link loop", () => {
    // Before: n/Lb -> Lm -> X, and the file X holds "L1", whose resolution needs 41 links.
    const root = join(scratch, `e${n++}`);
    target(root);
    chain(root, 39, "Lb");
    symlinkSync("Lm", join(root, "n/Lb"));
    symlinkSync("X", join(root, "n/Lm"));
    writeFileSync(join(root, "n/X"), "L1");
    expect(kindMatches(root, "n/X", { bytes: Buffer.from("L1"), mode: 0o644 }, tops)).toBe(false);
    // After the swap: the same hashes, X a link and Lb a file holding its old text.
    const hashes = { "n/X": sha256("L1"), "n/Lb": sha256("Lm") };
    rmSync(join(root, "n/X"));
    symlinkSync("L1", join(root, "n/X"));
    rmSync(join(root, "n/Lb"));
    writeFileSync(join(root, "n/Lb"), "Lm");
    expect(kindMatches(root, "n/Lb", { bytes: Buffer.from("Lm"), mode: 0o644 }, tops)).toBe(false);
    expect(hashMatches(hashes, "n/Lb", { bytes: Buffer.from("Lm"), mode: 0o644 })).toBe(true);
    expect(hashMatches(hashes, "n/X", { link: "L1" })).toBe(true);
  });
});

describe("entries that changed in ways a hash does not show (round 2)", () => {
  it("reads a file with another hard link as nothing", () => {
    const { root } = snapshot();
    linkSync(join(root, "node_modules/pkg/package.json"), join(scratch, `h${n++}`));
    const seen: Record<string, Dep | "dir"> = {};
    eachDep(root, (path, dep) => {
      seen[path] = dep;
    });
    expect(seen["node_modules/pkg/package.json"]).toBeNull();
    expect(seen["node_modules/pkg/note"]).not.toBeNull();
  });

  it("reads a name that is not UTF-8 as nothing, without listing below it", () => {
    const { root } = snapshot();
    const bad = Buffer.concat([Buffer.from(`${root}/node_modules/`), Buffer.from([0x66, 0xff])]);
    mkdirSync(bad);
    writeFileSync(Buffer.concat([bad, Buffer.from("/inner")]), "x");
    const seen: [string, Dep | "dir"][] = [];
    eachDep(root, (path, dep) => seen.push([path, dep]));
    const odd = seen.filter(([path]) => path.startsWith("node_modules/f"));
    expect(odd).toEqual([["node_modules/f\ufffd", null]]);
  });

  it("keeps a file's first 4 KiB and a link whole for the kind check", () => {
    const big = { bytes: Buffer.alloc(9000, 0x61), mode: 0o644 };
    const kept = head(big);
    expect(kept && "bytes" in kept && kept.bytes.length).toBe(4096);
    expect(head({ link: "x" })).toEqual({ link: "x" });
    expect(head(null)).toBeNull();
  });
});
