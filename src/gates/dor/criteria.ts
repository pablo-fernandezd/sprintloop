const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;
const ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const GIVEN_WHEN_THEN = /\bgiven\b[\s\S]*\bwhen\b[\s\S]*\bthen\b/i;

/**
 * The criteria under every "Acceptance criteria" heading of a Markdown body, one string per list
 * item or paragraph. A section ends at the next heading of the same or a higher level; headings
 * inside fenced code blocks are ignored.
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
  for (const line of body.split(/\r?\n/)) {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading) {
      const depth = (heading[1] ?? "").length;
      if (level > 0 && depth <= level) {
        flush();
        level = 0;
      }
      if (/^acceptance criteria$/i.test(heading[2] ?? "")) level = depth;
      continue;
    }
    if (level === 0) continue;
    if (line.trim() === "") {
      flush();
    } else {
      if (ITEM.test(line)) flush();
      current.push(line.trim());
    }
  }
  flush();
  return criteria;
}

/** True when the criterion names Given, When and Then, in that order. */
export function isGivenWhenThen(criterion: string): boolean {
  return GIVEN_WHEN_THEN.test(criterion);
}
