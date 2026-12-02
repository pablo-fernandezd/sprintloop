import { describe, expect, it } from "vitest";
import { acceptanceCriteria, isGivenWhenThen } from "../../../../src/gates/dor/criteria.js";

describe("acceptanceCriteria", () => {
  it("returns the list items under the Acceptance criteria heading only", () => {
    const body = [
      "## Story",
      "- outside",
      "## Acceptance criteria",
      "- **AC1.** first",
      "- **AC2.** second,",
      "  continued",
      "## Notes",
      "- outside too",
    ].join("\n");
    expect(acceptanceCriteria(body)).toEqual(["- **AC1.** first", "- **AC2.** second, continued"]);
  });

  it("keeps deeper headings inside the section and stops at a same-level heading", () => {
    const body = "## acceptance criteria\n### Edge\n1. one\n\nplain\n## Next\n- no";
    expect(acceptanceCriteria(body)).toEqual(["1. one", "plain"]);
  });

  it("ignores headings inside fenced code blocks", () => {
    const body = "## Story\n```\n## Acceptance criteria\n- fake\n```\n";
    expect(acceptanceCriteria(body)).toEqual([]);
  });

  it("ends a criterion at any heading, so two sub-headed criteria never merge", () => {
    const body = [
      "## Acceptance criteria",
      "",
      "### AC1",
      "Given a story, Then it is known.",
      "### AC2",
      "When I run it, Then it passes.",
    ].join("\n");
    expect(acceptanceCriteria(body)).toEqual([
      "Given a story, Then it is known.",
      "When I run it, Then it passes.",
    ]);
    expect(acceptanceCriteria(body).some(isGivenWhenThen)).toBe(false);
  });

  it("drops HTML comments", () => {
    const body =
      "## Acceptance criteria\n<!-- Write each as: Given <context>, When <action>, Then <outcome>. -->\n";
    expect(acceptanceCriteria(body)).toEqual([]);
  });

  it("keeps nested list items with their parent and accepts a colon after the heading", () => {
    const body =
      "## Acceptance criteria:\n- **AC1.** Login\n  - Given a user\n  - When they log in\n  - Then they see their page\n- **AC2.** other";
    const criteria = acceptanceCriteria(body);
    expect(criteria).toHaveLength(2);
    expect(isGivenWhenThen(criteria[0] ?? "")).toBe(true);
  });

  it("splits nested list items that are not Given/When/Then steps", () => {
    const grouped = [
      "## Acceptance criteria",
      "- Login",
      "  - **AC1.** Given a user, Then they see the page.",
      "  - **AC2.** When they log in, Then they are welcomed.",
    ].join("\n");
    expect(acceptanceCriteria(grouped)).toHaveLength(3);
    expect(acceptanceCriteria(grouped).some(isGivenWhenThen)).toBe(false);
    const indented = [
      "## Acceptance criteria",
      "  - **AC1.** Given a user, Then they see the page.",
      "  - **AC2.** When they log in, Then they are welcomed.",
    ].join("\n");
    expect(acceptanceCriteria(indented)).toHaveLength(2);
    expect(acceptanceCriteria(indented).some(isGivenWhenThen)).toBe(false);
  });

  it("keeps a keyword-led nested item that holds a whole criterion as a criterion of its own", () => {
    const body = [
      "## Acceptance criteria",
      "- Login",
      "  - Given a logged-out user, Then the login page is shown.",
      "  - When the user logs in, Then the dashboard is shown.",
    ].join("\n");
    expect(acceptanceCriteria(body)).toHaveLength(3);
    expect(acceptanceCriteria(body).some(isGivenWhenThen)).toBe(false);
  });

  it("keeps nested steps whose text has a keyword inside a clause", () => {
    const body = [
      "## Acceptance criteria",
      "- **AC1.** Session",
      "  - Given a user whose session expired",
      "  - When they log in again and then reload",
      "  - Then they see the page when it loads",
    ].join("\n");
    expect(acceptanceCriteria(body)).toHaveLength(1);
    expect(acceptanceCriteria(body).some(isGivenWhenThen)).toBe(true);
  });

  it("treats tab-indented steps as nested", () => {
    const body =
      "## Acceptance criteria\n- **AC1.** Login\n\t- Given a user\n\t- When they log in\n\t- Then they see their page";
    expect(acceptanceCriteria(body)).toHaveLength(1);
    expect(acceptanceCriteria(body).some(isGivenWhenThen)).toBe(true);
  });

  it("returns nothing when there is no such section", () => {
    expect(acceptanceCriteria("## Story\nGiven a, When b, Then c")).toEqual([]);
  });
});

describe("isGivenWhenThen", () => {
  it.each([
    ["Given a, When b, Then c", true],
    ["given a, when b, then c", true],
    ["Given a, Then c", false],
    ["When b, Then c, Given a", false],
    ["Givens a, Whenever b, Thence c", false],
    ["TODO: write this as Given/When/Then.", false],
    ["TBD (Given / When / Then)", false],
    ["Given-When-Then is a format.", false],
    ["Given <context>, When <action>, Then <outcome>.", false],
    ["Given a story with `risk: low`, When I run it, Then it exits 0", true],
    ["- **AC1.** **Given** a story, **When** I run it, **Then** it passes.", true],
    ["Given: a story. When: I run it. Then: it passes.", true],
    ["Given a CLI, When -v is passed, Then it prints the version.", true],
    ["Given - When - Then", false],
    ["| AC | Given | When | Then |", false],
    ["- **AC1.** Given ..., When ..., Then ...", false],
    ["- **AC1.** Given …, When …, Then …", false],
    ["Given [context], When [action], Then [outcome].", false],
    ['Given .env is loaded, When `spl` runs, Then it reads "KEY".', true],
    ["Given 3 stories, When 'check' runs, Then 2 pass", true],
    ["Given $HOME is unset, When I run `spl init`, Then it uses the current directory.", true],
    ["Given ~/.config/spl exists, When ./tmp is used, Then #35 is closed by @alice", true],
    ["Given [the sample story](x.md), When (as an admin) I move it, Then it moves", true],
    ["Given TBD, When TBD, Then TBD.", false],
    ["Given {context}, When ?, Then ___", false],
    ["Given (context), When (action), Then (outcome).", false],
    ["| AC1 | Given a story | When I run it | Then it passes |", true],
  ])("%s -> %s", (text, expected) => {
    expect(isGivenWhenThen(text)).toBe(expected);
  });
});
