import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, parse, parseDocument, stringify } from "yaml";
import { locateFrontMatter } from "../model/frontmatter.js";

/**
 * Returns `text` with only the value of the front matter's top-level `status` key replaced.
 * The result is parsed again and must differ from the input in `status` alone; otherwise
 * nothing is returned and an error explains why, so a story file is never corrupted.
 */
export function setStatus(text: string, status: string): string {
  const range = locateFrontMatter(text);
  if (!range) throw new Error("missing YAML front matter");
  const block = text.slice(range.start, range.end);
  const doc = parseDocument(block);
  if (doc.errors.length > 0) throw new Error(`invalid front matter: ${doc.errors[0]?.message}`);
  if (!isMap(doc.contents)) throw new Error("front matter is not a mapping");
  const pair = doc.contents.items.find((p) => isScalar(p.key) && p.key.value === "status");
  if (!pair || !isScalar(pair.value) || !pair.value.range) {
    throw new Error("front matter has no status field");
  }
  const [from, end] = pair.value.range;
  // Block scalars include their final line break in the range; keep it.
  const to = from + block.slice(from, end).trimEnd().length;
  const updated = block.slice(0, from) + stringify(status).trimEnd() + block.slice(to);

  // Without the library's own warnings, which quote the file raw on stderr (S-069).
  const before = parse(block, { logLevel: "error" }) as Record<string, unknown>;
  let after: unknown;
  try {
    after = parse(updated, { logLevel: "error" });
  } catch {
    after = undefined;
  }
  if (!isDeepStrictEqual(after, { ...before, status })) {
    throw new Error(
      "cannot rewrite the status safely; edit the file by hand or simplify its status",
    );
  }
  return text.slice(0, range.start) + updated + text.slice(range.end);
}
