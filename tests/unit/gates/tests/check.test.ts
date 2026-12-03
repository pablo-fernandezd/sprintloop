import { describe, expect, it } from "vitest";
import { includeOf, VITEST_DEFAULT_INCLUDE } from "../../../../src/gates/tests/check.js";

describe("includeOf", () => {
  it("uses Vitest's default when there is no include", () => {
    expect(includeOf("export default {};", "vitest.config.ts")).toEqual(VITEST_DEFAULT_INCLUDE);
  });

  it("reads a list of string literals, with braces, brackets and commas inside them", () => {
    const text = `defineConfig({ test: { include: [\n  "a/**/*.{test,spec}.?(c|m)[jt]s?(x)",\n  'b/*.ts',\n] } })`;
    expect(includeOf(text, "x")).toEqual(["a/**/*.{test,spec}.?(c|m)[jt]s?(x)", "b/*.ts"]);
  });

  it.each([
    ["a variable", "include: patterns"],
    ["an empty list", "include: []"],
    ["two lists", 'include: ["a"], coverage: { include: ["b"] }'],
    ["an escape", 'include: ["a\\"b"]'],
    ["a template literal", "include: [`a`]"],
    ["a spread", 'include: [..."a"]'],
    ["an unclosed list", 'include: ["a"'],
    ["an empty string", 'include: [""]'],
  ])("fails closed on %s", (_, text) => {
    expect(() => includeOf(text, "vitest.config.ts")).toThrow(/include must be/);
  });
});
