import { describe, expect, it } from "vitest";
import { setupFilesOf } from "../../../../src/gates/pr/trusted.js";

describe("setupFilesOf", () => {
  it("reads no entry when the configuration names none", () => {
    expect(setupFilesOf("export default { test: { include: ['a'] } };", "x")).toEqual([]);
  });

  it("reads a string or a list for each key, quoted keys included, without a leading ./", () => {
    const text = `export default { test: { "setupFiles": ["./a.ts", 'b.ts'], globalSetup: "./c.ts" } };`;
    expect(setupFilesOf(text, "x")).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("reads an empty list as no entry", () => {
    expect(setupFilesOf("export default { test: { setupFiles: [] } };", "x")).toEqual([]);
  });

  it("skips the keys in comments and strings", () => {
    const text = `// setupFiles: ["no.ts"]\nconst s = "globalSetup: 'no.ts'";\nexport default { test: {} };`;
    expect(setupFilesOf(text, "x")).toEqual([]);
  });

  it.each([
    ["a variable", "setupFiles: files"],
    ["a spread", 'setupFiles: ["a.ts", ...more]'],
    ["a template literal", "globalSetup: `a.ts`"],
    ["a call", "globalSetup: resolve('a.ts')"],
    ["an empty string", 'setupFiles: [""]'],
  ])("fails closed on %s", (_, entry) => {
    expect(() => setupFilesOf(`export default { test: { ${entry} } };`, "x")).toThrow(
      /string literal/,
    );
  });

  it("fails closed on a key outside test, and on a path outside the project", () => {
    expect(() => setupFilesOf('export default { setupFiles: ["a.ts"] };', "x")).toThrow();
    expect(() =>
      setupFilesOf('export default { test: { setupFiles: ["../a.ts"] } };', "x"),
    ).toThrow(/outside/);
    expect(() => setupFilesOf('export default { test: { globalSetup: "/a.ts" } };', "x")).toThrow(
      /outside/,
    );
  });
});
