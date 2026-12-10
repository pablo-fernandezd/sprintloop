import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
// Rolldown comes with Vite, which runs these tests; its parser is the reference here.
import { parseAst } from "rolldown/parseAst";
import { describe, expect, it } from "vitest";
import { literalTitles } from "../../../../src/gates/tests/titles.js";

const RUNS = new Set(["only", "concurrent", "sequential", "fails"]);

type Node = { type?: string; [key: string]: unknown };

/** The same titles, read from a syntax tree. */
function fromTree(text: string): string[] {
  const out: string[] = [];
  const isTestCallee = (e: Node): boolean => {
    if (e.type === "Identifier") return e.name === "it" || e.name === "test";
    const property = e.property as Node | undefined;
    return (
      e.type === "MemberExpression" &&
      e.computed === false &&
      RUNS.has(String(property?.name)) &&
      isTestCallee(e.object as Node)
    );
  };
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const n of node) visit(n);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const n = node as Node;
    if (n.type === "CallExpression" && isTestCallee(n.callee as Node)) {
      const [first] = n.arguments as Node[];
      if (first?.type === "Literal" && typeof first.value === "string") out.push(first.value);
    }
    for (const value of Object.values(n)) visit(value);
  };
  visit(parseAst(text, { lang: "ts" }));
  return out;
}

const sorted = (list: string[]) => [...list].sort();

describe("literalTitles", () => {
  it("reads literal titles and their modifiers, and counts repeats", () => {
    const text = [
      'it("a", () => {});',
      "test('b', () => {});",
      'it.only.concurrent("c", () => {});',
      'it.sequential("a", () => {});',
      'it.fails("d")',
    ].join("\n");
    expect(literalTitles(text)).toEqual(["a", "b", "c", "a", "d"]);
  });

  it("skips calls in comments, strings, templates and regular expressions", () => {
    const text = [
      '// it("in a line comment", () => {});',
      '/* test("in a block comment") */',
      "const s = 'it(\"in a string\")';",
      'const t = `it("in a template")`;',
      'const r = /it\\("in a regex"\\)/;',
      'it("kept", () => {});',
    ].join("\n");
    expect(literalTitles(text)).toEqual(["kept"]);
  });

  it("reads a call right after a comment that ends in a dot", () => {
    expect(literalTitles('// Checks the sum.\nit("adds two and two", () => {});')).toEqual([
      "adds two and two",
    ]);
  });

  it("keeps reading after a regular expression that holds a backtick or a quote", () => {
    const text = [
      "const marks = /[`*_]/g;",
      "const fence = /^\\s*(```|~~~)/;",
      "const q = /'/;",
      'it("strips the marks", () => {});',
    ].join("\n");
    expect(literalTitles(text)).toEqual(["strips the marks"]);
  });

  it("keeps reading after templates nested in a template placeholder", () => {
    const text = [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text under test, not a template
      "const t = `a ${`b ${'c'} ${{ d: `e` }.d}`} f`;",
      'it("after templates", () => {});',
    ].join("\n");
    expect(literalTitles(text)).toEqual(["after templates"]);
  });

  it("tells a division from a regular expression", () => {
    const text = 'const x = a / 2; const y = (b) / 3;\nit("after divisions", () => {});';
    expect(literalTitles(text)).toEqual(["after divisions"]);
  });

  it("leaves out each, skip, todo, skipIf, runIf, dynamic titles and member calls", () => {
    const text = [
      'it.each([1])("each %s", () => {});',
      'it.skip("skipped", () => {});',
      'it.todo("todo");',
      'it.skipIf(x)("skip if", () => {});',
      "it(`template`, () => {});",
      'it("a" + "b", () => {});',
      'obj.it("member", () => {});',
      'split("x")',
    ].join("\n");
    expect(literalTitles(text)).toEqual([]);
  });

  it("decodes escapes", () => {
    expect(literalTitles('it("say \\"hi\\" \\u00e9\\x41\\u{1F600}\\n", () => {});')).toEqual([
      'say "hi" éA😀\n',
    ]);
  });

  it("finds the same titles as a syntax tree in every test file of this repository", () => {
    const root = resolve("tests");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.test\.ts$/.test(f))
      .map((f) => join(root, f));
    expect(files.length).toBeGreaterThan(100);
    let total = 0;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const expected = fromTree(text);
      total += expected.length;
      expect(sorted(literalTitles(text)), file).toEqual(sorted(expected));
    }
    expect(total).toBeGreaterThan(1000);
  });
});
