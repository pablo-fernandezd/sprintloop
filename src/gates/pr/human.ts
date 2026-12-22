// S-042: what a person checks by hand before the merge (ADR 11 point 3). The checks come from the
// stories as the base branch holds them; the boxes, the links and the label, from the event. It
// reads the body line by line, as written (.sprint/README.md); docs/limitations.md says what it
// cannot see.
import { parseFrontMatter } from "../../model/frontmatter.js";
import { storySchema } from "../../model/schema.js";
import { blobs, type Git, regularFile } from "../dod/oracle.js";
import type { PullRequest } from "./event.js";
import { referencedStories } from "./story.js";

export const VALIDATED_LABEL = "human-validated";
const TITLE = "Human validation";

/** S-041's rule for equal checks: no white space at the ends, and one space for each run of it. */
const words = (text: string) => text.trim().replace(/\s+/g, " ");

/** The opening line of a fenced code block, also as the first line of a list item. */
const FENCE = /^(\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}(?!`)(?!.*`)|~{3,})/;
/** The next `<!--` of a line; an escaped character and a code span are matched first. */
const COMMENT = /\\.|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--/gs;

/**
 * The lines of a Markdown text, without what stands in an HTML comment or a fenced code block; one
 * that is never closed runs to the end. The rest of a line that a comment starts keeps a mark
 * before it, since GitHub shows it as text: it is no box and no heading.
 */
export function visibleLines(text: string): string[] {
  let fence: { mark: string; column: number } | undefined;
  let comment = false;
  return text.split(/\r\n?|\n/).map((line) => {
    if (fence) {
      const [, indent = "", mark = ""] = /^( *)(`+|~+)[ \t]*$/.exec(line) ?? [];
      if (mark.startsWith(fence.mark) && indent.length <= fence.column + 3) fence = undefined;
      return "";
    }
    const open = comment ? null : FENCE.exec(line);
    if (open) {
      fence = { mark: open[2] as string, column: (open[1] as string).length };
      return "";
    }
    let out = "";
    let at = 0;
    for (;;) {
      if (comment) {
        const end = line.indexOf("-->", at);
        if (end < 0) return out;
        comment = false;
        at = end + 3;
        if (out.trim() === "") out += "<!---->";
      }
      COMMENT.lastIndex = at;
      let next = COMMENT.exec(line);
      while (next && next[0] !== "<!--") next = COMMENT.exec(line);
      if (!next) return out + line.slice(at);
      out += line.slice(at, next.index);
      comment = true;
      at = next.index + 2; // `<!-->` is a whole comment
    }
  });
}

interface Heading {
  level: number;
  text: string;
  /** Its first line, and the line after its last one. */
  from: number;
  to: number;
}

/** The headings of level 1 and 2: `#` and `##`, or a paragraph above a line of `=` or `-`. */
function headings(lines: string[]): Heading[] {
  const found: Heading[] = [];
  /** The first line of the paragraph that the line before belongs to. */
  let paragraph: number | undefined;
  /** Whether the line before belongs to a list, a quote, a table or HTML instead. */
  let other = false;
  for (const [i, line] of lines.entries()) {
    const [, marks, title = ""] = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/s.exec(line) ?? [];
    const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(line)?.[1];
    if (marks) {
      const text = words(title.trim().replace(/(?:^|[ \t])#+$/, ""));
      found.push({ level: marks.length, text, from: i, to: i + 1 });
    } else if (underline && paragraph !== undefined) {
      const text = words(lines.slice(paragraph, i).join(" "));
      found.push({ level: underline[0] === "=" ? 1 : 2, text, from: paragraph, to: i + 1 });
    } else if (line.trim() !== "" && !underline) {
      const block = /^\s*(?:[>|<]|(?:[-*+]|\d{1,9}[.)])(?:\s|$))/.test(line);
      // An indented line that starts a paragraph can belong to a list item above it.
      if (block || (paragraph === undefined && /^\s/.test(line))) {
        other = true;
        paragraph = undefined;
      } else if (!other) paragraph ??= i;
      continue;
    }
    paragraph = undefined;
    other = false;
  }
  return found.filter((h) => h.level <= 2);
}

const BOX = /^ {0,3}- \[([ xX])\](.*)$/s;
const VALIDATED_IN = /^ {0,3}Validated in:/;
const hasLink = (line: string) => /https:\/\/[\p{L}\p{N}]/u.test(line);

/** What the body's `## Human validation` sections hold. */
function readSections(body: string) {
  const lines = visibleLines(body);
  const all = headings(lines);
  const sections = all.flatMap((h, i) =>
    h.level === 2 && h.text === TITLE ? [lines.slice(h.to, all[i + 1]?.from)] : [],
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
  return { count: sections.length, boxes, validated };
}

/** The words of the box that a check gets: a comment in them does not count there either. */
function boxWords(check: string): string {
  const line = visibleLines(`- [ ] ${words(check)}`)[0] ?? "";
  return words(BOX.exec(line)?.[2] ?? "") || words(check);
}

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
  const { count, boxes, validated } = readSections(pr.body);
  const missing: string[] = [];
  if (stories.length > 0) {
    if (count === 0) missing.push(`no "## ${TITLE}" section in the body`);
    if (count > 1) missing.push(`${count} "## ${TITLE}" sections in the body, not one`);
    if (!validated) missing.push('no https:// link on a "Validated in:" line of the section');
    if (!pr.labels.includes(VALIDATED_LABEL)) missing.push(`no label ${VALIDATED_LABEL}`);
  }
  for (const [check, { ids: of, required }] of checks) {
    const box = boxes.get(check);
    const lacks = [
      ...(box === undefined ? ["no box"] : box.ticked ? [] : ["not ticked"]),
      ...(required && !box?.link ? ["no https:// link under its box (evidence is required)"] : []),
    ];
    if (lacks.length > 0) missing.push(`${of.join(", ")}: ${lacks.join(", ")}: ${check}`);
  }
  if (missing.length + unread.length === 0) {
    const what = `the boxes, the link and the label ${VALIDATED_LABEL} are there`;
    return { ok: true, details: [`${what} for ${names}; CI does not see who set them`] };
  }
  const head = names
    ? `a person, not the pull request's writer, does the human checks of ${names} and adds what is missing:`
    : "the stories' human checks cannot be read; correct these files on the base branch:";
  return { ok: false, details: [head, ...files, ...missing.map((line) => `  ${line}`)] };
}
