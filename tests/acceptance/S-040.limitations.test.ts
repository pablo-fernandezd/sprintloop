// Acceptance tests for S-040: the limits of coding agents, and what a person must check.
// They read files only: no network, no git, no child processes.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PAGE = resolve(ROOT, "docs/limitations.md");
const README = resolve(ROOT, "README.md");
const ADR10 = "docs/adr/0010-humans-approve-exceptions-to-the-rules.md";
const ADR11 = "docs/adr/0011-humans-validate-what-agents-cannot.md";
const ADR12 = "docs/adr/0012-security-on-every-pr-sprint-and-release.md";
const LABELS = ["Limit.", "Evidence.", "What Sprintloop does.", "What a person checks."];
const KINDS = ["use", "security", "legal", "release"];
const MIN_ENTRIES = 14;
const LAST_HEADING = "What a person does in the loop";

interface Section {
  heading: string;
  body: string;
}

function read(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

function stripFences(text: string): string {
  return text.replace(/^```[\s\S]*?^```[^\n]*$/gm, "");
}

/** Splits a Markdown text into its preamble and its `##` sections. */
function sections(text: string): { preamble: string; list: Section[] } {
  const lines = stripFences(text).split("\n");
  const list: Section[] = [];
  const pre: string[] = [];
  let current: Section | undefined;
  for (const line of lines) {
    const m = /^## (?!#)(.+?)\s*$/.exec(line);
    if (m?.[1] !== undefined) {
      current = { heading: m[1], body: "" };
      list.push(current);
    } else if (current) {
      current.body += `${line}\n`;
    } else {
      pre.push(line);
    }
  }
  return { preamble: pre.join("\n"), list };
}

interface Link {
  text: string;
  target: string;
}

function links(text: string): Link[] {
  const out: Link[] = [];
  for (const m of stripFences(text).matchAll(
    /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g,
  )) {
    out.push({ text: m[1] ?? "", target: m[2] ?? "" });
  }
  for (const m of stripFences(text).matchAll(/<(https?:\/\/[^>\s]+)>/g)) {
    out.push({ text: "", target: m[1] ?? "" });
  }
  return out;
}

function isRelative(target: string): boolean {
  return !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("//");
}

/** GitHub's heading anchor for a heading's text. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

function anchors(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of stripFences(text).matchAll(/^#{1,6} (.+?)\s*#*\s*$/gm)) {
    out.add(slug(m[1] ?? ""));
  }
  return out;
}

/** Checks one relative link from `fromFile`, and returns the problem or undefined. */
function brokenLink(fromFile: string, target: string): string | undefined {
  const [pathPart = "", anchor] = target.split("#", 2);
  const file =
    pathPart === "" ? fromFile : resolve(dirname(fromFile), decodeURIComponent(pathPart));
  const rel = relative(ROOT, file);
  if (rel.startsWith("..") || rel === "") return `${target}: outside the repository`;
  if (!existsSync(file)) return `${target}: no such file`;
  if (anchor !== undefined && anchor !== "") {
    if (!statSync(file).isFile() || !file.endsWith(".md"))
      return `${target}: anchor on a non-Markdown file`;
    if (!anchors(read(file)).has(anchor)) return `${target}: no heading with anchor #${anchor}`;
  }
  return undefined;
}

function linksFile(text: string, fromFile: string, repoPath: string): boolean {
  return links(text).some((l) => {
    if (!isRelative(l.target)) return false;
    const [p = ""] = l.target.split("#", 2);
    return (
      p !== "" && resolve(dirname(fromFile), decodeURIComponent(p)) === resolve(ROOT, repoPath)
    );
  });
}

function adrLinks(text: string, fromFile: string): string[] {
  return links(text)
    .filter((l) => isRelative(l.target))
    .map((l) =>
      relative(
        ROOT,
        resolve(dirname(fromFile), decodeURIComponent(l.target.split("#", 2)[0] ?? "")),
      ),
    )
    .filter((p) => /^docs\/adr\/\d{4}-[^/]+\.md$/.test(p) && existsSync(resolve(ROOT, p)));
}

function words(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

interface Entry {
  heading: string;
  parts: string[];
}

/** Splits an entry's body into its four labelled parts, or throws with the reason. */
function parts(section: Section): string[] {
  const lines = section.body.split("\n");
  const found: { label: string; line: number }[] = [];
  lines.forEach((line, i) => {
    const m = /^\*\*([^*]+?)\*\*/.exec(line);
    if (m?.[1] !== undefined) found.push({ label: m[1], line: i });
  });
  const labels = found.map((f) => f.label);
  if (JSON.stringify(labels) !== JSON.stringify(LABELS)) {
    throw new Error(
      `"${section.heading}": bold labels ${JSON.stringify(labels)}, expected ${JSON.stringify(LABELS)}`,
    );
  }
  const before = lines
    .slice(0, found[0]?.line ?? 0)
    .join("\n")
    .trim();
  if (before !== "") throw new Error(`"${section.heading}": text before **Limit.**`);
  return found.map((f, i) => {
    const end = found[i + 1]?.line ?? lines.length;
    const block = lines.slice(f.line, end).join("\n");
    return block.replace(`**${f.label}**`, "").trim();
  });
}

function page(): string {
  return read(PAGE);
}

function entries(): Entry[] {
  const { list } = sections(page());
  return list.slice(0, -1).map((s) => ({ heading: s.heading, parts: parts(s) }));
}

const KIND_RE = new RegExp(`^\`(${KINDS.join("|")})\`:\\s+(.*)$`, "s");
const NOTHING_RE = /^Nothing more:\s+(.*)$/s;

function checkKind(part: string): string | undefined {
  const k = KIND_RE.exec(part);
  if (k?.[1] !== undefined) return k[1];
  if (NOTHING_RE.test(part)) return "nothing";
  return undefined;
}

describe("S-040 AC1: one entry per limit, each with its four parts", () => {
  it("the page exists and has at least 14 entries before its last section, with distinct headings", () => {
    expect(existsSync(PAGE)).toBe(true);
    const { list } = sections(page());
    expect(list.length).toBeGreaterThanOrEqual(MIN_ENTRIES + 1);
    const headings = list.slice(0, -1).map((s) => s.heading.trim().toLowerCase());
    expect(new Set(headings).size).toBe(headings.length);
    expect(headings).not.toContain(LAST_HEADING.toLowerCase());
  });

  it("every entry has exactly the four bold-labelled parts, in order, and nothing before them", () => {
    const list = entries();
    expect(list.length).toBeGreaterThanOrEqual(MIN_ENTRIES);
    for (const e of list) {
      expect(e.parts, e.heading).toHaveLength(4);
      for (const p of e.parts)
        expect(words(p), `${e.heading}: a part is too short`).toBeGreaterThanOrEqual(5);
    }
  });

  it("every entry's evidence links a study or this repository's record over https", () => {
    for (const e of entries()) {
      const ev = e.parts[1] ?? "";
      const https = links(ev).filter((l) => /^https:\/\/[^/\s]+\.[^/\s]+\//.test(l.target));
      expect(https.length, `${e.heading}: evidence has no https link`).toBeGreaterThanOrEqual(1);
    }
  });

  it("every entry's 'What Sprintloop does' links at least one file of this repository that exists", () => {
    for (const e of entries()) {
      const does = e.parts[2] ?? "";
      const rel = links(does).filter((l) => isRelative(l.target) && !l.target.startsWith("#"));
      expect(rel.length, `${e.heading}: no relative link`).toBeGreaterThanOrEqual(1);
      for (const l of rel) expect(brokenLink(PAGE, l.target), e.heading).toBeUndefined();
    }
  });

  it("every entry's 'What a person checks' names one kind by its label, or says 'Nothing more', with a reason", () => {
    for (const e of entries()) {
      const check = e.parts[3] ?? "";
      const kind = checkKind(check);
      expect(kind, `${e.heading}: "${check.slice(0, 60)}"`).toBeDefined();
      const reason = (KIND_RE.exec(check)?.[2] ?? NOTHING_RE.exec(check)?.[1] ?? "").trim();
      expect(words(reason), `${e.heading}: the reason is too short`).toBeGreaterThanOrEqual(5);
    }
  });

  it("an entry that drops, repeats or reorders a part, or names an unknown kind, is refused by the parser", () => {
    const good = [
      "**Limit.** one two three four five.",
      "",
      "**Evidence.** one two three four five.",
      "",
      "**What Sprintloop does.** one two three four five.",
      "",
      "**What a person checks.** `use`: one two three four five.",
    ];
    expect(parts({ heading: "g", body: good.join("\n") })).toHaveLength(4);
    const swapped = [good[2], good[1], good[0], good[3], good[4], good[5], good[6]].join("\n");
    expect(() => parts({ heading: "s", body: swapped })).toThrow();
    expect(() => parts({ heading: "d", body: good.slice(2).join("\n") })).toThrow();
    expect(() => parts({ heading: "r", body: [...good, "", good[0]].join("\n") })).toThrow();
    expect(checkKind("`ui`: one two three four five.")).toBeUndefined();
    expect(checkKind("Nothing more.")).toBeUndefined();
    expect(checkKind("`legal`: x")).toBe("legal");
  });
});

describe("S-040 AC2: links resolve, and every kind of human check relies on an entry", () => {
  it("every relative link on the page resolves to a file of this repository, and to its heading when it names one", () => {
    const rel = links(page()).filter((l) => isRelative(l.target));
    expect(rel.length).toBeGreaterThanOrEqual(MIN_ENTRIES);
    const broken = rel.map((l) => brokenLink(PAGE, l.target)).filter((b) => b !== undefined);
    expect(broken).toEqual([]);
  });

  it("the link checker itself refuses a missing file, a missing anchor and a path outside the repository", () => {
    expect(brokenLink(PAGE, "adr/0011-humans-validate-what-agents-cannot.md")).toBeUndefined();
    expect(
      brokenLink(PAGE, "adr/0011-humans-validate-what-agents-cannot.md#decision"),
    ).toBeUndefined();
    expect(
      brokenLink(PAGE, "adr/0011-humans-validate-what-agents-cannot.md#no-such-heading"),
    ).toBeDefined();
    expect(brokenLink(PAGE, "adr/0099-missing.md")).toBeDefined();
    expect(brokenLink(PAGE, "../../outside.md")).toBeDefined();
  });

  it("ADR 11's Decision item 2 still lists four kinds of change", () => {
    const adr = read(resolve(ROOT, ADR11));
    const m = /^2\. \*\*[\s\S]*?(?=^3\. \*\*)/m.exec(adr);
    expect(m).not.toBeNull();
    const bullets = (m?.[0] ?? "").split("\n").filter((l) => /^\s+- /.test(l));
    expect(bullets).toHaveLength(KINDS.length);
  });

  it("the page's opening section defines each of the four labels, next to a link to ADR 11", () => {
    const { preamble } = sections(page());
    expect(linksFile(preamble, PAGE, ADR11)).toBe(true);
    for (const k of KINDS) {
      const line = preamble.split("\n").find((l) => l.includes(`\`${k}\``));
      expect(line, `label ${k} not defined`).toBeDefined();
      expect(words((line ?? "").replace(`\`${k}\``, "")), `label ${k}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("each of the four kinds is relied on by at least one entry", () => {
    const used = new Set(entries().map((e) => checkKind(e.parts[3] ?? "")));
    for (const k of KINDS) expect(used.has(k), `no entry for ${k}`).toBe(true);
  });
});

describe("S-040 AC3: the README points to the page and ADR 11 in one sentence", () => {
  it("a section 'Where a person is needed' opens with one sentence that links both", () => {
    const { list } = sections(read(README));
    const s = list.find((x) => x.heading.trim() === "Where a person is needed");
    expect(s).toBeDefined();
    const para = (s?.body ?? "").trim().split(/\n\s*\n/)[0] ?? "";
    expect(linksFile(para, README, "docs/limitations.md")).toBe(true);
    expect(linksFile(para, README, ADR11)).toBe(true);
    const prose = para.replace(/\]\([^)]*\)/g, "]").replace(/`[^`]*`/g, "x");
    const ends = prose.match(/[.!?](?=\s|$)/g) ?? [];
    expect(ends).toHaveLength(1);
    expect(prose.trim()).toMatch(/[.!?]$/);
    for (const l of links(para).filter((x) => isRelative(x.target))) {
      expect(brokenLink(README, l.target)).toBeUndefined();
    }
  });
});

describe("S-040 AC4: the last section lists everything a person does, each with its ADR", () => {
  function lastItems(): string[] {
    const { list } = sections(page());
    const last = list[list.length - 1];
    expect(last?.heading.trim()).toBe(LAST_HEADING);
    const items: string[] = [];
    for (const line of (last?.body ?? "").split("\n")) {
      if (/^- /.test(line)) items.push(line.slice(2));
      else if (/^\s+\S/.test(line) && items.length > 0)
        items[items.length - 1] += ` ${line.trim()}`;
    }
    return items;
  }

  it("is the page's last section, a list in which every item links an ADR", () => {
    const items = lastItems();
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const i of items)
      expect(adrLinks(i, PAGE).length, i.slice(0, 60)).toBeGreaterThanOrEqual(1);
  });

  it("has one item each for exceptions, human checks, pentests and releases, and the owner's settings", () => {
    const items = lastItems();
    const has = (adr: string, ...terms: string[]) =>
      items.findIndex(
        (i) =>
          linksFile(i, PAGE, adr) && terms.every((t) => i.toLowerCase().includes(t.toLowerCase())),
      );
    const exceptions = has(ADR10, "exception");
    const checks = has(ADR11, "human check");
    const security = has(ADR12, "pentest", "release");
    const settings = items.findIndex(
      (i) =>
        adrLinks(i, PAGE).length > 0 &&
        ["branch protection", "required checks", "private vulnerability reporting"].every((t) =>
          i.toLowerCase().includes(t),
        ),
    );
    const found = [exceptions, checks, security, settings];
    expect(
      found.every((x) => x >= 0),
      JSON.stringify(found),
    ).toBe(true);
    expect(new Set(found).size).toBe(4);
  });
});
