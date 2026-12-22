// Stricter acceptance tests for S-084, written by the clean-context reviewer (ADR 0008).
//
// The locked file checks that the words of the rule stand together. This file checks that they
// carry no exception that the criteria do not give: AC1's and AC2's in the reviewer agent, and the
// same rule in AC4's pages. Each check is also run on changed copies of the real text.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** A file as sentences on one line each, without emphasis or code marks. */
const flat = (text: string) =>
  text
    .replaceAll("\r\n", "\n")
    .replace(/[*`]/g, "")
    .replaceAll("\u2019", "'")
    .replace(/\n\s*\n|\n(?=(?:[-*+]|\d+[.)]) )/g, " \u2029")
    .replace(/[^\S\u2029]+/g, " ");
const read = (path: string) => readFileSync(resolve(path), "utf8");
const sentences = (text: string) =>
  flat(text)
    .split(/\u2029|(?<=[.!?]) (?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
/** The text from "## How to work" to the next section. */
const howToWork = (agent: string) => /^## How to work\n([\s\S]*?)^## /m.exec(agent)?.[1] ?? "";

const HEDGE =
  /\b(?:when|where|if) (?!you review)|\b(?:can|could|may|prefer|preferably|should|try|usually|normally)\b/i;

/** What weakens AC1's rule: one place, no other network, no credential. */
function placeProblems(text: string): string[] {
  const out: string[] = [];
  const all = sentences(text);
  const rule = all.filter((s) => /\bonly in (?:a|the) separate checkout\b/i.test(s));
  if (rule.length === 0) out.push("no sentence gives the place");
  for (const s of rule) {
    if (HEDGE.test(s.split(/\bonly in (?:a|the) separate checkout\b/i)[0] ?? ""))
      out.push("the place is optional");
    if (/\bcredentials\b,? (?:but|except|other than|apart from|unless)\b/i.test(s))
      out.push("a credential is let in");
  }
  if (all.some((s) => /\bmodel's API,? (?:and|or) (?!none\b)/i.test(s)))
    out.push("the network reaches more than the model's API");
  return out;
}

/** What lets the pull request's code run without the place. */
function withoutPlaceProblems(text: string): string[] {
  const cases = sentences(text).flatMap((s) => {
    const m = /\bwithout (?:such a place|one)\b,?([^.;]*)/i.exec(s);
    return m ? [m[1] ?? ""] : [];
  });
  if (cases.length === 0) return ["the case without a place is missing"];
  const runs = cases.some(
    (c) =>
      /\bruns? (?!none\b)/i.test(c) ||
      /\bruns? none of [^,]*?\bcode,? (?:but|except|other than|apart from|unless)\b/i.test(c),
  );
  return runs ? ["the code runs without a place"] : [];
}

/** AC1's and AC2's other clauses, in the agent's "How to work". */
function agentProblems(agent: string): string[] {
  const work = howToWork(agent);
  const out = [...placeProblems(work), ...withoutPlaceProblems(work)];
  const all = sentences(work);
  for (const s of all.filter((s) => /\bneeds? no such place\b/i.test(s))) {
    if (!/\bgit commands that run (?:no code|none of the code) of the pull request\b/i.test(s))
      out.push("any git command needs no place");
    if (/\b(?:install|build|tests?|npm)\b/i.test(s)) out.push("more than reading needs no place");
  }
  if (!all.some((s) => /^(?:- )?(?:take|use)\b.*\bCI's output for the head commit\b/i.test(s)))
    out.push("the checks' result is not taken from CI");
  if (/\bnpm (?:ci|install|i)\b(?! --ignore-scripts\b)/.test(flat(work)))
    out.push("an install that runs scripts");
  if (/\bin that same place,? or\b/i.test(flat(work)))
    out.push("the dependencies come from elsewhere");
  const cut = all.filter((s) => /\bcut the network\b/i.test(s));
  if (cut.some((s) => /\binstall scripts?\b(?!.*\bafter\b)/i.test(s)))
    out.push("install scripts run before the network is cut");
  return out;
}

/** The text with one piece changed; the piece must be there. */
function change(text: string, from: RegExp, to: string): string {
  const next = text.replace(from, () => to);
  expect(next, `${String(from)} is not in the text`).not.toBe(text);
  return next;
}

describe("S-084 AC1 and AC2: the reviewer agent's rule has no other exception", () => {
  const AGENT = read("plugin/agents/reviewer.md");

  it("gives the place, the case without it and the dependencies with no way around them", () => {
    expect(agentProblems(AGENT)).toEqual([]);
  });

  const CHANGES: [string, RegExp, string, string][] = [
    [
      "a place when it is easy",
      /only in a separate checkout/,
      "when it is easy, only in a separate checkout",
      "the place is optional",
    ],
    [
      "a second host",
      /model's API/,
      "model's API and one more host",
      "the network reaches more than the model's API",
    ],
    [
      "one credential",
      /none of your credentials/,
      "none of your credentials but one",
      "a credential is let in",
    ],
    [
      "any git command",
      / that run no code of the pull request/,
      "",
      "any git command needs no place",
    ],
    [
      "the build with no place",
      /- Reading files,/,
      "- Reading files, the build,",
      "more than reading needs no place",
    ],
    [
      "the tests without a place",
      /run none of the pull request's code/,
      "run none of the pull request's code except its tests",
      "the code runs without a place",
    ],
    [
      "a step 2 that runs them anyway",
      /without one, [^.]*\./,
      "without one, run them and compare with CI's output.",
      "the code runs without a place",
    ],
    [
      "CI's output left aside",
      /Take the result of the checks from CI's output/,
      "Do not look at CI's output",
      "the checks' result is not taken from CI",
    ],
    [
      "a plain install",
      /`npm ci --ignore-scripts`/,
      "`npm ci --ignore-scripts` or `npm ci`",
      "an install that runs scripts",
    ],
    [
      "dependencies from elsewhere",
      /in that same place/,
      "in that same place, or in yours",
      "the dependencies come from elsewhere",
    ],
  ];
  for (const [label, from, to, problem] of CHANGES) {
    it(`reports an agent changed to: ${label}`, () => {
      expect(agentProblems(change(AGENT, from, to))).toContain(problem);
    });
  }
});

describe("S-084 AC4: the pages' rule has no other exception", () => {
  for (const path of ["plugin/README.md", "CONTRIBUTING.md", "docs/security/secure-coding.md"]) {
    const problems = (text: string) => [...placeProblems(text), ...withoutPlaceProblems(text)];

    it(`${path} gives the place, and runs none of the code without it`, () => {
      expect(problems(read(path))).toEqual([]);
    });

    it(`reports ${path} changed to run the code without a place, or in a place when it can`, () => {
      const runs = change(read(path), /[Ww]ithout such a place,?/, "Without such a place, run it,");
      expect(problems(runs)).toContain("the code runs without a place");
      const hedged = change(read(path), /only in a separate/, "if it can, only in a separate");
      expect(problems(hedged)).toContain("the place is optional");
    });
  }
});
