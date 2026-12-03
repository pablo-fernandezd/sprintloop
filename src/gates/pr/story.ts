// AC3: the story ids a pull request references, from its title and `Story:` body lines.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** `S-` and three or more digits, as a whole word. */
const ID = /(?<![\w-])S-\d{3,}(?![\w-])/g;

/** Ids in the title, then ids on body lines of the form `Story: S-NNN`. */
export function referencedStories(title: string, body: string): string[] {
  const ids = [...title.matchAll(ID)].map((m) => m[0]);
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s*Story:\s*(S-\d{3,})(?![\w-])/.exec(line);
    if (match?.[1]) ids.push(match[1]);
  }
  return [...new Set(ids)];
}

/** The referenced ids that have no `.sprint/stories/<id>.md` under `root`. */
export function missingStories(root: string, ids: string[]): string[] {
  return ids.filter((id) => !existsSync(join(root, ".sprint", "stories", `${id}.md`)));
}
