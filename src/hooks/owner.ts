// Which projects the hooks read (S-063): only one whose folder and `.sprint` (the link and where
// it leads) belong to the current user or root, and text read from one is shown escaped and cut.
import { lstatSync, type Stats, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { printable } from "../security/common.js";

/**
 * Whether `dir` holds a `.sprint/` folder and the current user (`uid`) or root owns the folder,
 * `.sprint` and, for a link, where it leads. Owners are checked before the link is followed; a
 * `.sprint` that cannot be followed (a loop, a folder the user cannot enter) counts as none.
 */
export function ownedProject(dir: string, uid = process.getuid?.()): boolean {
  const ours = (s: Stats | undefined) =>
    s !== undefined && (uid === undefined || s.uid === uid || s.uid === 0);
  const sprint = join(dir, ".sprint");
  try {
    if (!ours(statSync(dir, { throwIfNoEntry: false }))) return false;
    const link = lstatSync(sprint, { throwIfNoEntry: false });
    if (!ours(link)) return false;
    const target = statSync(sprint, { throwIfNoEntry: false });
    return target?.isDirectory() === true && ours(target);
  } catch {
    return false;
  }
}

/** The project root the launcher checked (`SPRINTLOOP_PROJECT_ROOT`), if it is an owned one. */
export function launchRoot(
  canonical: (path: string) => string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const given = env.SPRINTLOOP_PROJECT_ROOT;
  if (given === undefined || !isAbsolute(given)) return undefined;
  const root = canonical(given);
  return ownedProject(root) ? root : undefined;
}

/** The longest value read from a project that a hook prints whole. */
export const SHOWN_MAX = 200;

/** The rule of every message, not cut: for a whole one that may hold values already `shown`. */
export const escaped = printable;

/** A path or a message, as `shown`, but cut in its middle, so that both of its ends stay. */
export function shownEnds(value: string): string {
  const chars = [...value];
  if (chars.length <= SHOWN_MAX) return escaped(value);
  const half = SHOWN_MAX / 2;
  return escaped(`${chars.slice(0, half).join("")}…${chars.slice(-half).join("")}`);
}

/** A text for a hook's message, in quotes that nothing in it can end. */
export const quoted = (text: string): string => `"${text.replaceAll('"', "'")}"`;

/** A value read from a project, for a hook's message: control characters and line breaks
 * escaped, and cut to `SHOWN_MAX` characters with `…` when longer. */
export function shown(value: string): string {
  const chars = [...value];
  const cut = chars.length > SHOWN_MAX ? `${chars.slice(0, SHOWN_MAX).join("")}…` : value;
  return escaped(cut);
}
