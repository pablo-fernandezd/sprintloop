import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkNoLinks, replaceFile } from "../../../src/files/replace.js";
import { writeIssueNumber } from "../../../src/sync/github/writeback.js";

let root = "";
let file = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spl-replace-"));
  mkdirSync(join(root, ".sprint/stories"), { recursive: true });
  file = join(root, ".sprint/stories/S-001.md");
  writeFileSync(file, "old\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkNoLinks", () => {
  it("accepts a regular file under real folders", () => {
    expect(() => checkNoLinks(file, root)).not.toThrow();
  });

  it("accepts a root that is itself a link", () => {
    const link = `${root}-link`;
    symlinkSync(root, link);
    try {
      expect(() => checkNoLinks(join(link, ".sprint/stories/S-001.md"), link)).not.toThrow();
    } finally {
      rmSync(link);
    }
  });

  it("refuses a path outside the root, the root itself and a missing file", () => {
    expect(() => checkNoLinks(join(tmpdir(), "x.md"), root)).toThrow(/refusing/);
    expect(() => checkNoLinks(root, root)).toThrow(/refusing/);
    expect(() => checkNoLinks(join(root, ".sprint/stories/S-009.md"), root)).toThrow(/refusing/);
  });

  it("refuses a folder in the place of the file and a file in the place of a folder", () => {
    mkdirSync(join(root, ".sprint/stories/S-002.md"));
    expect(() => checkNoLinks(join(root, ".sprint/stories/S-002.md"), root)).toThrow(/refusing/);
    expect(() => checkNoLinks(join(file, "S-003.md"), root)).toThrow(/refusing/);
  });

  it("refuses a file with more than one hard link and names it", () => {
    linkSync(file, join(root, "copy.md"));
    expect(() => checkNoLinks(file, root)).toThrow(`refusing ${file}: it has 2 hard links`);
    rmSync(join(root, "copy.md"));
    expect(() => checkNoLinks(file, root)).not.toThrow();
  });

  it("names the link it refuses", () => {
    symlinkSync("stories", join(root, ".sprint/other"));
    expect(() => checkNoLinks(join(root, ".sprint/other/S-001.md"), root)).toThrow(
      `${join(root, ".sprint/other")} is not a folder`,
    );
  });
});

describe("replaceFile", () => {
  it("replaces the bytes, keeps the mode and leaves no other file", () => {
    chmodSync(file, 0o600);
    let checks = 0;
    replaceFile(file, root, "new\n", () => checks++, "spl-test");
    expect(readFileSync(file, "utf8")).toBe("new\n");
    expect(statSync(file).mode & 0o7777).toBe(0o600);
    expect(checks).toBe(2);
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });

  it("keeps only the permission bits of the mode", () => {
    chmodSync(file, 0o4755);
    replaceFile(file, root, "new\n", () => {}, "spl-test");
    expect(statSync(file).mode & 0o7777).toBe(0o755);
  });

  it("stops before creating anything when the first check fails", () => {
    expect(() =>
      replaceFile(
        file,
        root,
        "new\n",
        () => {
          throw new Error("refused");
        },
        "spl-test",
      ),
    ).toThrow("refused");
    expect(readFileSync(file, "utf8")).toBe("old\n");
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });

  it("removes the new file when the second check fails", () => {
    let checks = 0;
    const check = () => {
      checks++;
      if (checks === 2) throw new Error("refused");
    };
    expect(() => replaceFile(file, root, "new\n", check, "spl-test")).toThrow("refused");
    expect(readFileSync(file, "utf8")).toBe("old\n");
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });

  it("runs the check in the caller's working folder and comes back to it", () => {
    const start = process.cwd();
    const seen: string[] = [];
    process.chdir(root);
    const here = process.cwd();
    try {
      replaceFile(relative(here, file), ".", "new\n", () => seen.push(process.cwd()), "spl-test");
      expect(process.cwd()).toBe(here);
      const fail = () => {
        if (seen.push(process.cwd()) === 4) throw new Error("refused");
      };
      expect(() => replaceFile(".sprint/stories/S-001.md", ".", "x\n", fail, "spl-test")).toThrow();
      expect(process.cwd()).toBe(here);
    } finally {
      process.chdir(start);
    }
    expect(seen).toEqual([here, here, here, here]);
    expect(readFileSync(file, "utf8")).toBe("new\n");
  });

  it("writes an absolute path from a working folder that cannot be read or searched", () => {
    const start = process.cwd();
    const shut = join(root, "shut");
    mkdirSync(shut);
    for (const mode of [0o100, 0o000]) {
      process.chdir(root);
      chmodSync(shut, 0o700);
      process.chdir(shut);
      try {
        chmodSync(shut, mode);
        replaceFile(file, root, `mode ${mode}\n`, () => checkNoLinks(file, root), "spl-test");
      } finally {
        process.chdir(start);
      }
      expect(readFileSync(file, "utf8")).toBe(`mode ${mode}\n`);
    }
  });

  it.each([1, 2])("refuses a folder replaced during check %i and names it", (when) => {
    const stories = join(root, ".sprint/stories");
    mkdirSync(join(root, ".sprint/next"));
    writeFileSync(join(root, ".sprint/next/S-001.md"), "other\n");
    let checks = 0;
    const check = () => {
      if (++checks !== when) return;
      renameSync(stories, join(root, ".sprint/was"));
      renameSync(join(root, ".sprint/next"), stories);
    };
    expect(() => replaceFile(file, root, "new\n", check, "spl-test")).toThrow(
      `refusing ${file}: ${stories} is no longer the folder that was checked`,
    );
    expect(readFileSync(file, "utf8")).toBe("other\n");
    expect(readdirSync(stories)).toEqual(["S-001.md"]);
    expect(readdirSync(join(root, ".sprint/was"))).toEqual(["S-001.md"]);
    expect(readFileSync(join(root, ".sprint/was/S-001.md"), "utf8")).toBe("old\n");
  });

  it("leaves no descriptor open, whether it succeeds or not", () => {
    const open = () => readdirSync("/proc/self/fd").length;
    if (!statSync("/proc/self/fd", { throwIfNoEntry: false })) return;
    const before = open();
    const refuse = () => {
      throw new Error("refused");
    };
    for (let i = 0; i < 20; i++) {
      replaceFile(file, root, "new\n", () => {}, "spl-test");
      expect(() => replaceFile(file, root, "new\n", refuse, "spl-test")).toThrow("refused");
    }
    expect(open()).toBeLessThan(before + 10);
  });

  it("is what spl sync push writes an issue number with, from a relative root too", () => {
    writeFileSync(file, "---\nid: S-001\n---\n\nText.\n");
    const start = process.cwd();
    process.chdir(root);
    try {
      writeIssueNumber(".sprint/stories/S-001.md", ".", 12);
    } finally {
      process.chdir(start);
    }
    expect(readFileSync(file, "utf8")).toBe("---\nid: S-001\nissue: 12\n---\n\nText.\n");
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });

  it("reads a root such as link/.. as the checks do, for spl sync push too", () => {
    const story = "---\nid: S-001\n---\n";
    writeFileSync(file, story);
    const other = join(root, "other");
    mkdirSync(join(other, "inner"), { recursive: true });
    mkdirSync(join(other, ".sprint/stories"), { recursive: true });
    writeFileSync(join(other, ".sprint/stories/S-001.md"), story);
    symlinkSync(join(other, "inner"), join(root, "link"));
    const theirs = join(other, ".sprint/stories/S-001.md");
    const written = "---\nid: S-001\nissue: 12\n---\n";
    writeIssueNumber(file, `${root}/link/..`, 12);
    expect(readFileSync(file, "utf8")).toBe(written);
    expect(readFileSync(theirs, "utf8")).toBe(story);

    // The same text inside a link: the system follows it to the other folder.
    writeFileSync(file, story);
    symlinkSync("link/..", join(root, "current"));
    const current = join(root, "current");
    writeIssueNumber(join(current, ".sprint/stories/S-001.md"), current, 12);
    expect(readFileSync(theirs, "utf8")).toBe(written);
    expect(readFileSync(file, "utf8")).toBe(story);
  });
});
