// S-045, ADR 12 Disclosure: a private id only on its `id:` line, reproductions in public sections.
import { decodeHTML } from "entities";
import MarkdownIt from "markdown-it";
import { CheckError, isObject } from "../../security/common.js";

const md = new MarkdownIt({ html: true, linkify: false, typographer: false }).disable("table");
md.validateLink = () => true; // GitHub makes `javascript:` links too, and shows their text
type Token = ReturnType<typeof md.parse>[number];

const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Zl}\p{Zp}\v\f]/u;
/** What a correct report may hold: ZWNJ and ZWJ inside a word, emoji ZWJ sequences and VS16. */
const ALLOWED =
  /(?<=[\p{L}\p{M}])[\u200c\u200d](?=[\p{L}\p{M}])|(?<=\p{Extended_Pictographic}\ufe0f?)[\ufe0f\u200d]|(?<=[0-9#*])\ufe0f(?=\u20e3)/gu;
const MENTION = /(?<![\p{L}\p{N}])P[^\p{L}\p{N}]{0,3}0*([1-9]\d*|0)(?!\p{N})/giu;

/** Refuses invisible and bidi characters and line separators, naming the place only. */
export function refuseHidden(text: string, where: string): void {
  if (HIDDEN.test(text.replace(ALLOWED, "")))
    throw new CheckError(
      `${where} holds an invisible or bidi character or a line separator, which a correct report never needs.`,
    );
}

// Text for matching (README); a U+034F after each mark stops NFKD's quadratic reordering of marks.
function fold(text: string): string {
  return text
    .replace(/([\p{Default_Ignorable_Code_Point}\\])|\p{M}/gu, (m, d) => (d ? "" : `${m}\u034f`))
    .normalize("NFKD")
    .replace(/(?<=[0-9#])\u20e3(?=[\p{M}*~`]*\p{L})/gu, " ") // keycap, then a letter: a gap
    .replace(/\p{M}/gu, "")
    .normalize("NFKC")
    .replace(/[\u0420\u0440\u03a1\u03c1]/g, "P")
    .replace(/[*~`]/g, "");
}

/** The numbers of every finding id mentioned in `text`, in one pass. */
const mentioned = (text: string) => [...fold(text).matchAll(MENTION)].map((m) => Number(m[1]));

// HTML as text, comments removed and kept, each <img> as its alt and as nothing; kept apart.
const TAG =
  /^(?=[^>]*>)(?:im(?:age|g)(?=[\t\n\f\r /])(?:[\t\n\f\r /]|(?!alt[\t\n\f\r /=>])[^\t\n\f\r />][^\t\n\f\r /=>]*(?=[\t\n\f\r /=>])(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^">]*"|'[^'>]*'|[^\t\n\f\r "'>][^\t\n\f\r >]*(?=[\t\n\f\r >])|(?=>))|(?![\t\n\f\r ]*=)))*?alt(?=[\t\n\f\r /=>])(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^">]*)|'([^'>]*)|([^\t\n\f\r >]*)))?)?[^>]*>/i;
function htmlText(html: string, block = false, img?: number): string {
  if (!html) return ""; // most tokens: no processing instruction's rest
  let out = "";
  const src = html.replaceAll("--!>", "-->");
  for (let i = 0, s = src.indexOf("<!--"); i >= 0; s = src.indexOf("<!--", i)) {
    out += src.slice(i, s < 0 ? undefined : s);
    i = s < 0 ? -1 : src.indexOf("-->", s + 2);
    if (i >= 0) i += 3;
  }
  const re = block ? /<(?=[!/?a-z])[^>]*>?/gi : /<(?=[!/?a-z])[^<>]*>?/gi; // a block's tag holds <
  const text = (t: string, alt = "") =>
    decodeHTML(t.replace(re, (m) => m.slice(1).replace(TAG, alt))).replace(/[\t\n\r ]+/g, " ");
  if (img !== undefined) return text(out, img & 1 ? "$1$2$3" : ""); // a PI's rest: HTML too
  return [...new Set([out, src].flatMap((t) => [text(t, "$1$2$3"), text(t)]))].join("\n\n\n\n");
}

/** Rendered text, HTML dropped; img & 1: each <img> as its alt, img & 2: each image as nothing. */
function inlineText(token: Token | undefined, alt = false, img = 0): string {
  const text = (k: Token): string =>
    k.type === "image" // its alt text, as GitHub renders the label: inline HTML kept as text
      ? inlineText(img & 2 ? undefined : k, true, img)
      : /^(text|text_special|code_inline)$/.test(k.type) || (alt && k.type === "html_inline")
        ? k.content.replace(/[\t\n\r ]+/g, " ")
        : k.type.endsWith("break")
          ? "\n"
          : img & 1 && /^<im(?:age|g)[\t\n\f\r /]/i.test(k.content)
            ? decodeHTML(k.content.slice(1).replace(TAG, "$1$2$3"))
            : htmlText(k.content.replace(/^<\?[^>]*>|^[\s\S]*/, ""), true, img); // a PI ends at its first >
  return (token?.children ?? []).map(text).join("");
}

export function strings(value: unknown, key = ""): string[] {
  if (typeof value === "string") return key === "id" ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((v) => strings(v));
  if (isObject(value)) return Object.entries(value).flatMap(([k, v]) => [k, ...strings(v, k)]);
  return [];
}

export interface DisclosureInput {
  source: string;
  /** The report's lines after `refuseHiddenLines`. */
  lines: string[];
  doc: unknown;
  /** Line (0-based) of each finding's plain `id:` scalar, by id number. */
  idLines: Map<number, number>;
  /** By id number: true for a private finding. */
  isPrivate: Map<number, boolean>;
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
  if (strings(input.doc).some((s) => mentioned(s).some((n) => isPrivate.get(n))))
    leak("A front matter value");
  // (b) rendered and (c) HTML text of each block, and of each line and cell of a table or pipe.
  const env = {};
  const tokens = md.parse(source.slice(input.bodyStart), env);
  let inPublic = false;
  tokens.forEach((t, i) => {
    if (t.level > 98 && t.nesting === 1 && tokens[i + 1]?.type !== "inline")
      throw new CheckError("The report's body is nested too deep to read.");
    const table = t.type === "inline" && /\n[ \t|:]*-[-\t |:]*$/m.test(t.content);
    const cut = t.type === "inline" ? t.content.split(/(?<!\\)\||\n/) : [];
    const block = t.type === "html_block"; // read as a browser reads HTML: a tag holds any <
    const cells = table || t.content.includes("|") ? cut : [];
    // HTML and indented code that GitHub may read as Markdown (`<search>`, `<!x …>`): so too.
    const parsed = [t, ...cells.map((c) => md.parseInline(c, env)[0])];
    const kids = [t, ...parsed.flatMap((p) => p?.children ?? [])];
    const more = kids.filter((k) => /^(html|code_b)/.test(k.type));
    const readings = [
      [...parsed, ...more.map((k) => md.parseInline(k.content.replace(/^</, ""), env)[0])]
        .flatMap((p) => [...new Set([0, 1, 2, 3].map((m) => inlineText(p, false, m)))])
        .map((r) => r.replace(/[\t\n\r ]+/g, " "))
        .join(" x "),
      [block || cut.length ? t.content : "", ...cells].map((h) => htmlText(h, block)).join(" x "),
      t.type === "fence" || t.type === "code_block" ? t.content : "",
    ];
    for (const r of readings.filter((s) => /[^\n ]/.test(s))) {
      refuseHidden(r, "The report's body");
      if (mentioned(r).some((n) => isPrivate.get(n))) leak("The report's body");
    }
    // A table where GitHub could end or go on otherwise than this paragraph (README) is refused.
    const odd = /\n[ \t]*(?:[<[]|\d{1,9}[.)](?:[ \t]|$)|[*+-][ \t]*$)/m.test(t.content);
    const spans = inlineText(t).split("\n").length < t.content.split("\n").length;
    if (table && (t.level > 1 || odd || spans || /[-=]/.test(tokens[i - 1]?.markup ?? "")))
      throw new CheckError("A table in the report's body may read otherwise on GitHub (README).");
    if (t.type !== "heading_open") return;
    const title = fold(inlineText(tokens[i + 1])).trim();
    if (Number(t.tag.slice(1)) <= 2) {
      const m = /^P[^\p{L}\p{N}]{0,3}0*([1-9]\d*|0)(?!\p{N})/iu.exec(title);
      const n = m ? Number(m[1]) : undefined;
      if (n !== undefined && !isPrivate.has(n))
        throw new CheckError(
          `The report's body has a section for ${m?.[0]}, which is not a finding.`,
        );
      inPublic = n !== undefined && isPrivate.get(n) === false;
    }
    const repro = [...title.matchAll(/(?<![\p{L}\p{N}])repro/giu)].some((m) => {
      const rest = title.slice((m.index ?? 0) + 5);
      return /^(duc|s)/i.test(rest) || !/^\p{Ll}/u.test(rest);
    });
    if (repro && !inPublic)
      throw new CheckError(
        "The report's body has a reproduction outside the section of a public finding (ADR 12).",
      );
  });
}
