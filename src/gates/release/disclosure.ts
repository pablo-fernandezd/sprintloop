// S-045: ADR 12 Disclosure in a pentest report. A private finding's id appears once, on its own
// `id:` line, and in no other reading of the report; a heading about a reproduction sits under a
// public finding's section. The body is read as CommonMark (markdown-it), never by hand.
import { decodeHTML } from "entities";
import MarkdownIt from "markdown-it";
import { CheckError, isObject } from "../../security/common.js";

const md = new MarkdownIt({ html: true, linkify: false, typographer: false });
type Token = ReturnType<typeof md.parse>[number];

const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;
/** What a correct report may hold: ZWNJ and ZWJ inside a word, emoji ZWJ sequences and VS16. */
const ALLOWED =
  /(?<=[\p{L}\p{M}])[\u200c\u200d](?=[\p{L}\p{M}])|(?<=\p{Extended_Pictographic}\ufe0f?)[\ufe0f\u200d]/gu;
const MENTION = /(?<![\p{L}\p{N}])P[^\p{L}\p{N}]{0,3}0*([1-9]\d*|0)(?!\p{N})/giu;

/** Refuses invisible and bidi characters and line separators, naming the place only. */
export function refuseHidden(text: string, where: string): void {
  if (HIDDEN.test(text.replace(ALLOWED, ""))) {
    throw new CheckError(
      `${where} holds an invisible or bidi character or a line separator, which a correct report never needs.`,
    );
  }
}

/**
 * Text as a reader reads it, for matching only: invisible characters, backslashes, combining
 * marks and inline markup removed; compatibility forms and Latin look-alikes of P folded.
 */
function fold(text: string): string {
  return text
    .replace(/[\p{Default_Ignorable_Code_Point}\\]/gu, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .normalize("NFKC")
    .replace(/[\u0420\u0440\u03a1\u03c1]/g, "P")
    .replace(/[*~`]/g, "")
    .replace(/_/g, " ");
}

/** The numbers of every finding id mentioned in `text`, in one pass. */
function mentioned(text: string): number[] {
  return [...fold(text).matchAll(MENTION)].map((m) => Number(m[1]));
}

/** Text of HTML: comments removed first, then tags, then character references decoded. */
function htmlText(html: string): string {
  let out = "";
  // A comment left open runs to the end, as a browser reads it.
  for (let i = 0, s = html.indexOf("<!--"); i >= 0; s = html.indexOf("<!--", i)) {
    out += html.slice(i, s < 0 ? undefined : s);
    i = s < 0 ? -1 : html.indexOf("-->", s + 4);
    if (i >= 0) i += 3;
  }
  // Tags: from each "<" to the next ">" before another "<"; a stray "<" is dropped too.
  const [head = "", ...rest] = out.split("<");
  return decodeHTML(head + rest.map((p) => p.slice(p.indexOf(">") + 1)).join(""));
}

/** The rendered text of an inline token: text and code kept, HTML dropped, breaks as spaces. */
function inlineText(token: Token | undefined): string {
  const text = (k: Token): string =>
    k.type === "text" || k.type === "code_inline" || k.type === "image"
      ? k.content
      : k.type.endsWith("break")
        ? " "
        : "";
  return (token?.children ?? []).map(text).join("");
}

function strings(value: unknown, key = ""): string[] {
  if (typeof value === "string") return key === "id" ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((v) => strings(v));
  if (isObject(value)) return Object.entries(value).flatMap(([k, v]) => [k, ...strings(v, k)]);
  return [];
}

export interface DisclosureInput {
  source: string;
  /** The report's lines after `refuseHiddenLines`. */
  lines: string[];
  /** Front matter as parsed. */
  doc: unknown;
  /** Line (0-based) of each finding's plain `id:` scalar, by id number. */
  idLines: Map<number, number>;
  /** By id number: true for a private finding. */
  isPrivate: Map<number, boolean>;
  /** Index in `source` where the body starts. */
  bodyStart: number;
}

/** Refuses hidden characters in every line of the report, after decoding its references. */
export function refuseHiddenLines(source: string): string[] {
  return source.split(/\r\n|\r|\n/).map((raw, i) => {
    const line = decodeHTML(i === 0 ? raw.replace(/^\uFEFF/, "") : raw);
    refuseHidden(line, `Line ${i + 1} of the report`);
    return line;
  });
}

export function checkDisclosure(input: DisclosureInput): void {
  const { source, isPrivate } = input;
  const leak = (where: string): never => {
    throw new CheckError(
      `${where} names a finding that is open and must stay private (ADR 12): its id may appear only on its own id line.`,
    );
  };
  const hits = new Map<number, number[]>();
  // (a) the raw report, line by line: code, link targets, attributes and comments included.
  input.lines.forEach((line, i) => {
    for (const n of mentioned(line)) {
      if (!isPrivate.get(n)) continue;
      const at = hits.get(n) ?? [];
      if (at.length < 2) hits.set(n, [...at, i]);
    }
  });
  for (const [n, priv] of isPrivate) {
    const at = hits.get(n) ?? [];
    if (priv && (at.length !== 1 || at[0] !== input.idLines.get(n))) leak("The report");
  }
  for (const s of strings(input.doc)) {
    refuseHidden(s, "A front matter value");
    if (mentioned(s).some((n) => isPrivate.get(n))) leak("A front matter value");
  }
  // (b) the rendered text of each block and (c) the text of its HTML, as CommonMark reads them.
  const tokens = md.parse(source.slice(input.bodyStart), {});
  let inPublic = false;
  tokens.forEach((t, i) => {
    const inlineHtml = (t.children ?? []).filter((k) => k.type === "html_inline");
    const readings = [
      t.type === "inline" ? inlineText(t) : "",
      htmlText(t.type === "html_block" ? t.content : inlineHtml.map((k) => k.content).join("")),
      t.type === "fence" || t.type === "code_block" ? t.content : "",
    ];
    for (const r of readings) {
      refuseHidden(r, "The report's body");
      if (mentioned(r).some((n) => isPrivate.get(n))) leak("The report's body");
    }
    if (t.type !== "heading_open") return;
    const title = fold(inlineText(tokens[i + 1])).trim();
    if (Number(t.tag.slice(1)) <= 2) {
      const m = /^P[^\p{L}\p{N}]{0,3}0*([1-9]\d*|0)(?!\p{N})/iu.exec(title);
      const n = m ? Number(m[1]) : undefined;
      if (n !== undefined && !isPrivate.has(n)) {
        throw new CheckError(
          `The report's body has a section for ${m?.[0]}, which is not a finding.`,
        );
      }
      inPublic = n !== undefined && isPrivate.get(n) === false;
    }
    const repro = [...title.matchAll(/(?<![\p{L}\p{N}])repro/giu)].some((m) => {
      const rest = title.slice((m.index ?? 0) + 5);
      return /^(duc|s)/i.test(rest) || !/^\p{Ll}/u.test(rest);
    });
    if (repro && !inPublic) {
      throw new CheckError(
        "The report's body has a reproduction outside the section of a public finding (ADR 12).",
      );
    }
  });
}
