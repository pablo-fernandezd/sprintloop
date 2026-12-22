// replaceFile when one of its steps fails, or on a system without /proc/self/fd.
import type fs from "node:fs";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceFile } from "../../../src/files/replace.js";

const system = vi.hoisted(() => ({ noProc: false, flushFails: "" }));

vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  const mocked = {
    ...real,
    statSync: (path: string, options: object) =>
      system.noProc && path.startsWith("/proc/self/fd/") ? undefined : real.statSync(path, options),
    fsyncSync: (fd: number) => {
      if (system.flushFails !== "" && real.fstatSync(fd).isDirectory()) {
        throw Object.assign(new Error("flush stopped"), { code: system.flushFails });
      }
      real.fsyncSync(fd);
    },
  };
  return { ...mocked, default: mocked };
});

const start = process.cwd();
let root = "";
let stories = "";
let file = "";
const write = (check = () => {}) => replaceFile(file, root, "new\n", check, "spl-test");
const other = (path: string) => {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "S-001.md"), "other\n");
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "spl-replace-steps-")));
  stories = join(root, ".sprint/stories");
  file = join(stories, "S-001.md");
  mkdirSync(stories, { recursive: true });
  writeFileSync(file, "old\n");
});

afterEach(() => {
  vi.restoreAllMocks();
  system.noProc = false;
  system.flushFails = "";
  process.chdir(start);
  rmSync(root, { recursive: true, force: true });
});

/** Runs `act` just before change number `at` of the working folder. */
function beforeChdir(at: number, act: () => void): void {
  const chdir = process.chdir.bind(process);
  let count = 0;
  vi.spyOn(process, "chdir").mockImplementation((path) => {
    if (++count === at) act();
    chdir(path);
  });
}

describe("replaceFile: the flush of the folder", () => {
  it("fails with a message that says the file was replaced", () => {
    system.flushFails = "EIO";
    expect(() => write()).toThrow(
      `${file} was replaced, but its folder was not flushed to disk: flush stopped`,
    );
    expect(readFileSync(file, "utf8")).toBe("new\n");
    expect(readdirSync(stories)).toEqual(["S-001.md"]);
    expect(process.cwd()).toBe(start);
  });

  it.each(["EINVAL", "ENOTSUP"])("is left out where the file system answers %s", (code) => {
    system.flushFails = code;
    expect(() => write()).not.toThrow();
    expect(readFileSync(file, "utf8")).toBe("new\n");
  });
});

describe("replaceFile: a file that is not a regular one when its mode is read", () => {
  it("is refused, and what it leads to stays as it was", () => {
    renameSync(file, join(root, "held.md"));
    symlinkSync(join(root, "held.md"), file);
    expect(() => write()).toThrow(`refusing ${file}: not a regular file`);
    expect(readFileSync(join(root, "held.md"), "utf8")).toBe("old\n");
    expect(readdirSync(stories)).toEqual(["S-001.md"]);
  });
});

describe("replaceFile without /proc/self/fd", () => {
  beforeEach(() => {
    system.noProc = true;
  });

  it("replaces the file, also below a root that is a link", () => {
    write();
    expect(readFileSync(file, "utf8")).toBe("new\n");
    const link = join(root, "link");
    symlinkSync(root, link);
    replaceFile(join(link, ".sprint/stories/S-001.md"), link, "newer\n", () => {}, "spl-test");
    expect(readFileSync(file, "utf8")).toBe("newer\n");
    expect(process.cwd()).toBe(start);
  });

  it("writes nothing in another folder that has come to the same path", () => {
    beforeChdir(1, () => {
      renameSync(stories, join(root, "was"));
      other(stories);
    });
    expect(() => write()).toThrow(`${stories} no longer leads to the same folder`);
    expect(readFileSync(file, "utf8")).toBe("other\n");
    expect(readdirSync(stories)).toEqual(["S-001.md"]);
    expect(readFileSync(join(root, "was/S-001.md"), "utf8")).toBe("old\n");
    expect(process.cwd()).toBe(start);
  });

  // Changes of the working folder: 1 in, 2 back for the second check, 3 in, 4 back.
  it.each([
    { at: 2, replaced: false },
    { at: 4, replaced: true },
  ])("ends in / when the caller's folder is another one at change $at", ({ at, replaced }) => {
    const caller = join(root, "caller");
    mkdirSync(caller);
    process.chdir(caller);
    beforeChdir(at, () => {
      renameSync(caller, `${caller}-was`);
      other(caller);
    });
    let message = "";
    try {
      write();
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(`cannot go back to the working folder: ${caller}`);
    expect(message.startsWith(`${file} was replaced, but `)).toBe(replaced);
    expect(message.split("\n")).toHaveLength(1);
    expect(process.cwd()).toBe("/");
    expect(readFileSync(file, "utf8")).toBe(replaced ? "new\n" : "old\n");
    expect(readdirSync(stories)).toEqual(["S-001.md"]);
    expect(readdirSync(caller)).toEqual(["S-001.md"]);
  });
});
