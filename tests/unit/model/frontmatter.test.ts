import { describe, expect, it } from "vitest";
import { locateFrontMatter, parseFrontMatter } from "../../../src/model/frontmatter.js";

describe("parseFrontMatter", () => {
  it("splits nested YAML front matter from the body", () => {
    const text = '---\nid: S-001\nscope:\n  include:\n    - "src/**"\n---\n\n## Story\n';
    const { data, body } = parseFrontMatter(text);
    expect(data).toEqual({ id: "S-001", scope: { include: ["src/**"] } });
    expect(body).toBe("\n## Story\n");
  });

  it("accepts Windows line endings", () => {
    const { data } = parseFrontMatter("---\r\nid: S-002\r\n---\r\nbody");
    expect(data).toEqual({ id: "S-002" });
  });

  it("ignores a UTF-8 byte order mark", () => {
    const { data } = parseFrontMatter("\uFEFF---\nid: S-003\n---\n");
    expect(data).toEqual({ id: "S-003" });
  });

  it("accepts fences with trailing spaces and locates the YAML block", () => {
    const text = "--- \nid: S-004\n---  \nbody";
    expect(parseFrontMatter(text)).toEqual({ data: { id: "S-004" }, body: "body" });
    const range = locateFrontMatter(text);
    expect(range && text.slice(range.start, range.end)).toBe("id: S-004");
  });

  it("rejects a file without front matter", () => {
    expect(() => parseFrontMatter("# Just a heading\n")).toThrow(/front matter/);
  });
});
