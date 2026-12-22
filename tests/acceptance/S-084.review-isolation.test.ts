// Acceptance tests for S-084: where a reviewer runs a pull request's own code.
//
// They read text only: the reviewer agent, and the pages that state the same rule for people. Each
// check looks at one unit of text (a paragraph, a list item or a step), so that the words of the
// rule must stand together and not be spread over the file. Every check is a function of the text
// that returns the problems it finds. The tests also run the checks on changed copies of the real
// files, which must be reported.
//
// AC5's other half (the agent's place in the plugin and in the benchmark's governance) is held by
// the files of S-012, S-027 and S-031. This file pins only the front matter and the sections.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (path: string) => readFileSync(resolve(path), "utf8").replaceAll("\r\n", "\n");
const REVIEWER = read("plugin/agents/reviewer.md");

/** The text on one line, without emphasis or code marks, with plain apostrophes. */
const flat = (text: string) =>
  text.replace(/[*`]/g, "").replaceAll("\u2019", "'").replace(/\s+/g, " ").trim();

/** The body of a level-2 section; headings inside fences do not count. Empty if there is none. */
function section(text: string, heading: string | RegExp): string {
  const out: string[] = [];
  let fenced = false;
  let inside = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^## (.+?)\s*$/.exec(line);
    if (h) {
      const name = h[1] ?? "";
      inside = typeof heading === "string" ? name === heading : heading.test(name);
    } else if (inside) out.push(line);
  }
  return out.join("\n");
}

/** Paragraphs and list items, each flattened; a nested or continued line stays with its item. */
function units(text: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "") open = false;
    else if (open && !/^(?:[-*+]|\d+[.)])\s/.test(line)) out[out.length - 1] += `\n${line}`;
    else {
      out.push(line);
      open = true;
    }
  }
  return out.map(flat);
}

/** Whether one unit matches every pattern. */
const together = (text: string, patterns: RegExp[]) =>
  units(text).some((u) => patterns.every((p) => p.test(u)));

const CODE = [/install scripts?/i, /\bbuild/i, /\btests?\b/i, /\b(?:script or program|program)/i];
const PLACE = [
  /\bonly in (?:a|the) separate checkout,? (?:inside|in) a container, a virtual machine or an operating-system sandbox/i,
  /\bno network\b/i,
  /\bmodel's API\b/i,
];
const CREDENTIALS = [
  /\bnone of (?:your|my|the reviewer's) credentials\b/i,
  /\btokens?\b/i,
  /\bgh(?:'s)? login\b/i,
  /\bgit credential helpers?\b/i,
  /\bSSH keys?\b/i,
  /\bcloud keys?\b/i,
];

// AC1 and AC2 -------------------------------------------------------------------------------------

/** What "How to work" and "Stop when" do not say about where the code runs. */
function ruleProblems(agent: string): string[] {
  const out: string[] = [];
  const work = section(agent, "How to work");
  const check = work.indexOf("npm run check");
  if (check < 0) return ["no step runs npm run check"];
  const start = Math.max(work.lastIndexOf("\n", check), 0);
  const before = work.slice(0, start);
  const need = (what: string, ok: boolean) => {
    if (!ok) out.push(what);
  };

  need("the code: install scripts, build, tests, any program", together(before, CODE));
  need("the place and its credentials", together(before, [...PLACE, ...CREDENTIALS]));
  need(
    "reading and git need no place",
    together(before, [
      /\bread(?:ing)?\b.*\bfiles\b/i,
      /\bgit commands\b/i,
      /\bneeds? no such place\b/i,
    ]),
  );
  need(
    "the only thing the reviewer writes",
    together(before, [
      /\bseparate checkout is the only thing (?:you write|the reviewer writes)\b/i,
    ]),
  );
  need(
    "dependencies first, then the network is cut",
    together(before, [
      /\binstall the dependencies in that same place\b.*\bnpm ci --ignore-scripts\b.*\bthen cut the network before any code of the pull request runs\b/i,
      /\bnone of your credentials\b/i,
      /\b(?:delete|remove|without) the pull request's \.npmrc\b.*\bnpm ci\b/i,
      /\bproject's equivalent\b/i,
    ]),
  );
  need(
    "no place: none of the code, CI's output for the head commit, said in the report",
    together(before, [
      /\bwithout such a place,? run none of the pull request's code\b/i,
      /\bCI's output for the head commit\b/i,
      /\bsay so in the report\b/i,
    ]),
  );
  need(
    "no CI: judge by reading and the prompt's output, with a verdict",
    together(before, [
      /\bprompt says (?:that )?there is no CI\b.*\bby reading\b.*\boutput the prompt gives\b.*\bstill give (?:your|a) verdict\b/i,
    ]),
  );

  // The step itself keeps to the place, and has CI for the case without one.
  const step = units(work).find((u) => u.includes("npm run check")) ?? "";
  need(
    "the step runs in that place",
    /\bin that (?:place|checkout)\b.*\bnpm run check\b/i.test(step),
  );
  need(
    "the step names CI for the case without one",
    /\bwithout (?:one|it|such a place)\b.*\bCI\b/i.test(step),
  );

  // "Stop when": missing CI output ends the review without a verdict, unless there is no CI at all.
  const stop = section(agent, "Stop when");
  need(
    "missing CI output ends the review with no verdict, except with no CI",
    together(stop, [
      /\bCI output is missing\b/i,
      /\bcannot run the checks\b/i,
      /\bunless the prompt says (?:that )?there is no CI\b/i,
      /\bgive no verdict\b/i,
    ]),
  );
  return out;
}

/** The agent with one piece of text changed; the piece must be there. */
function change(text: string, from: string | RegExp, to: string): string {
  const next = text.replace(from, to);
  expect(next, `${String(from)} is not in the text`).not.toBe(text);
  return next;
}

describe("S-084 AC1 and AC2: the reviewer agent says where a pull request's code runs", () => {
  it("states the rule, the way in for the dependencies and what to do without the place", () => {
    expect(ruleProblems(REVIEWER)).toEqual([]);
  });

  it("reports the rule when it comes after the step that runs npm run check", () => {
    const work = section(REVIEWER, "How to work");
    const first = work.search(/^1\. /m);
    expect(first).toBeGreaterThan(0);
    const moved = `${work.slice(first)}\n${work.slice(0, first)}`;
    const found = ruleProblems(REVIEWER.replace(work, () => moved));
    expect(found).toContain("the place and its credentials");
    expect(found).toContain("the only thing the reviewer writes");
  });

  it("reports a step that runs npm run check wherever the reviewer is", () => {
    const bare = change(REVIEWER, /^2\. .*$/m, "2. Run `npm run check` yourself.");
    expect(ruleProblems(bare)).toEqual([
      "the step runs in that place",
      "the step names CI for the case without one",
    ]);
  });

  const CHANGES: [string, RegExp, string, string][] = [
    ["a network", /\bno network\b/g, "a network", "the place and its credentials"],
    [
      "any checkout",
      /\bonly in a separate checkout\b/gi,
      "in a checkout",
      "the place and its credentials",
    ],
    [
      "your credentials",
      /\bnone of your credentials\b/g,
      "your credentials",
      "the place and its credentials",
    ],
    ["no word on SSH keys", /\bSSH key\b/g, "key", "the place and its credentials"],
    [
      "install scripts run",
      /npm ci --ignore-scripts/g,
      "npm ci",
      "dependencies first, then the network is cut",
    ],
    [
      "the pull request's .npmrc is used",
      /\b(?:delete|remove|without) the pull request's `\.npmrc`/gi,
      "keep the pull request's `.npmrc`",
      "dependencies first, then the network is cut",
    ],
    [
      "the network is cut after the code runs",
      /\bcut the network before any code\b/gi,
      "cut the network after any code",
      "dependencies first, then the network is cut",
    ],
    [
      "a verdict with CI output missing",
      /\bgive no verdict\b/g,
      "give your verdict",
      "missing CI output ends the review with no verdict, except with no CI",
    ],
  ];
  for (const [label, from, to, problem] of CHANGES) {
    it(`reports an agent changed to: ${label}`, () => {
      expect(ruleProblems(change(REVIEWER, from, to))).toContain(problem);
    });
  }
});

// AC3 ---------------------------------------------------------------------------------------------

/** What the report format in "Output" lacks. */
function formatProblems(agent: string): string[] {
  const out: string[] = [];
  const format = /^```[^\n]*\n([\s\S]*?)^```/m.exec(section(agent, "Output"))?.[1] ?? "";
  const lines = format.split("\n").map((l) => l.trimEnd());
  const at = lines.indexOf("Commands run:");
  const wanted = "- <command> -> <result> (<container | virtual machine | sandbox | read only>)";
  if (at < 0 || lines[at + 1] !== wanted) out.push("a command's line does not name where it ran");
  if (lines.some((l) => l === "- <command> -> <result>"))
    out.push("a command's line with no place");
  const ci = lines.findIndex((l) => /^checks\b.*\bfrom CI\b.*:/i.test(l));
  // Its value is on the same line or on the list item below it.
  if (ci < 0 || !/<.+>/.test(`${lines[ci]}${/^- /.test(lines[ci + 1] ?? "") ? lines[ci + 1] : ""}`))
    out.push("no line for checks taken from CI");
  return out;
}

describe("S-084 AC3: the report says where each command ran", () => {
  it("has the place on each command's line, and a line for checks taken from CI", () => {
    expect(formatProblems(REVIEWER)).toEqual([]);
  });

  it("reports a format without the place, or without the line for CI", () => {
    const placeless = change(REVIEWER, / \(<container \| [^)]*>\)/, "");
    expect(formatProblems(placeless)).toContain("a command's line does not name where it ran");
    const ciless = change(REVIEWER, /^checks\b.*\bfrom CI\b.*$/im, "Other:");
    expect(formatProblems(ciless)).toEqual(["no line for checks taken from CI"]);
  });
});

// AC4 ---------------------------------------------------------------------------------------------

describe("S-084 AC4: the docs state the same rule", () => {
  const RULE5 = section(read("docs/security/secure-coding.md"), /^5\. /);
  const PAGES: [string, string][] = [
    ["plugin/README.md", read("plugin/README.md")],
    ["CONTRIBUTING.md", read("CONTRIBUTING.md")],
    ["docs/security/secure-coding.md, rule 5", RULE5],
  ];
  for (const [name, text] of PAGES) {
    it(`${name} states where the code runs, in one paragraph`, () => {
      const rule = units(text).filter((u) => PLACE.every((p) => p.test(u)));
      expect(rule, name).toHaveLength(1);
      for (const p of [
        ...CODE,
        /\b(?:none of|no) (?:.*\b)?credentials?\b/i,
        ...CREDENTIALS.slice(1),
      ])
        expect(rule[0], `${name}: ${String(p)}`).toMatch(p);
      expect(rule[0], name).toMatch(/\bwithout such a place\b.*\bchecks' result from CI\b/i);
    });
  }

  it("CONTRIBUTING.md speaks to the people who review", () => {
    const rule = units(read("CONTRIBUTING.md")).find((u) => PLACE.every((p) => p.test(u)));
    expect(rule).toMatch(/\breview/i);
  });

  it("rule 5 gives S-046 (#179) as a reason", () => {
    expect(together(RULE5, [/\bS-046\b/, /#179\b/, /\breview/i])).toBe(true);
  });

  it("plugin/README.md says when Claude Code's sandbox counts, with a link to its documentation", () => {
    const text = read("plugin/README.md");
    expect(
      together(text, [
        /\bsandbox\b/i,
        /\bstrictAllowlist\b/,
        /\ballowUnsandboxedCommands\b/,
        /\bcredential file\b/i,
        /\bvariable\b/i,
        /\]\(https:\/\/code\.claude\.com\/docs\/[^)\s]*sandbox[^)\s]*\)/,
      ]),
    ).toBe(true);
  });

  it("an entry docs/limitations.md already had says it is an instruction, not a lock", () => {
    const EXISTING = [
      "It writes insecure code that looks safe",
      "It passes by changing the tests or the checks",
      "It cannot observe production or a release",
      "It follows instructions hidden in what it reads",
      "Agents that review agents share blind spots",
    ];
    const page = read("docs/limitations.md");
    const holds = EXISTING.filter((h) =>
      together(section(page, h), [
        ...PLACE,
        CREDENTIALS[0] as RegExp,
        /\breviewer\b/i,
        /\binstruction to the agent, not a lock\b/i,
      ]),
    );
    expect(holds).toHaveLength(1);
  });
});

// AC5 ---------------------------------------------------------------------------------------------

describe("S-084 AC5: the reviewer agent is otherwise as it was", () => {
  it("keeps its front matter", () => {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(REVIEWER)?.[1] ?? "";
    expect(parse(front)).toEqual({
      name: "reviewer",
      description:
        "Clean-context reviewer of one Sprintloop story pull request. Reads the diff, the story and the CI output, runs the tests, and reports blocking findings. It never edits files.",
      tools: "Read, Grep, Glob, Bash",
      disallowedTools: "Edit, Write, MultiEdit, NotebookEdit",
      model: "inherit",
    });
  });

  it("keeps its sections, in order", () => {
    const outside = REVIEWER.replace(/^```[\s\S]*?^```/gm, "");
    expect([...outside.matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1])).toEqual([
      "Inputs",
      "How to work",
      "Output",
      "Stop when",
    ]);
  });

  it("still leaves a stricter test to someone else to run and commit", () => {
    expect(flat(section(REVIEWER, "How to work"))).toContain("you do not run it or commit it");
  });
});
