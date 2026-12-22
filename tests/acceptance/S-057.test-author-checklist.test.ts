// Acceptance tests for S-057. Locked oracle: do not edit while S-057 is in progress.
//
// The plugin's test author (`plugin/agents/test-author.md`) carries the oracle-quality checklist.
// The file is read as Markdown, so text in a comment or a fenced block does not count, and an item
// counts only where it is: in the nested list of its own step of "How to work".
//
// AC1. One numbered step, before the step that commits the tests, holds the checklist: five
// separate items, each with every part that the criterion names. The step on a wrong
// implementation per criterion stays the third one, word for word.
// AC2. Another step, also before the commit, applies only to a story whose scope holds a host step
// that reads a tree the agent controls, and lists nine separate inputs.
// AC3. The front matter is the same and the three sections stand once each, in order. S-012's own
// locked and strict files check the rest. This guard passes before the change too.
//
// `problems` is a function of the file's text, so the tests also run it on changed copies of the
// real file: each item removed, and each part of each item removed, must be reported.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";

const FILE = resolve("plugin/agents/test-author.md");
const text = readFileSync(FILE, "utf8");

const FRONT = `---
name: test-author
description: Writes the failing acceptance tests for one refined Sprintloop story and commits them as its spec commit. Use after refinement and before any implementation.
tools: Read, Grep, Glob, Bash, Edit, Write
model: inherit
---
`;
const WRONG_IMPLEMENTATION =
  "For each criterion, think of a wrong implementation that a lazy test would let through (a missing field, a misspelled value, an extra item, an empty section) and make a test fail on it.";

/** What one item must say: every pattern, in the same item. */
type Parts = Record<string, RegExp[]>;

const CHECKLIST: Parts = {
  "laziest implementation": [
    /^imagine\b/i,
    /\blaziest implementation\b/i,
    /\bpass(es)?\b/i,
    /\bbreaks a criterion\b/i,
    /\badd a case\b/i,
  ],
  "two alternatives": [
    /^give each criterion\b/i,
    /\bat least two alternatives\b/i,
    /\btwo files\b/i,
    /\btwo commands\b/i,
    /\btwo names\b/i,
    /\bhard-coded answer fails\b/i,
  ],
  "nothing else": [
    /^assert "nothing else"/i,
    /\bextra item fails\b/i,
    /\bsibling stays unchanged\b/i,
    /\blater steps do not run after a failure\b/i,
  ],
  "error paths": [/^test the error paths\b/i, /\beach (one )?fails closed\b/i],
  "fixture names": [
    /^keep fixture names\b/i,
    /\bfree of the words\b/i,
    /\bthe test expects in the output\b/i,
  ],
};

const INPUTS: Parts = {
  link: [
    /^an? (symbolic )?link\b/i,
    /\bto a file\b/i,
    /\bto a folder\b/i,
    /\bdangling\b/i,
    /\boutside the tree\b/i,
    /\bat each level of a path\b/i,
  ],
  "special file": [/\bspecial file\b/i, /\bFIFO\b/],
  "hard link": [/\bhard link\b/i],
  "long path": [/\bpath longer than the system's limit\b/i],
  "relative folder": [/\brelative folder\b/i],
  "predictable name": [/\bname the agent can predict\b/i, /\bcreate first\b/i],
  "git configuration": [/\bsystem's\b/i, /\buser's\b/i, /\bgit configuration\b/i],
  "nested repository": [/\bnested repository\b/i],
  resolution: [
    /\bmodule\b/i,
    /\bprogram\b/i,
    /\bresolution above the checkout\b/i,
    /\bnode_modules\b/,
    /\brelative\b/i,
    /\bempty\b/i,
    /\bPATH entry\b/,
  ],
};

const CONDITION =
  /^(if|when|for)\b[^.]*\bscope holds a host step that reads a tree the agent controls\b[^.]*\bthe tests also cover\b/i;
const WEAKENED =
  /\b(optional(ly)?|skip|ignore|unless|may|might|could|need not|not needed|not required|not necessary|if (you like|possible|time))\b/i;
/** A "not" turns an item around. The checklist needs one only for the later steps. */
const NEGATED = /\b(not|no|never|none|except|without|avoid|don't)\b/i;
const LATER_STEPS = /\blater steps do not run after a failure\b/i;

interface Item {
  text: string;
  items: string[];
}

/** The level-2 sections of the body, each with the items of its top-level numbered list. */
function sections(source: string): Array<{ heading: string; steps: Item[] }> {
  const body = source.replace(/^---\n[\s\S]*?\n---\n/, "");
  const out: Array<{ heading: string; steps: Item[] }> = [];
  const lists: string[] = [];
  let heading = false;
  for (const token of new MarkdownIt({ html: true }).parse(body, {})) {
    if (token.type === "heading_open") heading = token.tag === "h2";
    else if (token.type === "heading_close") heading = false;
    else if (/^(ordered|bullet)_list_open$/.test(token.type)) lists.push(token.type);
    else if (/^(ordered|bullet)_list_close$/.test(token.type)) lists.pop();
    else if (token.type === "list_item_open") {
      const steps = out.at(-1)?.steps;
      if (lists.length === 1 && lists[0] === "ordered_list_open")
        steps?.push({ text: "", items: [] });
      else if (lists.length === 2) steps?.at(-1)?.items.push("");
    } else if (token.type === "inline") {
      const words = (token.children ?? [])
        .map((c) =>
          /break$/.test(c.type) ? " " : /^(text|code_inline)$/.test(c.type) ? c.content : "",
        )
        .join("");
      if (heading) out.push({ heading: words, steps: [] });
      const step = out.at(-1)?.steps.at(-1);
      if (!step || lists.length === 0) continue;
      if (lists.length === 1) step.text += words;
      else step.items[step.items.length - 1] += words;
    }
  }
  return out;
}

/** The parts that no item of the list says in full, and items that say two of them at once. */
function missing(label: string, parts: Parts, items: string[]): string[] {
  const used = new Set<number>();
  const out: string[] = [];
  for (const [name, patterns] of Object.entries(parts)) {
    const at = items.findIndex((i, n) => !used.has(n) && patterns.every((p) => p.test(i)));
    if (at < 0) out.push(`${label}: no item for ${name}`);
    else used.add(at);
  }
  return out;
}

/** Every problem in a test author file; empty when S-057's criteria hold. */
function problems(source: string): string[] {
  const out: string[] = [];
  if (!source.startsWith(FRONT)) out.push("AC3: the front matter changed");
  const all = sections(source);
  const named = all.map((s) => s.heading).filter((h) => /^(Inputs|Output|Stop when)$/.test(h));
  if (named.join() !== "Inputs,Output,Stop when") out.push("AC3: the sections changed");

  const work = all.filter((s) => s.heading === "How to work");
  if (work.length !== 1) return [...out, 'AC1: not one "How to work"'];
  const steps = work[0]?.steps ?? [];
  if (steps[2]?.text !== WRONG_IMPLEMENTATION) out.push("AC1: step 3 changed");
  const commit = steps.findIndex((s) => /^Commit the test files alone\b/.test(s.text));
  if (commit < 0) out.push("AC1: no step commits the tests");
  const before = steps.slice(0, Math.max(commit, 0));

  const list = before.filter((s) => /\bbefore the spec commit\b.*\bchecklist\b/i.test(s.text));
  if (list.length !== 1) out.push("AC1: not one checklist step before the commit");
  out.push(...missing("AC1", CHECKLIST, list[0]?.items ?? []));

  const host = before.filter((s) => CONDITION.test(s.text));
  if (host.length !== 1) out.push("AC2: not one step for a host step before the commit");
  out.push(...missing("AC2", INPUTS, host[0]?.items ?? []));

  for (const step of [...list, ...host])
    for (const words of [step.text, ...step.items])
      if (NEGATED.test(words.replace(LATER_STEPS, ""))) out.push(`negated: ${words}`);
  for (const step of steps)
    for (const words of [step.text, ...step.items])
      if (WEAKENED.test(words)) out.push(`weakened: ${words}`);
  return out;
}

/** The source line of the item that says every part; the tests change or remove it. */
function lineOf(patterns: RegExp[]): string {
  const line = text.split("\n").find((l) => {
    const item = /^\s+- (.*)$/.exec(l)?.[1]?.replaceAll("`", "");
    return item !== undefined && patterns.every((p) => p.test(item));
  });
  expect(line, "the real file has no such item on one line").toBeDefined();
  return line as string;
}

function changed(from: string | RegExp, to: string): string[] {
  const copy = text.replace(from, () => to);
  expect(copy, `nothing to change for ${from}`).not.toBe(text);
  return problems(copy);
}

for (const [ac, title, parts] of [
  ["AC1", "the checklist to apply before the spec commit", CHECKLIST],
  ["AC2", "the inputs for a host step that reads a tree the agent controls", INPUTS],
] as const) {
  describe(`S-057 ${ac}: How to work holds ${title}`, () => {
    it("is complete in the plugin's file", () => {
      expect(problems(text)).toEqual([]);
    });

    for (const [name, patterns] of Object.entries(parts)) {
      it(`reports a file without the item on: ${name}`, () => {
        expect(changed(`${lineOf(patterns)}\n`, "")).toContain(`${ac}: no item for ${name}`);
      });

      it(`reports a file that keeps the item on ${name} only in a comment`, () => {
        const line = lineOf(patterns);
        expect(changed(line, `   <!-- ${line.trim()} -->`)).toContain(`${ac}: no item for ${name}`);
      });

      it(`reports each part missing from the item on: ${name}`, () => {
        const line = lineOf(patterns);
        for (const part of patterns) {
          const plain = line.replaceAll("`", "").replace(/^(\s+- )/, "");
          const cut = plain.replace(new RegExp(part.source, `${part.flags}g`), "...");
          expect(changed(line, `   - ${cut}`), String(part)).toContain(
            `${ac}: no item for ${name}`,
          );
        }
      });

      it(`reports the item on ${name} made optional`, () => {
        const line = lineOf(patterns);
        expect(changed(line, `${line} This is optional.`).join("\n")).toContain("weakened:");
      });
    }
  });
}

describe("S-057 AC1: the steps around the checklist", () => {
  it("reports a checklist or an item that says the opposite", () => {
    expect(changed("go through this checklist", "do not use this checklist").join("\n")).toContain(
      "negated:",
    );
    expect(changed("- Keep fixture names", "- Never keep fixture names")).toContain(
      "AC1: no item for fixture names",
    );
    expect(changed("- a hard link", "- not a hard link").join("\n")).toContain("negated:");
  });

  it("reports a changed or removed step 3", () => {
    expect(changed("a misspelled value, ", "")).toContain("AC1: step 3 changed");
    expect(changed(`3. ${WRONG_IMPLEMENTATION}\n`, "")).toContain("AC1: step 3 changed");
  });

  it("reports the checklist and the inputs after the commit step", () => {
    const step = /^\d+\. Commit the test files alone.*\n/m;
    const commit = step.exec(text)?.[0] ?? "";
    const moved = text
      .replace(step, "")
      .replace(/^3\. .*\n/m, (third) => `${third}${commit.replace(/^\d+/, "4")}`);
    expect(problems(moved)).toEqual(
      expect.arrayContaining([
        "AC1: not one checklist step before the commit",
        "AC2: not one step for a host step before the commit",
      ]),
    );
  });
});

describe("S-057 AC2: the condition on the inputs", () => {
  it("reports the inputs asked of every story, of the opposite stories or of none", () => {
    const none = "AC2: not one step for a host step before the commit";
    expect(
      changed(/^(\d+\. )(If|When|For)\b.*\bhost step\b.*$/m, "5. The tests also cover:"),
    ).toContain(none);
    expect(changed("holds a host step", "holds no host step")).toContain(none);
    expect(changed("the tests also cover", "the tests leave out")).toContain(none);
  });
});

describe("S-057 AC3: the rest of the agent stays the same", () => {
  it("keeps the front matter and the three sections, once each and in order", () => {
    expect(problems(text).filter((p) => p.startsWith("AC3"))).toEqual([]);
  });

  it("reports a changed tool list, and a missing, repeated or moved section", () => {
    expect(changed("Bash, Edit, Write", "Bash, Edit, Write, Agent")).toContain(
      "AC3: the front matter changed",
    );
    expect(changed("model: inherit\n", "")).toContain("AC3: the front matter changed");
    expect(changed("## Output", "## Report")).toContain("AC3: the sections changed");
    expect(changed("## Output", "## Inputs\n\n## Output")).toContain("AC3: the sections changed");
    expect(changed("## Inputs", "## Stop when\n\n## Inputs")).toContain(
      "AC3: the sections changed",
    );
  });
});
