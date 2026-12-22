// S-042: what a person checks by hand before the merge (ADR 11 point 3). The checks come from the
// stories as the base branch holds them; the boxes, the links and the label, from the event. A
// Markdown parser says what is a comment, a code block or a heading; the other lines are read as
// written (.sprint/README.md). docs/limitations.md says what it cannot see.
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

/** What a paragraph can hold that starts first, as CommonMark has it; then the keys of END. */
const MARKS = [
  /\\./, // an escaped character
  /<[a-z][a-z\d+.-]*:[^\s<>]*>/, // a link
  /<[a-z][a-z\d-]*(?:\s+[a-z_:][\w:.-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>/, // a tag
  /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/, // a code span
  /<(?:!--|\?|!\[CDATA\[)/,
];
const IN_TEXT = MARKS.map((mark) => mark.source).join("|");
const END: Record<string, string> = { "<!--": "-->", "<?": "?>", "<![CDATA[": "]]>" };
/** What stays of a comment: a line that starts with one is no box. */
const MARK = "<!---->";

/** S-041's rule for equal checks: no white space at the ends, and one space for each run of it. */
const words = (text: string) => text.replaceAll(MARK, "").trim().replace(/\s+/g, " ");
const blank = (text: string) => text.replace(/[^\n]+/g, "");

/**
 * `text` with a mark and its line ends for each comment. One that is not closed is text in a
 * paragraph; in HTML it hides the rest, and `open` is where it starts.
 */
function uncomment(text: string, html = false): { text: string; open: number } {
  const marks = html ? /<!--/g : new RegExp(IN_TEXT, "gis");
  let out = "";
  let done = 0;
  const none = new Set<string>(); // the ends that do not come any more
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const end = END[mark[0]];
    if (end === undefined || none.has(end)) continue;
    const close = text.indexOf(end, mark.index + 2);
    if (close < 0 && !html) {
      none.add(end);
      continue;
    }
    const to = close < 0 ? text.length : close + end.length;
    let from = mark.index;
    let part = { text: blank(text.slice(from, to)), open: 0 };
    if (close >= 0) part = { text: part.text + MARK, open: -1 };
    if (end !== "-->") {
      from = text.indexOf(">", from) + 1; // where a browser ends it, and goes on with HTML
      part = uncomment(text.slice(from, to), true);
    }
    out += text.slice(done, from) + part.text;
    if (part.open >= 0) return { text: out + blank(text.slice(to)), open: from + part.open };
    done = to;
    marks.lastIndex = to;
  }
  return { text: out + text.slice(done), open: -1 };
}

/**
 * What a Markdown parser makes of a body: its lines, empty where a comment or a fenced code block
 * stands, and its headings of level 1 and 2. `hidden` is the first line of what is never closed
 * and hides the rest.
 */
export function readBody(source: string) {
  const body = source.replace(/^\ufeff/, ""); // a byte order mark
  const lines = body.split(EOL);
  const filled = body.trimEnd().split(EOL).length;
  const headings: { title: boolean; from: number; to: number }[] = [];
  let hidden: number | undefined;
  /** While a comment that HTML leaves open hides what follows: the line after its block. */
  let gone: number | undefined;
  md ??= markdown();
  const tokens = md.parse(`${body}\n`, {});
  for (const [i, { type, map, level, tag, content }] of tokens.entries()) {
    const html = type === "html_block";
    if (!map || (gone !== undefined && !html)) continue;
    const [from, to] = map;
    if (gone === undefined && level > 98) {
      hidden = from; // the parser skips what is nested deeper, so nothing after it is sure
      gone = from;
      break;
    }
    if (type === "fence") {
      lines.fill("", from, to);
      const closed = to - from > content.split("\n").length;
      if (!closed && to >= filled) hidden = from;
    } else if (type === "heading_open" && level === 0 && /^h[12]$/.test(tag)) {
      const text = words(uncomment(tokens[i + 1]?.content ?? "").text);
      headings.push({ title: tag === "h2" && text === TITLE, from, to });
    } else if (html || type === "inline" || type === "table_open") {
      const start = gone === undefined ? "" : "<!-- ";
      const before = start + lines.slice(from, to).join("\n");
      const { text, open } = uncomment(before, html);
      if (gone !== undefined) lines.fill("", gone, from);
      for (const [n, line] of text.split("\n").entries()) lines[from + n] = line;
      gone = open < 0 ? undefined : to;
      if (open < 0) hidden = undefined;
      else hidden ??= from + before.slice(0, open).split("\n").length - 1;
    }
  }
  if (gone !== undefined) lines.fill("", gone);
  return { lines, headings, hidden };
}

const BOX = /^ {0,3}- \[([ xX])\](.*)$/s;
const VALIDATED_IN = /^ {0,3}Validated in:/;
const hasLink = (line: string) => /https:\/\/[\p{L}\p{N}]/u.test(line);

/** What the body's `## Human validation` sections hold. */
function readSections(body: string) {
  const { lines, headings, hidden } = readBody(body);
  const sections = headings.flatMap((h, i) =>
    h.title ? [lines.slice(h.to, headings[i + 1]?.from)] : [],
  );
  /** Whether each box of these words is ticked, and whether one has a link on the lines under it. */
  const boxes = new Map<string, { ticked: boolean; link: boolean }>();
  let validated = false;
  for (const section of sections) {
    let box: { link: boolean } | undefined;
    for (const line of section) {
      const [, tick, rest = ""] = BOX.exec(line) ?? [];
      if (tick !== undefined) {
        const seen = boxes.get(words(rest));
        const now = { ticked: tick !== " " && (seen?.ticked ?? true), link: seen?.link ?? false };
        boxes.set(words(rest), now);
        box = now;
      } else if (VALIDATED_IN.test(line)) {
        validated ||= hasLink(line);
        box = undefined;
      } else if (box) box.link ||= hasLink(line);
    }
  }
  return { count: sections.length, boxes, validated, hidden };
}

/** The words of the box that a check gets: a comment in them does not count there either. */
function boxWords(check: string): string {
  const line = readBody(`- [ ] ${words(check)}`).lines[0] ?? "";
  return words(BOX.exec(line)?.[2] ?? "") || check;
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
    for (const check of own.map(boxWords)) {
      const seen = checks.get(check) ?? { ids: [], required: false };
      checks.set(check, { ids: [...seen.ids, id], required: seen.required || required });
    }
  }
  const { count, boxes, validated, hidden } = readSections(pr.body);
  const missing: string[] = [];
  /** Whether something is missing that can be there, but not as the gate reads it. */
  let unseen = stories.length > 0 && (count !== 1 || !validated);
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
