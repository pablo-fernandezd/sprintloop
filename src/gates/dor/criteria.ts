const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;
/** A list item at the start of a line; a nested (indented) item continues its parent. */
const TOP_ITEM = /^ {0,1}(?:[-*+]|\d+[.)])[ \t]+/;
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/**
 * Given, When and Then in that order, each followed by words of its own: "Given/When/Then",
 * "Given-When-Then" or "Given <context>" are placeholders that name the format, not criteria.
 */
const GIVEN_WHEN_THEN = /\bgiven\s+[^\s/<-][\s\S]*?\bwhen\s+[^\s/<-][\s\S]*?\bthen\s+[^\s/<-]/i;

/**
 * The criteria under every "Acceptance criteria" heading of a Markdown body, one string per list
 * item or paragraph. A section ends at the next heading of the same or a higher level; any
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
      if (TOP_ITEM.test(line)) flush();
      current.push(line.trim());
    }
  }
  flush();
  return criteria;
}

/** True when the criterion is written as Given ..., When ..., Then ..., in that order. */
export function isGivenWhenThen(criterion: string): boolean {
  return GIVEN_WHEN_THEN.test(criterion);
}
