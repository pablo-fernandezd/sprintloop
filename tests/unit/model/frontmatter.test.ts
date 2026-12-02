import { describe, expect, it } from "vitest";
import { parseFrontMatter } from "../../../src/model/frontmatter.js";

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

  it("rejects a file without front matter", () => {
    expect(() => parseFrontMatter("# Just a heading\n")).toThrow(/front matter/);
  });
});
