import { parse } from "yaml";

export interface FrontMatterDocument {
  data: unknown;
  body: string;
}

/** Offsets of the YAML text between the opening and closing `---` fences. */
export interface FrontMatterRange {
  start: number;
  end: number;
}

// Fences may carry trailing spaces; a UTF-8 byte order mark before the first fence is ignored.
const FENCE = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Finds the front matter block, or returns undefined when the text does not start with one. */
export function locateFrontMatter(text: string): FrontMatterRange | undefined {
  const match = FENCE.exec(text);
  if (!match) return undefined;
  const start = (match[1] ?? "").length;
  return { start, end: start + (match[2] ?? "").length };
}

/** Splits a Markdown document into its YAML front matter and body. */
export function parseFrontMatter(text: string): FrontMatterDocument {
  const match = FENCE.exec(text);
  if (!match) {
    throw new Error("missing YAML front matter (the file must start with a --- block)");
  }
  // Without the library's own warnings, which quote the file raw on stderr (S-069).
  const data = parse(match[2] ?? "", { logLevel: "error" });
  return { data, body: text.slice(match[0].length) };
}
