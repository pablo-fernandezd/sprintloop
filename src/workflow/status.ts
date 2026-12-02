const FRONT_MATTER = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;
const STATUS_LINE = /^status:[^\r\n]*/m;

/** Returns `text` with only the front matter's `status:` line changed. */
export function setStatus(text: string, status: string): string {
  const match = FRONT_MATTER.exec(text);
  if (!match) throw new Error("missing YAML front matter");
  const [, open = "", block = ""] = match;
  if (!STATUS_LINE.test(block)) throw new Error("front matter has no status field");
  return (
    open + block.replace(STATUS_LINE, `status: ${status}`) + text.slice(open.length + block.length)
  );
}
