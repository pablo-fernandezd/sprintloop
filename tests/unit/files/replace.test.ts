import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkNoLinks, replaceFile } from "../../../src/files/replace.js";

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
    replaceFile(file, "new\n", () => checks++, "spl-test");
    expect(readFileSync(file, "utf8")).toBe("new\n");
    expect(statSync(file).mode & 0o7777).toBe(0o600);
    expect(checks).toBe(2);
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });

  it("keeps only the permission bits of the mode", () => {
    chmodSync(file, 0o4755);
    replaceFile(file, "new\n", () => {}, "spl-test");
    expect(statSync(file).mode & 0o7777).toBe(0o755);
  });

  it("stops before creating anything when the first check fails", () => {
    expect(() =>
      replaceFile(
        file,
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
    expect(() => replaceFile(file, "new\n", check, "spl-test")).toThrow("refused");
    expect(readFileSync(file, "utf8")).toBe("old\n");
    expect(readdirSync(join(root, ".sprint/stories"))).toEqual(["S-001.md"]);
  });
});
