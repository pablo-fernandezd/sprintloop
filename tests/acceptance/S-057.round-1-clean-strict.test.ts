// Reviewer-written acceptance tests for S-057 (ADR 0008). Locked oracle once committed.
//
// The spec tests check the items of the checklist (AC1) and of the inputs (AC2), and that each
// list stands under its own step. They pass a file that keeps every item but asks for only part of
// them: "the tests also cover the inputs below that apply", "at least one of these inputs",
// "inputs such as these", or a checklist or inputs only for stories of some risk. AC1 asks for the
// whole checklist before the spec commit, and AC2 for these inputs in every story whose scope holds
// a host step that reads a tree the agent controls.
//
// The self-check uses fixed sentences, not the file's own, so a rewording that still asks for
// everything needs no change here.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const text = readFileSync(resolve("plugin/agents/test-author.md"), "utf8");

/** Words that ask for part of a list, in the sentence before the list. */
const PART_OF_THE_LIST =
  /\b(some|any|most|several|few|half) of\b|(?<!\b(each|every) )\bone of\b|\bat least\b|\b(such as|like) (these|the following)\b|\bfor example\b/i;
/** Words that ask for a thing only sometimes, in that sentence or in an item. */
const SOMETIMES =
  /\brisks?\b|\b(that|which|as|if (it|they)|when (it|they)|where (it|they)) appl(y|ies)\b|\b(relevant|applicable)\b|\b(if|when) there is time\b|\b(where|when|if) (it is |they are )?(useful|practical|easy|cheap|needed)\b/i;

/** The numbered steps of "How to work", each as its first sentence and its nested items. */
function steps(source: string): Array<{ lead: string; items: string[] }> {
  const body = source.replace(/<!--[\s\S]*?-->/g, "");
  const work = /^## How to work\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body)?.[1] ?? "";
  return work
    .split(/^(?=\d+\. )/m)
    .filter((step) => /^\d/.test(step))
    .map((step) => {
      const [lead = "", ...items] = step
        .split(/^\s+- /m)
        .map((part) => part.replace(/\s+/g, " ").trim());
      return { lead, items };
    });
}

/** The sentences of one step that ask for less than all of its list; empty when none does. */
function narrowed(step: { lead: string; items: string[] }): string[] {
  const { lead, items } = step;
  return [
    ...(PART_OF_THE_LIST.test(lead) ? [lead] : []),
    ...[lead, ...items].filter((words) => SOMETIMES.test(words)),
  ];
}

for (const [title, pattern, count] of [
  ["AC1: the whole checklist applies to every story", /\bspec commit\b.*\bchecklist\b/i, 5],
  ["AC2: every input applies to every story with such a host step", /\bhost step\b/i, 9],
] as const) {
  describe(`S-057 ${title}`, () => {
    it("has one step with the list, and nothing in it asks for only a part", () => {
      const found = steps(text).filter((s) => pattern.test(s.lead));
      expect(found).toHaveLength(1);
      expect(found[0]?.items.length).toBeGreaterThanOrEqual(count);
      expect(found.flatMap(narrowed)).toEqual([]);
    });
  });
}

describe("S-057: the check on a list that is asked for in part", () => {
  it.each([
    "the tests also cover the inputs below that apply:",
    "the tests also cover at least one of these inputs:",
    "the tests also cover one of these inputs:",
    "the tests also cover some of these inputs:",
    "the tests also cover inputs such as these:",
    "the tests also cover the relevant inputs:",
    "If the story is high risk and its scope holds a host step, the tests also cover these inputs:",
    "Before the spec commit of a medium or high risk story, go through this checklist:",
    "Before the spec commit, go through this checklist if there is time:",
  ])("reports: %s", (lead) => {
    expect(narrowed({ lead, items: [] })).not.toEqual([]);
  });

  it.each([
    "the tests also cover each of these inputs:",
    "the tests also cover each one of these inputs:",
    "the tests also cover all of these inputs:",
    "the tests also cover these inputs:",
    "Before the spec commit, apply this checklist and add the cases that are missing:",
  ])("accepts: %s", (lead) => {
    expect(narrowed({ lead, items: [] })).toEqual([]);
  });

  it("reports an item asked for only sometimes, and accepts an example inside an item", () => {
    const lead = "the tests also cover these inputs:";
    expect(narrowed({ lead, items: ["a hard link, where practical;"] })).toHaveLength(1);
    expect(narrowed({ lead, items: ["a special file, such as a FIFO;"] })).toEqual([]);
  });
});
