// Reviewer-written acceptance tests for S-055 (ADR 0008), clean-context review round 1 of #216.
// Locked oracle once committed: do not edit while S-055 is in progress.
//
// AC1 only: in each ceremony's SKILL.md no step forbids the session from reading or searching the
// sprint files itself, and each step that names `sprintloop:explorer` presents it as an option,
// with when it helps (many files, or a long ledger). The locked tests flag a ban only when one
// sentence holds one of a few negations, a reading verb and one of five words for the session, and
// accept the explorer as offered when its sentence holds "may" or "can" anywhere. Here:
// - a ban is a sentence (or list item) with a negation, typographic apostrophes included, and a
//   reading verb about the files, whoever it names; or a negation next to a sentence that gives the
//   reading to the explorer; or a sentence that leaves the reading to the explorer alone;
// - the explorer is offered when the clause that names it, leaving out a relative clause or a
//   parenthesis about it ("which can ..."), offers it and neither requires nor forbids it;
// - when it helps is said in the explorer's own sentence or the next one, and is not negated.
// Kills: main's ban with "in this session" made "in the session" (and the explorer required with
// "which can"), "Don’t read them yourself" with a typographic apostrophe, "You may not read them
// yourself", "Do not read them here", "The explorer, never you, reads them", "Do not open them; ask
// the explorer", a ban split over two sentences, a ban or a required explorer in a list item under
// the step, "Use the explorer, which can go through many files", the reason moved to the
// session's own reading, and "that option never helps".
// Text only: no CLI, no network.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CEREMONIES = ["plan-sprint", "retro", "standup"] as const;
const NAME = "`sprintloop:explorer`";

/** Typographic apostrophes and odd spaces read as plain ones. */
const plain = (text: string) =>
  text.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u00a0\u2000-\u200b\u202f]/g, " ");

/** A skill's body: no front matter, no fenced block. */
function body(name: string): string {
  const text = readFileSync(join(ROOT, "plugin", "skills", name, "SKILL.md"), "utf8");
  const match = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(text);
  expect(match, `${name}: front matter`).not.toBeNull();
  return (match?.[1] ?? "").replace(/^```[\s\S]*?^```$/gm, "");
}

/** Sentences of a text, one line at a time (a list item is its own line). */
const units = (text: string) =>
  text
    .split("\n")
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter((s) => s !== "" && !/^(\d+\.|-)$/.test(s));

/** Each numbered step of the Steps section, with the lines under it up to the next step. */
function steps(text: string): string[] {
  const section = /^## Steps\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(text)?.[1] ?? "";
  const out: string[] = [];
  for (const line of section.split("\n")) {
    if (/^\d+\.\s/.test(line)) out.push(line);
    else if (out.length > 0 && /^\s+\S/.test(line)) out[out.length - 1] += `\n${line}`;
  }
  return out;
}

const NEGATION =
  /\b(do not|don't|does not|doesn't|never|must not|mustn't|may not|might not|should not|shouldn't|shall not|cannot|can't|can not|avoid|refrain|no longer|not allowed|not permitted|forbid|forbids|forbidden|prohibit|prohibits|prohibited|under no circumstances|not you|not yourself|nor)\b/i;
const READING =
  /\b(read|reads|reading|search|searches|searching|summari[sz]e|summari[sz]es|summari[sz]ing|look|looks|looking|open|opens|opening|scan|scans|scanning|browse|inspect|inspects|grep|cat|go through|goes through)\b/i;
const FILES =
  /\b(it|them|those|these|files?|ledger|stor(y|ies)|epics?|roadmap|retrospective|status)\b|\.sprint\//i;
const EXPLORER = /\bexplorer\b/i;
const ALONE = /\b(only|alone|exclusively|solely)\b/i;
const OPTION =
  /\b(may|can|could|optional|optionally|if you prefer|if you like|if you want|if you wish|free to)\b/i;
const MANDATE =
  /\b(must|always|required|requires|has to|have to|need to|needs to|only through|only via|only with)\b/i;
const HELPS = /\b(helps?|useful|worth it|is worth|pays off)\b/i;
const NOT_HELPS =
  /(\b(never|not|no|hardly|rarely|seldom)\b|n't\b)[^.;:]{0,20}\b(helps?|useful|worth|pays off)\b/i;
const WHEN = /many files|long ledger/i;

/** What is wrong with a skill body under AC1; empty when it is right. */
function problems(raw: string): string[] {
  const text = plain(raw);
  const found: string[] = [];
  const all = units(text);
  all.forEach((s, i) => {
    if (NEGATION.test(s) && READING.test(s) && FILES.test(s)) found.push(`forbids reading: ${s}`);
    if (EXPLORER.test(s) && ALONE.test(s) && READING.test(s)) {
      found.push(`leaves the reading to the explorer alone: ${s}`);
    }
    for (const t of [all[i - 1], all[i + 1]]) {
      if (t === undefined) continue;
      if (NEGATION.test(s) && EXPLORER.test(t) && READING.test(t)) {
        found.push(`forbids reading over two sentences: ${s} ${t}`);
      }
    }
  });
  const naming = steps(text).filter((step) => step.includes(NAME));
  if (naming.length === 0) found.push(`no step names ${NAME}`);
  for (const step of naming) {
    const parts = units(step);
    parts.forEach((s, i) => {
      if (!s.includes(NAME)) return;
      // The clause that names the explorer, without a relative clause or a parenthesis about it.
      const clause = (
        s
          .split(NAME)
          .join("@X@")
          .split(/[;:]/)
          .find((c) => c.includes("@X@")) ?? ""
      )
        .replace(/\([^)]*\)/g, " ")
        .replace(/,\s*(which|who|that)\b[^,]*(,|$)/gi, " ");
      if (!OPTION.test(clause) || MANDATE.test(clause) || NEGATION.test(clause)) {
        found.push(`does not offer the explorer as an option: ${s}`);
      }
      const reason = `${s} ${parts[i + 1] ?? ""}`;
      if (!WHEN.test(reason) || !HELPS.test(reason) || NOT_HELPS.test(reason)) {
        found.push(`does not say when the explorer helps: ${s}`);
      }
    });
  }
  return found;
}

/** A step that passes AC1, the base of the self-checks. */
const GOOD = [
  "## Steps",
  "",
  "1. Run `spl validate`.",
  "2. Read the sprint files and summarise them. Read them yourself with Read, or with Bash (this session has no Grep or Glob tool). If you prefer, you may instead hand the reading to the `sprintloop:explorer` agent, which answers with the summary: that option helps when there are many files to go through or a long ledger. WebSearch and WebFetch are off while this skill runs.",
  "3. Write the report.",
  "",
  "## Stop when",
  "",
  "- Never edit `CLAUDE.md` yourself.",
  "",
].join("\n");

const SELF = "Read them yourself with Read, or with Bash (this session has no Grep or Glob tool).";
const OFFER =
  "If you prefer, you may instead hand the reading to the `sprintloop:explorer` agent, which answers with the summary: that option helps when there are many files to go through or a long ledger.";

describe("S-055 strict AC1: no ban on reading in the session, and the explorer is an option", () => {
  for (const name of CEREMONIES) {
    it(`${name}: no step forbids reading, and the explorer is offered with when it helps`, () => {
      expect(problems(body(name))).toEqual([]);
    });
  }

  it("self-check: the base step has no problems", () => {
    expect(problems(GOOD)).toEqual([]);
  });

  it("self-check: other wordings that offer the explorer pass", () => {
    for (const offer of [
      "With many files or a long ledger, the `sprintloop:explorer` agent can do the reading instead, if you prefer: that is when it helps.",
      "You can also hand the reading to the `sprintloop:explorer` agent, which answers with the summary; it helps when there are many files or a long ledger.",
      "Optionally, start the `sprintloop:explorer` agent for it.\n   - It helps with many files or a long ledger.",
    ]) {
      expect(problems(GOOD.replace(OFFER, offer)), offer).toEqual([]);
    }
  });

  it("self-check: bans the locked tests let through are found", () => {
    for (const ban of [
      "Don\u2019t read them yourself with Read or Bash.",
      "You may not read them yourself with Read or Bash.",
      "Do not read them here, with Read, Bash or otherwise.",
      "The explorer, never you, reads them; you keep Read and Bash for other work.",
      "Do not open them with Read or Bash; ask the explorer.",
      "Do not do that in the session. The reading, with Read or Bash, is the explorer's job.",
      "Do not do that yourself. The reading is the explorer's job.",
      "Do not search or summarise those files in the session, with Bash or otherwise.",
      "Read and Bash are for other work: the explorer alone reads these files.",
    ]) {
      expect(GOOD.replace(SELF, ban), ban).not.toBe(GOOD);
      expect(problems(GOOD.replace(SELF, ban)).join("\n"), ban).toMatch(/forbids reading|alone/);
    }
    const item = GOOD.replace(
      "\n3. Write",
      "\n   - Never read the ledger in the session: it is too long.\n3. Write",
    );
    expect(problems(item).join("\n")).toContain("forbids reading");
  });

  it("self-check: a required explorer is found, in the step or in a list item under it", () => {
    for (const required of [
      "Use the `sprintloop:explorer` agent, which can go through many files or a long ledger (that is where it helps), to read them.",
      "You may summarise them; hand the reading to the `sprintloop:explorer` agent, which helps with many files or a long ledger.",
      "If you prefer, you must hand the reading to the `sprintloop:explorer` agent: that option helps with many files or a long ledger.",
    ]) {
      expect(problems(GOOD.replace(OFFER, required)).join("\n"), required).toContain(
        "does not offer the explorer",
      );
    }
    const item = GOOD.replace(
      "\n3. Write",
      "\n   - For the ledger, use the `sprintloop:explorer` agent.\n3. Write",
    );
    expect(problems(item).join("\n")).toContain("does not offer the explorer");
  });

  it("self-check: a reason that is missing, moved or negated is found", () => {
    const moved = GOOD.replace(
      "(this session has no Grep or Glob tool).",
      "(this session has no Grep or Glob tool); that helps with many files or a long ledger.",
    ).replace(": that option helps when there are many files to go through or a long ledger", "");
    const never = GOOD.replace("that option helps when", "that option never helps, even when");
    for (const text of [moved, never]) {
      expect(text).not.toBe(GOOD);
      expect(problems(text).join("\n")).toContain("does not say when the explorer helps");
    }
  });

  it("self-check: main's wording before S-055 fails", () => {
    const before = GOOD.replace(
      `${SELF} ${OFFER}`,
      "Use the `sprintloop:explorer` agent to read them and to answer with a summary. Do not search or summarise those files in this session, with Bash or otherwise: WebSearch and WebFetch are off while this skill runs, and the explorer searches the files.",
    );
    expect(before).not.toBe(GOOD);
    const found = problems(before).join("\n");
    expect(found).toContain("forbids reading");
    expect(found).toContain("does not offer the explorer");
  });
});
