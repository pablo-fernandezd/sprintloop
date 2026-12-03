import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { missingStories, referencedStories } from "../../../../src/gates/pr/story.js";

describe("referencedStories", () => {
  it("takes whole S-NNN ids from the title, in order, once each", () => {
    expect(referencedStories("S-008 + S-019: split (S-008)", "")).toEqual(["S-008", "S-019"]);
    expect(referencedStories("S-1, s-010, S-010a, XS-010, S-010-b", "")).toEqual([]);
    expect(referencedStories("S-1000 big", "")).toEqual(["S-1000"]);
  });

  it("takes ids from Story: body lines only", () => {
    const body =
      "## Story\n\nStory: S-042 <!-- one -->\r\n  Story:S-043\nsee S-044\nstory: S-045\n";
    expect(referencedStories("Title", body)).toEqual(["S-042", "S-043"]);
    expect(referencedStories("Title", "Story: S-NNN\nStory: S-0420x")).toEqual([]);
    expect(referencedStories("Title", "Story: S-041, S-099 and S-1")).toEqual(["S-041", "S-099"]);
  });

  it("treats letters of any script as part of a word", () => {
    expect(referencedStories("ÉS-041 S-041é ñS-042", "")).toEqual([]);
  });
});

describe("missingStories", () => {
  it("lists the ids without a story file", () => {
    const root = mkdtempSync(join(tmpdir(), "spl-story-"));
    try {
      mkdirSync(join(root, ".sprint", "stories"), { recursive: true });
      writeFileSync(join(root, ".sprint", "stories", "S-001.md"), "---\nid: S-001\n---\n");
      mkdirSync(join(root, ".sprint", "stories", "S-003.md"));
      expect(missingStories(root, ["S-001", "S-002", "S-003"])).toEqual(["S-002", "S-003"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
