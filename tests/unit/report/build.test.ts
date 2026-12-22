import { describe, expect, it } from "vitest";
import { problemText } from "../../../src/report/build.js";

describe("problemText", () => {
  it("drops the system call and the path of a file system error", () => {
    expect(problemText("EACCES: permission denied, open '/a b/it's, here/x.md'")).toBe(
      "EACCES: permission denied",
    );
    expect(problemText("EISDIR: illegal operation on a directory, read")).toBe(
      "EISDIR: illegal operation on a directory",
    );
    expect(problemText("ENAMETOOLONG: name too long, link '/a' -> '/b'")).toBe(
      "ENAMETOOLONG: name too long",
    );
  });

  it("drops the whole path when a folder name holds a line break", () => {
    expect(problemText("EACCES: permission denied, open '/a\nb/c\r\nd/x.md'")).toBe(
      "EACCES: permission denied",
    );
  });

  it("keeps the first line of any other message", () => {
    expect(problemText("not a regular file")).toBe("not a regular file");
    expect(problemText("bad indent at line 3, column 1:\n\nstatus: [\n        ^\n")).toBe(
      "bad indent at line 3, column 1",
    );
  });
});
