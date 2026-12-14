// Which projects the hooks read (S-063): only one whose folder and `.sprint` (the link and where
// it leads) belong to the current user or root, and text read from one is shown escaped and cut.
import { lstatSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { printable } from "../security/common.js";

/** Whether `dir` holds a `.sprint/` folder and the current user (`uid`) or root owns both. */
export function ownedProject(dir: string, uid = process.getuid?.()): boolean {
  const sprint = join(dir, ".sprint");
  const target = statSync(sprint, { throwIfNoEntry: false });
  if (!target?.isDirectory()) return false;
  if (uid === undefined) return true; // no owners to compare (Windows)
  const link = lstatSync(sprint, { throwIfNoEntry: false });
  const folder = statSync(dir, { throwIfNoEntry: false });
  return [folder, link, target].every((s) => s !== undefined && (s.uid === uid || s.uid === 0));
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

/** A value read from a project, for a hook's message: control characters and line breaks
 * escaped, and cut to `SHOWN_MAX` characters with `…` when longer. */
export function shown(value: string): string {
  const chars = [...value];
  const cut = chars.length > SHOWN_MAX ? `${chars.slice(0, SHOWN_MAX).join("")}…` : value;
  return printable(cut.replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, "?"));
}
