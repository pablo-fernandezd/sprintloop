const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;
const ITEM = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(.*)$/;
/** A nested list item that carries one step of the criterion above it. */
const STEP = /^[*_]*(?:given|when|then|and|but)\b/i;
const KEYWORD = /\b(?:given|when|then)\b/i;
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/**
 * What must follow a keyword: a letter, digit, backtick or quote, or "-" or "." directly followed
 * by text ("-v", ".env"). "...", "…", "[context]", "<context>", "/When" and "| When" are not.
 */
const WORDS = String.raw`:?\s+(?:[\p{L}\p{N}\x60'"]|-\S|\.\p{L})`;
/** Given, When and Then in that order, each followed by words of its own. */
const GIVEN_WHEN_THEN = new RegExp(
  String.raw`\bgiven${WORDS}[\s\S]*?\bwhen${WORDS}[\s\S]*?\bthen${WORDS}`,
  "iu",
);

/** True for a nested list item that is one step (Given, When, Then, And, But) of a criterion. */
function isStep(indent: string, text: string): boolean {
  if (indent.replace(/\t/g, "    ").length < 2 || !STEP.test(text)) return false;
  // A nested item with a keyword after its first word is a criterion of its own, not a step.
  return !KEYWORD.test(text.replace(STEP, ""));
}

/**
 * The criteria under every "Acceptance criteria" heading of a Markdown body, one string per list
 * item (with its nested Given/When/Then steps) or paragraph. A section ends at the next heading
 * of the same or a higher level; any heading ends the criterion before it. HTML comments are
 * dropped, and headings inside fenced code blocks are ignored.
 */
export function acceptanceCriteria(body: string): string[] {
  const criteria: string[] = [];
  let level = 0; // level of the open criteria heading, 0 when outside one
  let fenced = false;
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) criteria.push(current.join(" "));
    current = [];
  };
  for (const line of body.replace(COMMENT, "").split(/\r?\n/)) {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading) {
      flush();
      const depth = (heading[1] ?? "").length;
      if (level > 0 && depth <= level) level = 0;
      if (/^acceptance criteria:?$/i.test(heading[2] ?? "")) level = depth;
      continue;
    }
    if (level === 0) continue;
    if (line.trim() === "") {
      flush();
    } else {
      const item = ITEM.exec(line);
      // A list item starts a new criterion, unless it is nested and carries a Given/When/Then step.
      if (item && !isStep(item[1] ?? "", item[2] ?? "")) flush();
      current.push(line.trim());
    }
  }
  flush();
  return criteria;
}

/** True when the criterion is written as Given ..., When ..., Then ..., in that order. */
export function isGivenWhenThen(criterion: string): boolean {
  return GIVEN_WHEN_THEN.test(criterion.replace(/[*_]+/g, ""));
}
