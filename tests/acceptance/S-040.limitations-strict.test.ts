// Reviewer-written acceptance tests for S-040 (ADR 0008). They assert only what AC2 and AC4
// already require, and kill mutants that the locked tests let through:
// - AC4: the "do the human checks" item removed, while the merges item still mentions
//   human checks and links ADR 11 (the same for the exceptions item); an item with a `*`
//   or numbered marker and no ADR.
// - AC2: a broken relative link written as a reference-style link or an HTML href; a relative
//   link to a directory instead of a file; the opening section defining a label with
//   another kind's meaning.
// They read files only: no network, no git, no child processes.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PAGE = resolve(ROOT, "docs/limitations.md");
const ADR10 = "docs/adr/0010-humans-approve-exceptions-to-the-rules.md";
const ADR11 = "docs/adr/0011-humans-validate-what-agents-cannot.md";
const ADR12 = "docs/adr/0012-security-on-every-pr-sprint-and-release.md";
const LAST_HEADING = "What a person does in the loop";

function read(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

function stripFences(text: string): string {
  return text.replace(/^```[\s\S]*?^```[^\n]*$/gm, "");
}

function stripCode(text: string): string {
  return text.replace(/`[^`\n]*`/g, "x");
}

interface Section {
  heading: string;
  body: string;
}

function sections(text: string): { preamble: string; list: Section[] } {
  const list: Section[] = [];
  const pre: string[] = [];
  let current: Section | undefined;
  for (const line of stripFences(text).split("\n")) {
    const m = /^## (?!#)(.+?)\s*$/.exec(line);
    if (m?.[1] !== undefined) {
      current = { heading: m[1], body: "" };
      list.push(current);
    } else if (current) current.body += `${line}\n`;
    else pre.push(line);
  }
  return { preamble: pre.join("\n"), list };
}

/** Every link target: inline, autolink, reference definition and HTML href or src. */
function targets(text: string): string[] {
  const t = stripCode(stripFences(text));
  const out: string[] = [];
  for (const m of t.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push(m[1] ?? "");
  for (const m of t.matchAll(/<(https?:\/\/[^>\s]+)>/g)) out.push(m[1] ?? "");
  for (const m of t.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/gm)) out.push(m[1] ?? "");
  for (const m of t.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) out.push(m[1] ?? "");
  return out;
}

function isRelative(target: string): boolean {
  return !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("//");
}

function fileOf(fromFile: string, target: string): string {
  const [p = ""] = target.split("#", 2);
  return p === "" ? fromFile : resolve(dirname(fromFile), decodeURIComponent(p));
}

function linksFile(text: string, fromFile: string, repoPath: string): boolean {
  return targets(text).some(
    (t) => isRelative(t) && !t.startsWith("#") && fileOf(fromFile, t) === resolve(ROOT, repoPath),
  );
}

function adrLinks(text: string, fromFile: string): string[] {
  return targets(text)
    .filter((t) => isRelative(t) && !t.startsWith("#"))
    .map((t) => relative(ROOT, fileOf(fromFile, t)))
    .filter((p) => /^docs\/adr\/\d{4}-[^/]+\.md$/.test(p) && existsSync(resolve(ROOT, p)));
}

const ITEM = /^(?:[-*+]|\d+[.)])\s+/;

function lastSection(): Section | undefined {
  const { list } = sections(read(PAGE));
  return list[list.length - 1];
}

function lastItems(): string[] {
  const items: string[] = [];
  for (const line of (lastSection()?.body ?? "").split("\n")) {
    if (ITEM.test(line)) items.push(line.replace(ITEM, ""));
    else if (/^\s+\S/.test(line) && items.length > 0) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items;
}

/** One sentence (no `.`, `;` or `:` between) that holds `verb` and then `object`. */
function says(item: string, verb: RegExp, object: RegExp): boolean {
  return stripCode(item.replace(/\]\([^)]*\)/g, "]"))
    .split(/[.;:](?=\s|$)/)
    .some((s) => {
      const v = verb.exec(s);
      return v !== null && object.test(s.slice(v.index));
    });
}

/** Whether each category can get its own item (a perfect matching). */
function distinct(candidates: number[][]): boolean {
  const owner = new Map<number, number>();
  const assign = (c: number, seen: Set<number>): boolean => {
    for (const i of candidates[c] ?? []) {
      if (seen.has(i)) continue;
      seen.add(i);
      const o = owner.get(i);
      if (o === undefined || assign(o, seen)) {
        owner.set(i, c);
        return true;
      }
    }
    return false;
  };
  return candidates.every((_, c) => assign(c, new Set()));
}

describe("S-040 AC4 (strict): the last section's items, each the person's own action", () => {
  it("is a list and nothing else, and every item, whatever its marker, links an ADR", () => {
    const s = lastSection();
    expect(s?.heading.trim()).toBe(LAST_HEADING);
    const stray = (s?.body ?? "")
      .split("\n")
      .filter(
        (l) =>
          l.trim() !== "" && !ITEM.test(l) && !/^\s+\S/.test(l) && !/^ {0,3}\[[^\]]+\]:\s/.test(l),
      );
    expect(stray, "lines in the last section that are not list items").toEqual([]);
    const items = lastItems();
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const i of items)
      expect(adrLinks(i, PAGE).length, i.slice(0, 60)).toBeGreaterThanOrEqual(1);
  });

  it("has a distinct item in which a person approves exceptions, does the human checks, signs off pentests and releases, and changes the owner's settings", () => {
    const items = lastItems();
    const where = (ok: (i: string) => boolean) => items.flatMap((i, n) => (ok(i) ? [n] : []));
    const exceptions = where(
      (i) => linksFile(i, PAGE, ADR10) && says(i, /\bapprov\w*/i, /\bexceptions?\b/i),
    );
    const checks = where(
      (i) =>
        linksFile(i, PAGE, ADR11) &&
        says(
          i,
          /\b(?:do|does|doing|perform\w*|carr(?:y|ies|ying) out|run\w*|complet\w*|tick\w*|validat\w*)\b/i,
          /\bhuman checks?\b/i,
        ),
    );
    const security = where(
      (i) =>
        linksFile(i, PAGE, ADR12) &&
        /\bpentests?\b/i.test(i) &&
        /\breleases?\b/i.test(i) &&
        says(i, /\bsign\w*\b/i, /\bpentests?\b/i),
    );
    const settings = where(
      (i) =>
        adrLinks(i, PAGE).length > 0 &&
        ["branch protection", "required checks", "private vulnerability reporting"].every((t) =>
          i.toLowerCase().includes(t),
        ),
    );
    const found = { exceptions, checks, security, settings };
    for (const [k, v] of Object.entries(found))
      expect(v.length, `no item for ${k}`).toBeGreaterThan(0);
    expect(distinct([exceptions, checks, security, settings]), JSON.stringify(found)).toBe(true);
  });

  it("the matcher refuses an item that only says a delegation does not cover human checks", () => {
    const merges =
      "**Approve merges, or delegate them**: the gate. A delegation covers verification gates only, not exceptions or human checks ([ADR 11](adr/0011-humans-validate-what-agents-cannot.md)).";
    expect(says(merges, /\b(?:do|does|doing|run\w*)\b/i, /\bhuman checks?\b/i)).toBe(false);
    expect(says(merges, /\bapprov\w*/i, /\bexceptions?\b/i)).toBe(false);
    expect(says("**Do the human checks** a story lists", /\bdo\b/i, /\bhuman checks?\b/i)).toBe(
      true,
    );
    expect(distinct([[0], [0]])).toBe(false);
    expect(distinct([[0, 1], [0]])).toBe(true);
  });
});

describe("S-040 AC2 (strict): every relative link of any form resolves to a file", () => {
  it("inline, reference-style and HTML links all resolve to a file of this repository, never a folder", () => {
    const rel = targets(read(PAGE)).filter((t) => isRelative(t) && !t.startsWith("#"));
    expect(rel.length).toBeGreaterThan(0);
    const bad = rel.filter((t) => {
      const f = fileOf(PAGE, t);
      const r = relative(ROOT, f);
      return r.startsWith("..") || r === "" || !existsSync(f) || !statSync(f).isFile();
    });
    expect(bad).toEqual([]);
  });

  it("the link reader finds reference-style and HTML links", () => {
    expect(targets("[a][x]\n\n[x]: adr/0099-missing.md")).toContain("adr/0099-missing.md");
    expect(targets('<a href="../x/y.md">y</a>')).toContain("../x/y.md");
  });

  it("the opening section defines each label with its own kind of change from ADR 11", () => {
    const { preamble } = sections(read(PAGE));
    const meaning: Record<string, RegExp> = {
      use: /\buser?s?\b|\bUI\b|getting-started/i,
      security: /\bsecurity\b/i,
      legal: /\blegal\b|\blicens\w*|personal data/i,
      release: /\breleases?\b|\bproduction\b/i,
    };
    const lines = preamble.split("\n");
    for (const [k, re] of Object.entries(meaning)) {
      const line = lines.find((l) => new RegExp(`^\\s*[-*+]?\\s*\`${k}\`\\s*:`).test(l));
      expect(line, `no definition line for ${k}`).toBeDefined();
      const rest = (line ?? "").replace(new RegExp(`^\\s*[-*+]?\\s*\`${k}\`\\s*:`), "");
      expect(rest, k).toMatch(re);
    }
  });
});
