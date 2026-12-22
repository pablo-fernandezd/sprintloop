// Standard input of the hooks and of `spl ledger add-run -` and `add-session -` (S-086), read to
// its end. `readFileSync(0)` cannot do that on a pipe that Node made non-blocking, as reading
// `process.stdin` does: it throws EAGAIN when the next bytes are not there yet.
import { constants } from "node:buffer";
import { fstatSync } from "node:fs";
import type { Readable } from "node:stream";
import { MalformedInput } from "./protect-oracle/errors.js";

/** How long a hook waits for the end of its input, from the start of its process. */
const HOOK_INPUT_MS = 20_000;

/**
 * When the check of a tool hook must be finished, on `Date.now()`'s clock: 26 s after its process
 * started. Its `timeout` in plugin/hooks/hooks.json is 30 s, and counts the launcher too.
 */
export const TOOL_HOOK_END_MS = Date.now() - Math.ceil(process.uptime() * 1000) + 26_000;

/**
 * The whole of `stdin` as text. Throws, and never returns a part of it, when it cannot be read, or
 * has not ended after `limitMs` (what is left of a hook's limit; none by default) or after
 * `MAX_STRING_LENGTH` bytes (about 512 MB).
 */
export async function readStdin(
  limitMs?: number,
  stdin: Readable = process.stdin,
): Promise<string> {
  const parts: Buffer[] = [];
  let bytes = 0;
  const unended = (limit: string) => new MalformedInput(`the input did not end within ${limit}`);
  let timer: NodeJS.Timeout | undefined;
  if (limitMs !== undefined) {
    const late = unended(`${HOOK_INPUT_MS / 1000} seconds of the hook's start`);
    timer = setTimeout(() => stdin.destroy(late), limitMs);
  }
  try {
    // For a folder Node gives a stream that is empty.
    if (stdin === process.stdin && fstatSync(0).isDirectory()) throw new Error("it is a folder");
    for await (const part of stdin) {
      parts.push(part);
      bytes += part.length;
      if (bytes > constants.MAX_STRING_LENGTH)
        throw unended(`${constants.MAX_STRING_LENGTH} bytes`);
    }
  } catch (err) {
    if (err instanceof MalformedInput) throw err;
    throw new Error(`the input could not be read to its end: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(parts).toString("utf8"); // decoded once: a part can end inside a character
}

/** A hook's input. A process that took long to start still gets 1 s to read what is there. */
export const readHookInput = (): Promise<string> =>
  readStdin(Math.max(HOOK_INPUT_MS - process.uptime() * 1000, 1000));

/** A hook's input `text`, which must be a JSON object. */
export function parseHookInput(text: string): Record<string, unknown> {
  if (text === "") throw new MalformedInput("the input is empty");
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (err) {
    throw new MalformedInput(`the input is malformed: ${(err as Error).message}`);
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new MalformedInput("the input is malformed: not a JSON object");
  }
  return input as Record<string, unknown>;
}
