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

describe("includeOf, the test option's own list", () => {
  it("strips a leading ./ and reads only the include of test", () => {
    const text = `export default defineConfig({
      // include: ["comment/**"]
      optimizeDeps: { include: ["yaml"] },
      test: { coverage: { include: ["src/**"] }, include: ["./tests/**/*.test.ts"] },
    });`;
    expect(includeOf(text, "x")).toEqual(["tests/**/*.test.ts"]);
  });

  it("uses the default when only another option has an include", () => {
    const text = 'export default { test: { coverage: { include: ["src/**"] } } };';
    expect(includeOf(text, "x")).toEqual(VITEST_DEFAULT_INCLUDE);
  });

  it("reads a quoted include key, and fails closed on an include it cannot place", () => {
    expect(includeOf('export default { "test": { "include": ["a/*.ts"] } };', "x")).toEqual([
      "a/*.ts",
    ]);
    expect(() =>
      includeOf('const t = { include: ["a"] }; export default { test: t };', "x"),
    ).toThrow(/include must be/);
    expect(() =>
      includeOf('export default { test: { include: ["a"] }, other: { include: ["b"] } };', "x"),
    ).toThrow(/include must be/);
  });
});
