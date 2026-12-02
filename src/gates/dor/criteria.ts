const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;
const ITEM = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(.*)$/;
/** A nested list item that carries one step of the criterion above it. */
const STEP = /^[*_]*(?:given|when|then|and|but)\b/i;
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/**
 * Given, When and Then in that order, each followed by words of its own. Emphasis is ignored and
 * a colon after a keyword is allowed. "Given/When/Then", "Given-When-Then", "Given <context>" or
 * a table header "| Given | When | Then |" name the format and are not criteria.
 */
const GIVEN_WHEN_THEN =
  /\bgiven:?\s+(?!-\s)[^\s/<|][\s\S]*?\bwhen:?\s+(?!-\s)[^\s/<|][\s\S]*?\bthen:?\s+(?!-\s)[^\s/<|]/i;

/**
 * The criteria under every "Acceptance criteria" heading of a Markdown body, one string per list
 * item (with its nested Given/When/Then steps) or paragraph. A section ends at the next heading of the same or a higher level; any
 * heading ends the criterion before it. HTML comments are dropped, and headings inside fenced
 * code blocks are ignored.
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
      const step = item && (item[1] ?? "").length >= 2 && STEP.test(item[2] ?? "");
      if (item && !step) flush();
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
