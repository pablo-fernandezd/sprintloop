import { describe, expect, it } from "vitest";
import type { Git } from "../../../../src/gates/dod/oracle.js";
import type { PullRequest } from "../../../../src/gates/pr/event.js";
import { humanValidation, readBody, VALIDATED_LABEL } from "../../../../src/gates/pr/human.js";

const REV = "a".repeat(40);
const LINK = "https://chat.example.invalid/m/1";
const CHECK = "The list shows the newest entry first";

/** A git that holds, at any commit, the entries of `.sprint/stories/`: "mode" and text by id. */
function gitWith(
  stories: Record<string, [mode: string, text: string]>,
  folders = ["040000", "040000"],
  prefix = "",
) {
  const calls: string[][] = [];
  const top = `${prefix}.sprint`;
  const stem = `${top}/stories`;
  const git = {
    lines: (...args: string[]) => {
      calls.push(args);
      const path = args.at(-1);
      if (path === top) return folders[0] ? [`${folders[0]} tree 1\t${top}`] : [];
      if (path === stem) return folders[1] ? [`${folders[1]} tree 1\t${stem}`] : [];
      return Object.entries(stories).map(([id, [mode]]) => `${mode} blob 1\t${stem}/${id}.md`);
    },
    run: (args: string[]) => {
      calls.push(args);
      const id = /(S-\d+)\.md$/.exec(args[1] as string)?.[1] as string;
      const text = stories[id]?.[1] as string;
      if (text === "GONE") throw new Error("git show failed: fatal: bad object");
      return text;
    },
  };
  return { git: git as unknown as Git, calls };
}
const front = (fields: object) =>
  `---\n${Object.entries(fields)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join("\n")}\n---\n`;
const withChecks = (...human_checks: string[]): [string, string] => [
  "100644",
  front({ human_checks }),
];

interface Given {
  title?: string;
  body?: string;
  labels?: string[];
  noStory?: boolean;
  prefix?: string;
}
function judge(git: Git, given: Given = {}) {
  const { title = "", body = "Story: S-901", labels = [VALIDATED_LABEL], noStory = false } = given;
  const pr = { number: 1, title, body, labels, baseSha: REV, headSha: REV } as PullRequest;
  return humanValidation(git, given.prefix ?? "", pr, noStory, () => REV);
}
const body = (...lines: string[]) => ["Story: S-901", "## Human validation", ...lines].join("\n");
/** What the gate says is missing from this body for a story with `checks`. */
function missing(checks: string[], ...lines: string[]): string[] {
  const { ok, details } = judge(gitWith({ "S-901": withChecks(...checks) }).git, {
    body: body(...lines),
  });
  if (ok) expect(details).toHaveLength(1 + checks.length);
  return ok ? [] : details.slice(1).flatMap((l) => (l.startsWith(HOW) ? [] : [l.trim()]));
}
const box = (words: string) => `- [x] ${words}`;
const VALIDATED = `Validated in: ${LINK}`;
const HOW = "  the body is read as written";
const NO_LINK = 'no https:// link on a "Validated in:" line of the section';

describe("readBody (S-042)", () => {
  it.each<[string, string, string[]]>([
    ["a comment in a line", "a <!-- b --> c", ["a <!----> c"]],
    ["two comments in a line", "a<!-- b -->c<!-- d -->", ["a<!---->c<!---->"]],
    [
      "a comment mark that its paragraph does not close",
      "a <!-- b\n\nc -->",
      ["a <!-- b", "", "c -->"],
    ],
    ["a comment over lines", "a <!-- b\nc\nd --> e\nf", ["a ", "", "<!----> e", "f"]],
    ["the shortest comments", "a<!-->b\na<!--->b", ["a<!---->b", "a<!---->b"]],
    [
      "a comment mark in a code span",
      "`<!--` a\n``x ` <!-- y`` b",
      ["`<!--` a", "``x ` <!-- y`` b"],
    ],
    ["a code span that never ends", "`` a ` <!-- b\nc -->", ["`` a ` ", "<!---->"]],
    ["a comment that starts or ends in a code span", "`a\nb <!-- c` --> d", ["`a", "b <!----> d"]],
    [
      "an escaped backtick and an escaped mark",
      "\\` <!-- a ` -->\n\\<!-- b",
      ["\\` <!---->", "\\<!-- b"],
    ],
    ["a comment mark in a fence", "```\n<!--\n```\na", ["", "", "", "a"]],
    ["a comment mark in a fence of `~`", "~~~\n<!--\n~~~\na", ["", "", "", "a"]],
    ["a fence mark in a comment", "<!--\n```\n-->\na", ["", "", "<!---->", "a"]],
    ["a fence as a list item", "- ```\n  a\n  ```\nb", ["", "", "", "b"]],
    ["a fence in a list item", "- a\n    ```\n    b\n    ```\nc", ["- a", "", "", "", "c"]],
    [
      "a shorter, a longer and another closing line",
      "````\n```\n~~~~\n````x\n`````\na",
      ["", "", "", "", "", "a"],
    ],
    ["a closing line too far to the right", "```\n    ```\na\n   ```\nb", ["", "", "", "", "b"]],
    ["backticks that are no fence", "```a``` b\n``\nc", ["```a``` b", "``", "c"]],
    [
      "indented code",
      "a\n\n    ```\n    <!-- b -->\n\nc",
      ["a", "", "    ```", "    <!-- b -->", "", "c"],
    ],
    ["a code block that ends with its list item", "- ```\n  a\nb", ["", "", "b"]],
    [
      "a comment mark in HTML, where nothing escapes it",
      "<p>\n\\<!-- `<!--`\nb",
      ["<p>", "\\", ""],
    ],
    [
      "a comment that HTML opens and ends",
      "<p>\n<!--\n\na -->\n\n<p>b --> c",
      ["<p>", "", "", "", "", "<!----> c"],
    ],
    ["a comment that ends with no block of its own", "- <!--\n\na", ["- ", "", ""]],
    ["a comment in a table", "| a |\n| - |\n| b <!-- c --> |", ["| a |", "| - |", "| b <!----> |"]],
    [
      "a comment that a processing instruction opens",
      "a <?b> <!-- ?>\n-->\n\nc",
      ["a <?b> ", "", "", ""],
    ],
    ["a comment that CDATA opens", "a <![CDATA[b> <!-- ]]> c\nd", ["a <![CDATA[b> ", ""]],
    ["a comment that ends in one of them", "a <?b> <!-- c --> ?> d", ["a <?b> <!----> ?> d"]],
    [
      "a comment mark before the first `>` of one",
      "a <?b <!-- c ?> d\ne",
      ["a <?b <!-- c ?> d", "e"],
    ],
    ["one of them that does not end", "a <? <!-- b --> c", ["a <? <!----> c"]],
    ["marks of both in code spans", "a `<?` `<!--` ?>\nb", ["a `<?` `<!--` ?>", "b"]],
    [
      "a comment after a tag with a backtick",
      'a <b c="`"> <!-- d\n` -->',
      ['a <b c="`"> ', "<!---->"],
    ],
    ["a comment after a link with a backtick", "a <x:`> <!-- d\n` -->", ["a <x:`> ", "<!---->"]],
    ["a comment after a link's backtick", "[a](b`c) <!-- d\n` --> e", ["[a](b`c) ", "<!----> e"]],
    [
      "a comment in one of them after an address",
      "<a`b@c.d> <?e> <!-- ?> `\nf",
      ["<a`b@c.d> <?e> ", ""],
    ],
    [
      "a comment in one of them after a link",
      "[a](b`c) <![CDATA[d> <!-- ]]> `",
      ["[a](b`c) <![CDATA[d> "],
    ],
    ["a comment in one of them after a title", "[a](b '`') <?c> <!-- ?> `", ["[a](b '`') <?c> "]],
    ["a comment in one of them after an image", "![a`](b) <?c> <!-- ?> `", ["![a`](b) <?c> "]],
    [
      "a comment in one of them between two cells",
      "| ` |\n| - |\n| <?a> <!-- ?> |\n| ` |\n\nb",
      ["| ` |", "| - |", "| <?a> ", "", "", ""],
    ],
    [
      "the first of two that leave a comment open",
      "a <![CDATA[b> <!-- ]]> --> <?c> <!-- ?>",
      ["a <![CDATA[b> "],
    ],
    [
      "the first of two, the other way round",
      "a <?b> <!-- ?> --> <![CDATA[c> <!-- ]]>",
      ["a <?b> "],
    ],
    ["one whose start holds an end", "`<?a` <?> <!-- ?>\nb", ["`<?a` <?> ", ""]],
    ["one after one that leaves none open", "a <?b> ?> <?c> <!-- ?>", ["a <?b> ?> <?c> "]],
    ["a comment before one that would hide less", "a <!-- b\nc <?d> <!-- ?> -->", ["a ", ""]],
    ["a byte order mark", "\ufeff```\na\n```\nb", ["", "", "", "b"]],
    ["each kind of line end", "a\r\nb\rc\nd", ["a", "b", "c", "d"]],
  ])("%s", (_, text, lines) => {
    expect(readBody(text).lines).toEqual(lines);
  });

  it("names the line of what is never closed and hides the rest", () => {
    for (const [text, line] of [
      ["a\n```\nb\n", 1],
      ["a\n\n<p>\nb <!--\n\nc\n<p>\n", 3],
      ["a\n<!-- b\n```\n", 1],
      [`a\n${">".repeat(200)} b\nc`, 1],
      ["```\na\n```\n", undefined],
      ["```\n```", undefined],
      ["- ```\n  a\nb", undefined],
      ["<p>\n<!--\n\n<p>\n-->\nb", undefined],
    ] as const)
      expect(readBody(text).hidden, text).toBe(line);
  });

  it("takes nothing for sure after what is nested too deep for the parser", () => {
    for (const mark of ["- ", ">", "> - "]) {
      const { lines, headings } = readBody(`# a\n${mark.repeat(100)}b\n\n# c`);
      expect(lines, mark).toEqual(["# a", "", "", ""]);
      expect(headings, mark).toHaveLength(1);
    }
  });

  it("takes a body of the longest size in little time", () => {
    const size = 65_536;
    const repeat = (part: string) => part.repeat(size / part.length);
    const runs = Array.from({ length: 360 }, (_, i) => "`".repeat(i + 1)).join(" ");
    const texts = ["`", "- ", "```\n", "<!--", "<!-- -->", "\\", " ", "# ", "a\n---\n", "=\n"]
      .map(repeat)
      .concat(
        runs,
        `${"`".repeat(size / 2)}${"a`".repeat(size / 4)}`,
        `## ${" #".repeat(size / 2)}x`,
      )
      .concat(
        [
          "- ```\n",
          "<p>\n\n",
          "<p>\n<!--\n\n",
          "> - ",
          ">",
          "- a\n  ",
          '<a "',
          "<a '\"",
          "<a ",
          "<a b=' ' ",
          '<a b="',
          "<?",
          "a <!-- b\n",
          "`<!-- ",
          "| a |\n| - |\n",
        ].map(repeat),
      )
      .concat(Array.from({ length: 360 }, (_, i) => `${" ".repeat(i)}- a`).join("\n"));
    for (const text of texts) {
      const start = Date.now();
      expect(missing([CHECK], text).length).toBeGreaterThan(0);
      expect(Date.now() - start, JSON.stringify(text.slice(0, 20))).toBeLessThan(1_000);
    }
  });
});

describe("the human gate's section and boxes (S-042)", () => {
  it("ends the section at a heading of level 1 or 2 only, in each of their forms", () => {
    const missedAfter = (...lines: string[]) =>
      missing([CHECK], VALIDATED, "", ...lines, "", box(CHECK));
    const gone = [`S-901: no box: ${CHECK}`];
    for (const heading of [
      "## Next",
      "#",
      "   # Next #",
      "##\tNext",
      "Next\n===",
      "Two\n  lines\n-",
      "| a | b |\n---",
    ])
      expect(missedAfter(heading), heading).toEqual(gone);
    for (const other of [
      "### Next",
      "#Next",
      "    ## Next",
      "\\## Next",
      "####### Next",
      "---",
      "Next\n\n---",
      "- Next\n---",
      "- Next\nlazy\n---",
      "1. Next\n---",
      "> Next\n---",
      "> ## Next",
      "- ## Next",
      "| a |\n| - |\n| b |\n---",
      "<details>\n---",
      "Next\n--- -",
    ])
      expect(missedAfter(other), other).toEqual([]);
  });

  it("finds the section by its heading's text", () => {
    const { git } = gitWith({ "S-901": withChecks(CHECK) });
    const under = (heading: string) =>
      judge(git, { body: `Story: S-901\n\n${heading}\n${box(CHECK)}\n${VALIDATED}` }).ok;
    for (const heading of [
      "## Human validation",
      "  ##  Human  validation  ##  ",
      "## Human validation <!-- S-042 -->",
      "Human validation\n---",
    ])
      expect(under(heading), heading).toBe(true);
    for (const heading of ["# Human validation", "## Human validation: none", "Human validation"])
      expect(under(heading), heading).toBe(false);
  });

  const block = (...lines: string[]) => ["1. Run it", "", ...lines, ""];
  it.each<[string, string[]]>([
    ["tabs before both of its marks", block("\t```", "\tls", "\t```")],
    ["spaces, then a tab", block("    ```", "    ls", "\t```")],
    ["two tabs", ["- a", "\t- b", "", "\t\t```", "\t\tls", "\t\t```"]],
    ["tabs and `~~~`", block("\t~~~", "\tls", "\t~~~")],
    ["a line of backticks that is indented code", ["Text.", "", "    ```", ""]],
  ])("reads on after a code block with %s", (_, lines) => {
    const { git } = gitWith({ "S-901": withChecks(CHECK) });
    const ok = (...all: string[][]) =>
      ["\n", "\r\n"].map((end) => judge(git, { body: all.flat().join(end) }).ok);
    const story = ["Story: S-901", ""];
    const section = ["## Human validation", "", box(CHECK), "", VALIDATED];
    expect(ok(story, lines, section)).toEqual([true, true]);
    expect(ok(story, section.slice(0, 3), lines, section.slice(3))).toEqual([true, true]);
    // A later code block that holds the section.
    expect(ok(story, lines, ["```"], section, ["```"])).toEqual([false, false]);
  });

  it.each<[string, string[], line: number]>([
    ["a code block after indented code", ["    ```", "", "```"], 5],
    ["a code block with an indented line of backticks", ["   ```", "      ```"], 3],
    ["a comment that HTML leaves open", ["<div>", "\\<!--", "</div>", ""], 4],
    ["a comment that a list item leaves open", ["- <!--", "", "-->", ""], 3],
  ])("does not read the section in %s, and names its line", (_, lines, line) => {
    const { git } = gitWith({ "S-901": withChecks(CHECK) });
    const given = ["Story: S-901", "", ...lines, "## Human validation", box(CHECK), VALIDATED];
    const { ok, details } = judge(git, { body: given.join("\n") });
    expect(ok).toBe(false);
    expect(details.join("\n")).toContain('no "## Human validation" section');
    expect(details.join("\n")).toContain(`  line ${line} of the body hides all that follows: `);
  });

  it("compares the words of a check that holds Markdown as they are written", () => {
    for (const check of [
      "`<!--` starts a comment",
      "A **bold** word, a [link](https://a.example.invalid) and \\` stay",
      "The page has no <!-- TODO --> left",
      "Look at <!-- A",
      "- [ ] is a box",
      "``` starts a block",
      "The name a\u2028b is on one line",
      "ñandú, 名前 and \u{1F44D}",
    ]) {
      expect(missing([check], box(check), VALIDATED), check).toEqual([]);
      expect(missing([check], box(`${check} not`), VALIDATED), check).toHaveLength(1);
    }
  });

  it("gives two checks that name a comment mark a box each", () => {
    const two = ["Look at <!-- A", "Look at <!-- B"] as const;
    expect(missing([...two], box(two[0]), VALIDATED)).toEqual([`S-901: no box: ${two[1]}`]);
    expect(missing([...two], box(two[0]), box(two[1]), VALIDATED)).toEqual([]);
  });

  it("compares the comment that a check holds, and lets a box have one more", () => {
    const two = ["`<!-- A -->` stays", "`<!-- B -->` stays"] as const;
    expect(missing([...two], box(two[0]), VALIDATED)).toEqual([`S-901: no box: ${two[1]}`]);
    expect(missing([...two], box(two[1]), box(two[0]), VALIDATED)).toEqual([]);
    expect(missing([two[0]], box("`` stays"), VALIDATED)).toHaveLength(1);
    expect(missing([two[0]], box(two[0]), `- [ ] ${two[0]}`, VALIDATED)).toHaveLength(1);
    expect(missing([CHECK], `- [ ] ${CHECK} <!-- seen -->`, box(CHECK), VALIDATED)).toHaveLength(1);
  });

  it("reads no link in a comment, whatever stands before it", () => {
    for (const text of ["[a](b`c)", "<a`b@c.d>", "`", "<a b='`'>", "![`](a)"]) {
      const lines = [box(CHECK), "", `${text} <!--`, VALIDATED, "` -->"];
      expect(missing([CHECK], ...lines), text).toEqual([NO_LINK]);
      const one = `Validated in: ${text} <!-- ${LINK} --> \``;
      expect(missing([CHECK], box(CHECK), "", one), text).toEqual([NO_LINK]);
    }
  });

  /** Lines that can hide what follows from the gate, and that the page can show all the same. */
  const UNSURE = [
    "`<?a> <!-- ?>`",
    '<div title="<!--">\n</div>',
    "<!A <!-- >",
    "<div>\n<!--\n</div>\n\ntext <!-- a note -->",
  ];
  const DONE = [box(CHECK), "", VALIDATED, ""];

  it.each(UNSURE)("counts an open box and a second title after %j", (line) => {
    expect(missing([CHECK], ...DONE, line)).toEqual([]);
    expect(missing([CHECK], ...DONE, line, "", box(CHECK))).toEqual([]);
    for (const open of [`- [ ] ${CHECK}`, `  - [ ]  ${CHECK} <!-- a -->`, `- [ ] ${CHECK} <!-- a`])
      expect(missing([CHECK], ...DONE, line, "", open), open).toEqual([
        `S-901: not ticked: ${CHECK}`,
      ]);
    const two = missing([CHECK], ...DONE, line, "", "## Human validation");
    expect(two[0]).toBe('2 "## Human validation" sections in the body, not one');
    // Nobody can say if the section ends at this title: no tick counts after it, and an open box does.
    expect(missing([CHECK], ...DONE, line, "", "## Cost", "", `- [ ] ${CHECK}`)).toHaveLength(1);
  });

  it("fails when a list is nested too deep for the parser, and names its line", () => {
    for (const mark of ["- ", ">"]) {
      const [why, how] = missing([CHECK], ...DONE, `${mark.repeat(100)}b`);
      expect([why, how], mark).toEqual([
        expect.stringMatching(/^line 7 .* nested too deep$/),
        undefined,
      ]);
    }
    expect(missing([CHECK], ...DONE, `${"- ".repeat(40)}b`)).toEqual([]);
  });

  it("reads no box in a section that a comment can hold", () => {
    const { git } = gitWith({ "S-901": withChecks(CHECK) });
    const { details } = judge(git, {
      body: ["Story: S-901", "", UNSURE[0], "", "## Human validation", "", `- [ ] ${CHECK}`].join(
        "\n",
      ),
    });
    expect(details).toContain('  no "## Human validation" section in the body');
    expect(details).toContain(`  S-901: no box: ${CHECK}`);
  });

  it("counts a tick and a link only before a title that a comment can hold", () => {
    const held = ["<div>", "<!--", "</div>", "", "## Cost", "", "<div>", "-->", "</div>", ""];
    expect(missing([CHECK], ...held, ...DONE)[0]).toBe(NO_LINK);
    expect(missing([CHECK], VALIDATED, "", ...held, box(CHECK))).toEqual([
      `S-901: no box: ${CHECK}`,
    ]);
    expect(missing([CHECK], ...held.filter((line) => line !== "## Cost"), ...DONE)).toEqual([]);
  });

  it("takes no link for evidence when another box or line can stand between", () => {
    const { git } = gitWith({
      "S-901": ["100644", front({ human_checks: [CHECK], evidence: "required" })],
    });
    const ok = (between: string) => {
      const held = ["<div>", "<!--", "</div>", "", between, "", "<div>", "-->", "</div>", "", LINK];
      return judge(git, { body: body(VALIDATED, "", box(CHECK), "", ...held) }).ok;
    };
    expect(ok("text")).toBe(true);
    for (const line of [box("Else"), "- [ ] Else", "Validated in:"])
      expect(ok(line), line).toBe(false);
  });

  it.each(["* [ ] ", "+ [ ] ", "1. [ ] ", "2) [ ] ", "-  [ ] ", "-\t[ ]\t"])(
    "counts an open box that starts with %j, next to a ticked one",
    (mark) => {
      const lines = [box(CHECK), "", `${mark}${CHECK}`, "", VALIDATED];
      expect(missing([CHECK], ...lines)).toEqual(
        missing([CHECK], ...lines.with(2, `- [ ] ${CHECK}`)),
      );
      expect(missing([CHECK], ...lines)).toHaveLength(1);
      expect(missing([CHECK], ...lines.with(2, `${mark}Another thing`))).toEqual([]);
      // Ticked, it is no box of its own.
      const ticked = `${mark.replace("[ ]", "[x]")}${CHECK}`;
      expect(missing([CHECK], ...lines.with(0, "Text").with(2, ticked))).toHaveLength(1);
    },
  );

  it("takes no link's definition for evidence, because the page does not show it", () => {
    const story: [string, string] = [
      "100644",
      front({ human_checks: [CHECK], evidence: "required" }),
    ];
    const { git } = gitWith({ "S-901": story });
    const given = (line: string) => judge(git, { body: body(box(CHECK), "", line, "", VALIDATED) });
    expect(given(`[e]: ${LINK}`).ok).toBe(false);
    expect(given(`    [e]: <${LINK}>`).ok).toBe(false);
    expect(given(`[a\\]b]: ${LINK}`).ok).toBe(false);
    expect(given(`[e](${LINK})`).ok).toBe(true);
    expect(given(`Seen in [e]: ${LINK}`).ok).toBe(true);
  });

  it("counts no open box or title in a code block, in a comment block or after the section", () => {
    const open = `- [ ] ${CHECK}\n\n## Human validation\n`;
    for (const none of [
      `\`\`\`\n${open}\`\`\``,
      `~~~\n${open}`,
      `<!--\n${open}-->`,
      `<!-- a\n${open}`,
      `  <!--\n- [ ] ${CHECK}\n-->`,
      `- a\n  <!--\n  - [ ] ${CHECK}\n  -->`,
      `## Cost\n\n- [ ] ${CHECK}`,
      `- [ ] ${CHECK}, more`,
      `> - [ ] ${CHECK}`,
      `    - [ ] ${CHECK}`,
    ]) {
      expect(missing([CHECK], ...DONE, none), none).toEqual([]);
      if (!/^(?:<!-- a|~|#)/.test(none))
        expect(missing([CHECK], none, "", ...DONE, UNSURE[0] as string, "", none), none).toEqual(
          [],
        );
    }
    expect(missing([CHECK], ...DONE, `<!-- a -->\n- [ ] ${CHECK}`)).toHaveLength(1);
    expect(missing([CHECK], ...DONE, `<!-- a --!>\n- [ ] ${CHECK}\n-->`)).toHaveLength(1);
  });

  it("finds an open box of a check that holds a comment, and only of that one", () => {
    const two = ["`<!-- A -->` stays", "`<!-- B -->` stays"] as const;
    const both = [...two.map(box), "", VALIDATED, ""];
    expect(missing([...two], ...both, `- [ ] ${two[1]}`)).toEqual([`S-901: not ticked: ${two[1]}`]);
    const beside = `- [ ] ${two[1]} <!-- a -->`;
    expect(missing([...two], ...both, beside)).toContain(`S-901: not ticked: ${two[1]}`);
  });

  it("reads a box in HTML without its comments", () => {
    const check = "`<!--` never stands in the page";
    const inHtml = (...lines: string[]) => ["<div>", ...lines, "</div>", "", VALIDATED];
    expect(missing([check], box(check), "", VALIDATED)).toEqual([]);
    expect(missing([check], ...inHtml(box(check), "-->"))).toEqual([`S-901: no box: ${check}`]);
    expect(missing([check], box(check), ...inHtml(`- [ ] ${check}`, "-->"))).toHaveLength(1);
    expect(missing([CHECK], ...inHtml(`${box(CHECK)} <!-- a -->`))).toEqual([]);
  });

  it("does not take a check that is nothing but a comment for an empty box", () => {
    const check = "<!-- all of it -->";
    expect(missing([check], "- [x]", VALIDATED)).toEqual([`S-901: no box: ${check}`]);
  });

  it("does not read the rest of a line that starts in a comment as a box", () => {
    expect(missing([CHECK], `<!-- a --> ${box(CHECK)}`, VALIDATED)).toHaveLength(1);
    expect(missing([CHECK], `<!-- a\n-->${box(CHECK)}`, VALIDATED)).toHaveLength(1);
  });

  it("asks for an address after https://", () => {
    for (const none of ["https://", "https:// x", "https://<link>", "https://...", "http://a.b"])
      expect(missing([CHECK], box(CHECK), `Validated in: ${none}`), none).toEqual([NO_LINK]);
    for (const link of ["<https://a.b/c>", "[x](https://a.b)", "`https://a.b`", "(https://ñ.b)"])
      expect(missing([CHECK], box(CHECK), `Validated in: ${link}`), link).toEqual([]);
  });

  it("names a story, its check and all that the check lacks on one line", () => {
    const { git } = gitWith({
      "S-901": ["100644", front({ human_checks: [CHECK, "Two"], evidence: "required" })],
      "S-902": withChecks("Two"),
    });
    const lines = ["Story: S-901, S-902", "## Human validation", "- [ ] Two"];
    const { ok, details } = judge(git, { body: lines.join("\n"), labels: [] });
    expect(ok).toBe(false);
    expect(details).toEqual([
      "a person, not the pull request's writer, does the human checks of S-901, S-902 and adds what is missing:",
      `  ${NO_LINK}`,
      "  no label human-validated, which vouches for every check: 2 of S-901, 1 of S-902",
      `  S-901: no box, no https:// link under its box (evidence is required): ${CHECK}`,
      "  S-901, S-902: not ticked, no https:// link under its box (evidence is required): Two",
      expect.stringMatching(/^ {2}the body is read as written: .*README\.md/),
    ]);
  });

  it("names every check with its story when it passes", () => {
    const { git } = gitWith({ "S-901": withChecks(CHECK, "Two"), "S-902": withChecks("Two") });
    const lines = ["Story: S-901, S-902", "## Human validation", box(CHECK), box("Two"), VALIDATED];
    const { ok, details } = judge(git, { body: lines.join("\n") });
    expect(ok).toBe(true);
    expect(details.slice(1)).toEqual([`  S-901: ${CHECK}`, "  S-901, S-902: Two"]);
  });

  it("says how the body is read only when something can be there and not be seen", () => {
    const { git } = gitWith({ "S-901": withChecks(CHECK) });
    const said = (text: string, labels?: string[]) =>
      judge(git, { body: text, ...(labels ? { labels } : {}) }).details.some((l) =>
        l.startsWith(HOW),
      );
    expect(said(body(box(CHECK)))).toBe(true);
    expect(said(body(VALIDATED))).toBe(true);
    expect(said(`Story: S-901\n${box(CHECK)}\n${VALIDATED}`)).toBe(true);
    expect(said(body(`- [ ] ${CHECK}`, VALIDATED))).toBe(false);
    expect(said(body(box(CHECK), VALIDATED), [])).toBe(false);
  });
});

describe("the human gate's reading of the base branch (S-042)", () => {
  const good = withChecks(CHECK);
  const PATH = '".sprint/stories/S-901.md" at aaaaaaa on the base branch';

  it("reads an executable story file, and refuses a link, a submodule and a folder", () => {
    expect(judge(gitWith({ "S-901": ["100755", good[1]] }).git).details.join()).toContain(CHECK);
    for (const mode of ["120000", "160000", "040000"]) {
      const { ok, details } = judge(gitWith({ "S-901": [mode, good[1]] }).git);
      expect(ok).toBe(false);
      expect(details.slice(1)).toEqual([`  ${PATH} is not a regular file`]);
    }
  });

  it.each([
    ["a list", "---\n- a\n---\n"],
    ["a word", "---\nword\n---\n"],
    ["empty", "---\n\n---\n"],
    ["with a key given twice", `---\nhuman_checks: []\nhuman_checks: ["${CHECK}"]\n---\n`],
    ["not closed", `---\nhuman_checks: ["${CHECK}"]\n`],
  ])("refuses front matter that is %s", (_, text) => {
    const { ok, details } = judge(gitWith({ "S-901": ["100644", text] }).git);
    expect(ok).toBe(false);
    expect(details.join("\n")).toContain(`${PATH} does not parse`);
  });

  it("refuses the two fields as S-041 does, and names the field", () => {
    for (const [field, fields] of [
      ["human_checks", { human_checks: null }],
      ["human_checks.1", { human_checks: [CHECK, "--"] }],
      ["human_checks.1", { human_checks: [CHECK, ` ${CHECK}\n`] }],
      ["evidence", { human_checks: [CHECK], evidence: null }],
      ["evidence", { evidence: "required", human_checks: [] }],
    ] as const) {
      const { ok, details } = judge(gitWith({ "S-901": ["100644", front(fields)] }).git);
      expect(ok).toBe(false);
      expect(details.join("\n")).toContain(`${PATH} has a field that is not valid: ${field}: `);
    }
  });

  it("names a file that it cannot read next to what is missing of another story", () => {
    const { git } = gitWith({ "S-901": ["120000", ""], "S-902": good });
    const { ok, details } = judge(git, { body: "Story: S-901, S-902", labels: [] });
    expect(ok).toBe(false);
    expect(details[0]).toContain("S-902");
    expect(details[1]).toBe(`  ${PATH} is not a regular file`);
    expect(details).toHaveLength(7);
  });

  it("refuses a .sprint or a stories folder that is no folder, and has nothing to say without one", () => {
    for (const folders of [["120000"], ["040000", "120000"], ["040000", "100644"]]) {
      const { ok, details } = judge(gitWith({ "S-901": good }, folders).git);
      expect(ok).toBe(false);
      expect(details.at(-1)).toMatch(/ is not a folder$/);
    }
    for (const folders of [[], ["040000"]])
      expect(judge(gitWith({}, folders).git)).toEqual({ ok: true, details: [] });
  });

  it("finds the stories below a folder with a tab in its name", () => {
    const prefix = "apps/a\tb/";
    const { git } = gitWith({ "S-901": good }, undefined, prefix);
    expect(judge(git, { prefix }).details.join("\n")).toContain(CHECK);
  });

  it("lets a git error out, and does not call git for a pull request that names no story", () => {
    expect(() => judge(gitWith({ "S-901": ["100644", "GONE"] }).git)).toThrow("git show failed");
    const { git, calls } = gitWith({ "S-901": good });
    expect(judge(git, { body: "text" })).toEqual({ ok: true, details: [] });
    expect(calls).toEqual([]);
  });

  it("asks git once for the names of the stories, however many the body gives", () => {
    const { git, calls } = gitWith({ "S-901": good, "S-902": withChecks() });
    const ids = Array.from({ length: 5_000 }, (_, i) => `S-${i + 100}`);
    judge(git, { body: `Story: ${ids.join(" ")}` });
    expect(calls).toHaveLength(5);
  });

  it("with no-story, names a file that it cannot read, and does not fail", () => {
    const { git } = gitWith({ "S-901": ["120000", ""], "S-902": good, "S-903": withChecks() });
    const said = judge(git, { title: "S-901, S-902, S-903", body: "", noStory: true });
    expect(said).toMatchObject({ ok: true, notice: true });
    expect(said.details).toEqual([
      "not judged, because of the label no-story: the human checks of S-902",
      `  ${PATH} is not a regular file`,
    ]);
    const alone = judge(git, { title: "S-901", body: "", noStory: true });
    expect(alone).toMatchObject({ ok: true, notice: true });
    expect(alone.details).toHaveLength(2);
    expect(judge(git, { title: "S-903", body: "", noStory: true }).details).toEqual([]);
  });
});
