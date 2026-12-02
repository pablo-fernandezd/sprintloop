import { parse } from "yaml";

export interface FrontMatterDocument {
  data: unknown;
  body: string;
}

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** Splits a Markdown document into its YAML front matter and body. */
export function parseFrontMatter(text: string): FrontMatterDocument {
  const match = FENCE.exec(text);
  if (!match) {
    throw new Error("missing YAML front matter (the file must start with a --- block)");
  }
  return { data: parse(match[1] ?? ""), body: match[2] ?? "" };
}
