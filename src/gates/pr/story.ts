// AC3: the story ids a pull request references, from its title and `Story:` body lines.
import { statSync } from "node:fs";
import { join } from "node:path";

/** `S-` and three or more digits, as a whole word (letters and digits of any script). */
const ID = /(?<![\p{L}\p{N}_-])S-\d{3,}(?![\p{L}\p{N}_-])/gu;

/** Ids in the title, then ids on body lines of the form `Story: S-NNN`. */
export function referencedStories(title: string, body: string): string[] {
  const ids = [...title.matchAll(ID)].map((m) => m[0]);
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s*Story:(.*)$/.exec(line);
    if (match?.[1]) ids.push(...[...match[1].matchAll(ID)].map((m) => m[0]));
  }
  return [...new Set(ids)];
}

/** The referenced ids that have no regular file `.sprint/stories/<id>.md` under `root`. */
export function missingStories(root: string, ids: string[]): string[] {
  const isFile = (id: string) => {
    try {
      return statSync(join(root, ".sprint", "stories", `${id}.md`)).isFile();
    } catch {
      return false;
    }
  };
  return ids.filter((id) => !isFile(id));
}
