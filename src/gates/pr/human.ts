// S-042: what a person checks by hand before the merge (ADR 11 point 3). The checks come from the
// stories as the base branch holds them; the boxes, the links and the label, from the event. A
// Markdown parser says what is a paragraph, HTML, a code block or a heading; the lines are read as
// written (.sprint/README.md). No reading of a body is sure, so there are two: what makes the gate
// green counts where no comment can hide it, and what makes it red counts unless it is sure to be
// hidden. docs/limitations.md says what it cannot see.
import { createRequire } from "node:module";
import type MarkdownIt from "markdown-it";
import { parseFrontMatter } from "../../model/frontmatter.js";
import { storySchema } from "../../model/schema.js";
import { blobs, type Git, regularFile } from "../dod/oracle.js";
import type { PullRequest } from "./event.js";
import { referencedStories } from "./story.js";

export const VALIDATED_LABEL = "human-validated";
const TITLE = "Human validation";

/** Loaded at its first use: the hooks import this folder too, and need no Markdown (S-089). */
function markdown() {
  const load = createRequire(import.meta.url);
  const parser = new (load("markdown-it") as typeof MarkdownIt)({ html: true });
  parser.core.ruler.enableOnly(["normalize", "block"]); // the lines of each block are enough
  return parser;
}
let md: ReturnType<typeof markdown> | undefined;

const EOL = /\r\n?|\n/;

/** What stays of a comment: a line that starts with one is no box. */
const MARK = "<!---->";
const COMMENT = /<!(?=--)[\s\S]*?(?:-->|$)/g;

/** S-041's rule for equal checks: no white space at the ends, and one space for each run of it. */
const words = (text: string) => text.replaceAll(MARK, "").trim().replace(/\s+/g, " ");
const blank = (text: string) => text.replace(/[^\n]+/g, "");

/** Where `text` leaves a comment open, or -1. */
function leftOpen(text: string): number {
  const last = text.lastIndexOf("-->");
  return text.indexOf("<!--", last < 0 ? 0 : last + 3);
}

/**
 * As leftOpen, for a paragraph, where a comment that is not closed is text. But a browser ends a
 * `<? ?>` or a CDATA section at its first `>`, so a comment can start in one and stay open.
 */
function leftOpenInText(text: string): number {
  let left = -1;
  for (const [start, end] of [
    ["<?", "?>"],
    ["<![CDATA[", "]]>"],
  ] as const) {
    let to = 0;
    for (let from = text.indexOf(start); from >= 0; from = text.indexOf(start, from + 1)) {
      if (to >= from + 2) continue; // it ends where the one before does, which holds it
      to = text.indexOf(end, from + 2);
      if (to < 0) break;
      const html = text.indexOf(">", from) + 1;
      const open = leftOpen(text.slice(html, to));
      if (open >= 0 && (left < 0 || html + open < left)) left = html + open;
    }
  }
  return left < 0 ? left : leftOpen(text.slice(0, left + 4));
}

/**
 * `text` with a mark and its line ends for each comment. `open` is where one starts that hides the
 * rest, or -1. The text is read as it is, also in a code span: what the gate would take for a span,
 * Markdown can read as part of a link, a tag or two cells of a table, with a comment in it.
 */
function uncomment(text: string, html = false): { text: string; open: number } {
  const open = html ? leftOpen(text) : leftOpenInText(text);
  const end = open < 0 ? text.lastIndexOf("-->") + 3 : open;
  const shown = text.slice(0, end).replace(COMMENT, (found) => blank(found) + MARK);
  return { text: shown + (open < 0 ? text.slice(end) : blank(text.slice(end))), open };
}

/**
 * What a Markdown parser makes of a body, read twice. `lines` has what is sure to show: nothing where
 * a comment can stand, or a fenced code block. `open` has what can show: all but fenced code blocks
 * and comment blocks. `headings` are those of level 1 and 2, `sure` when no comment can hold them.
 * `inHtml` has the lines of HTML, and `hidden` is the first line of what hides the rest. With `deep`,
 * nobody can say what follows that line.
 */
export function readBody(source: string) {
  const body = source.replace(/^\ufeff/, ""); // a byte order mark
  const lines = body.split(EOL);
  const open = [...lines];
  const inHtml = new Set<number>();
  const filled = body.trimEnd().split(EOL).length;
  const headings: { title: boolean; sure: boolean; from: number; to: number }[] = [];
  let hidden: number | undefined;
  /** While a comment that HTML leaves open hides what follows: the line after its block. */
  let gone: number | undefined;
  let deep = false;
  md ??= markdown();
  const tokens = md.parse(`${body}\n`, {});
  for (const [i, { type, map, level, tag, content }] of tokens.entries()) {
    if (!map) continue;
    const [from, to] = map;
    const html = type === "html_block";
    // A browser ends a comment at `--!>` too, and shows what the block still has.
    const comment = html && /^ *<!--/.test(content) && !content.includes("--!>");
    if (type === "fence" || comment) open.fill("", from, to);
    if (type === "heading_open" && level === 0 && /^h[12]$/.test(tag)) {
      const text = words(uncomment(tokens[i + 1]?.content ?? "").text);
      headings.push({ title: tag === "h2" && text === TITLE, sure: gone === undefined, from, to });
      continue;
    }
    if (level > 98) {
      deep = true; // the parser skips what is nested deeper, so nothing after it is sure
      hidden ??= from;
      gone ??= from;
      break;
    }
    if (gone !== undefined && !html) continue;
    if (type === "fence") {
      lines.fill("", from, to);
      const closed = to - from > content.split("\n").length;
      if (!closed && to >= filled) hidden = from;
    } else if (html || type === "inline" || type === "table_open") {
      const start = gone === undefined ? "" : "<!-- ";
      const before = start + lines.slice(from, to).join("\n");
      const { text, open: left } = uncomment(before, html);
      if (gone !== undefined) lines.fill("", gone, from);
      for (const [n, line] of text.split("\n").entries()) {
        lines[from + n] = line;
        if (html) inHtml.add(from + n);
      }
      gone = left < 0 ? undefined : to;
      if (left < 0) hidden = undefined;
      else hidden ??= from + before.slice(0, left).split("\n").length - 1;
    }
  }
  if (gone !== undefined) lines.fill("", gone);
  return { lines, open, headings, inHtml, hidden, deep };
}

const BOX = /^ {0,3}- \[([ xX])\](.*)$/s;
/** An open box in a list of another form. It counts as open; a ticked one counts for nothing. */
const OTHER_OPEN_BOX = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\[ \][ \t]+(.*)$/s;
/** A line that gives a link of another place its address: GitHub shows nothing for it. */
const DEFINITION = /^\s*\[(?:[^\]\\]|\\.)*\]:/;
const VALIDATED_IN = /^ {0,3}Validated in:/;
const hasLink = (line: string) => /https:\/\/[\p{L}\p{N}]/u.test(line);

interface Box {
  ticked: boolean;
  link: boolean;
}

/** The words of a check or an open box without what a comment can hide. */
const bare = (text: string) => words(text.replace(COMMENT, ""));

/** What the body's `## Human validation` sections hold, for `checks` in the stories' words. */
function readSections(body: string, checks: ReadonlyMap<string, unknown>) {
  const { lines, open, headings, inHtml, hidden, deep } = readBody(body);
  const bareChecks = [...checks.keys()].map((check) => [check, bare(check)] as const);
  /** Whether each box of these words is ticked, and whether one has a link on the lines under it. */
  const boxes = new Map<string, Box>();
  const boxOf = (name: string) => {
    const box = boxes.get(name) ?? { ticked: true, link: false };
    boxes.set(name, box);
    return box;
  };
  const untick = (rest: string, own: string) => {
    const left = bare(rest);
    for (const [check, some] of bareChecks)
      if (check === own || (some === left && !checks.has(own))) boxOf(check).ticked = false;
  };
  let validated = false;
  for (const [i, { title, sure, to }] of headings.entries()) {
    if (!title || !sure) continue;
    const next = headings.slice(i + 1);
    const end = next[0]?.from ?? lines.length;
    const last = next.find((h) => h.sure)?.from ?? lines.length; // where it ends at the latest
    let box: Box | undefined;
    for (let n = to; n < last; n++) {
      const line = n < end ? (lines[n] ?? "") : "";
      const [, tick, rest = ""] = BOX.exec(open[n] ?? "") ?? [];
      if (tick !== undefined) {
        const own = words(rest); // with its comment, if a check holds one
        const shown = BOX.exec(line)?.[2];
        const name = checks.has(own) && !inHtml.has(n) ? own : words(shown ?? "");
        box = shown === undefined ? undefined : boxOf(name);
        if (tick === " ") untick(rest, own);
        continue;
      }
      const other = OTHER_OPEN_BOX.exec(open[n] ?? "")?.[1];
      if (other !== undefined) untick(other, words(other));
      if (VALIDATED_IN.test(open[n] ?? "")) {
        validated ||= VALIDATED_IN.test(line) && hasLink(line);
        box = undefined;
      } else if (box) box.link ||= hasLink(line) && !DEFINITION.test(line);
    }
  }
  const titles = headings.filter((h) => h.title);
  const count = titles.some((h) => h.sure) ? titles.length : 0;
  return { count, boxes, validated, hidden, deep };
}

/** The last line when a box, a link or the section is missing. */
const HOW =
  'the body is read as written: a box is "- [x]" and the check\'s exact words on one line, and what is in a comment or a fenced code block does not count (Sprintloop\'s .sprint/README.md, "In the pull request")';

interface Checked {
  id: string;
  checks: string[];
  /** Whether each check needs a link to its evidence. */
  required: boolean;
}

/**
 * Those of the stories `ids` that have human checks at the commit `rev`, and a line for each file
 * there that cannot be read as S-041 reads it. A story that the commit does not hold is left out.
 */
function storiesAt(git: Git, prefix: string, rev: string, ids: string[]) {
  const stories: Checked[] = [];
  const unread: string[] = [];
  const at = `at ${rev.slice(0, 7)} on the base branch`;
  const tree = (path: string) => blobs(git.lines("ls-tree", "-z", rev, "--", path), false);
  const folder = `${prefix}.sprint/stories`;
  for (const path of [`${prefix}.sprint`, folder]) {
    const entry = tree(path).get(path);
    if (entry === undefined) return { stories, unread };
    if (!entry.startsWith("040000 ")) {
      return { stories, unread: [`${JSON.stringify(path)} ${at} is not a folder`] };
    }
  }
  const files = tree(`${folder}/`);
  for (const id of ids) {
    const path = `${folder}/${id}.md`;
    const entry = files.get(path);
    if (entry === undefined) continue;
    const refuse = (why: string) => unread.push(`${JSON.stringify(path)} ${at} ${why}`);
    if (!regularFile(entry)) {
      refuse("is not a regular file");
      continue;
    }
    const text = git.run(["show", `${rev}:${path}`, "--"]);
    let data: unknown;
    try {
      data = parseFrontMatter(text).data;
    } catch {
      refuse("does not parse");
      continue;
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      refuse("does not parse: its front matter is no mapping");
      continue;
    }
    const { human_checks, evidence } = data as Record<string, unknown>;
    // S-041's rule for the two fields, whatever the others hold: a schema of the whole story.
    const story = { id, title: "-", epic: "E1", status: "-", risk: "low", sprint: 0, scope: {} };
    const read = storySchema(["-"]).safeParse({ ...story, human_checks, evidence });
    if (!read.success) {
      const issue = read.error.issues[0];
      refuse(`has a field that is not valid: ${issue?.path.join(".")}: ${issue?.message}`);
      continue;
    }
    const checks = read.data.human_checks ?? [];
    const required = read.data.evidence === "required";
    if (checks.length > 0) stories.push({ id, checks, required });
  }
  return { stories, unread };
}

/**
 * The `human` gate. `rev` gives the base branch's current commit. No line when no story has human
 * checks there. With `noStory` (the label) and no story on a `Story:` line it judges nothing, and
 * a notice names the stories of the title that have them.
 */
export function humanValidation(
  git: Git,
  prefix: string,
  pr: PullRequest,
  noStory: boolean,
  rev: () => string,
): { ok: boolean; notice?: boolean; details: string[] } {
  const ids = referencedStories(pr.title, pr.body);
  if (ids.length === 0) return { ok: true, details: [] };
  const { stories, unread } = storiesAt(git, prefix, rev(), ids);
  const names = stories.map((s) => s.id).join(", ");
  const files = unread.map((line) => `  ${line}`);
  if (stories.length + unread.length === 0) return { ok: true, details: [] };
  if (noStory && referencedStories("", pr.body).length === 0) {
    const what = names ? `the human checks of ${names}` : "these files, which cannot be read";
    const line = `not judged, because of the label no-story: ${what}`;
    return { ok: true, notice: true, details: [line, ...files] };
  }

  const checks = new Map<string, { ids: string[]; required: boolean }>();
  for (const { id, checks: own, required } of stories) {
    for (const check of own.map(words)) {
      const seen = checks.get(check) ?? { ids: [], required: false };
      checks.set(check, { ids: [...seen.ids, id], required: seen.required || required });
    }
  }
  const { count, boxes, validated, hidden, deep } = readSections(pr.body, checks);
  const missing: string[] = [];
  /** Whether something is missing that can be there, but not as the gate reads it. */
  let unseen = stories.length > 0 && (count !== 1 || !validated || deep);
  if (stories.length > 0) {
    if (count === 0) missing.push(`no "## ${TITLE}" section in the body`);
    if (count > 1) missing.push(`${count} "## ${TITLE}" sections in the body, not one`);
    if (!validated) missing.push('no https:// link on a "Validated in:" line of the section');
    if (!pr.labels.includes(VALIDATED_LABEL)) {
      const each = stories.map((s) => `${s.checks.length} of ${s.id}`).join(", ");
      missing.push(`no label ${VALIDATED_LABEL}, which vouches for every check: ${each}`);
    }
  }
  for (const [check, { ids: of, required }] of checks) {
    const box = boxes.get(check);
    const lacks = [
      ...(box === undefined ? ["no box"] : box.ticked ? [] : ["not ticked"]),
      ...(required && !box?.link ? ["no https:// link under its box (evidence is required)"] : []),
    ];
    if (lacks.length > 0) missing.push(`${of.join(", ")}: ${lacks.join(", ")}: ${check}`);
    unseen ||= box === undefined || (required && !box.link);
  }
  if (unseen && hidden !== undefined) {
    const what = "a comment or a code block that is never closed, or a list nested too deep";
    missing.push(`line ${hidden + 1} of the body hides all that follows: ${what}`);
  }
  if (unseen) missing.push(HOW);
  if (missing.length + unread.length === 0) {
    const what = `the boxes, the link and the label ${VALIDATED_LABEL} are there`;
    const vouched = [...checks].map(([check, { ids: of }]) => `  ${of.join(", ")}: ${check}`);
    return {
      ok: true,
      details: [`${what} for ${names}; CI does not see who set them. The checks:`, ...vouched],
    };
  }
  const head = names
    ? `a person, not the pull request's writer, does the human checks of ${names} and adds what is missing:`
    : "the stories' human checks cannot be read; correct these files on the base branch:";
  return { ok: false, details: [head, ...files, ...missing.map((line) => `  ${line}`)] };
}
