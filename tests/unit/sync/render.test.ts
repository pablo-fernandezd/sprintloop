import { describe, expect, it } from "vitest";
import type { Epic, Story } from "../../../src/model/schema.js";
import { desiredEpic, desiredStory, isManaged, markerOf } from "../../../src/sync/github/render.js";

const story: Story = {
  id: "S-007",
  title: "Init",
  epic: "E2",
  status: "refined",
  risk: "low",
  sprint: 1,
  depends_on: ["S-001", "S-004"],
  scope: { include: ["src/**"] },
  file: "/x/.sprint/stories/S-007.md",
  body: "\n## Story\n\nText.\n",
};
const epic: Epic = {
  id: "E2",
  title: "CLI",
  release: "v0.1",
  first_sprint: 1,
  stories: ["S-007"],
  file: "/x/.sprint/epics/E2.md",
  body: "\n## Goal\n\nGoal.\n",
};

describe("markerOf", () => {
  it.each([
    ["<!-- spl:id S-015 -->\nbody", "S-015"],
    ["<!-- spl:id E5 -->", "E5"],
    ["<!-- spl:id S-015 -->\r\nbody", "S-015"],
    ["text\n<!-- spl:id S-015 -->", undefined],
    ["<!-- spl:id S-015 --> trailing", undefined],
    [null, undefined],
    [undefined, undefined],
  ])("reads %j as %j", (body, id) => {
    expect(markerOf(body)).toBe(id);
  });
});

describe("desired issues", () => {
  it("renders a story with the marker, metadata, body, labels and milestone", () => {
    const d = desiredStory(story, "o/r", "https://github.com");
    expect(d.title).toBe("S-007: Init");
    expect(d.body).toBe(
      "<!-- spl:id S-007 -->\nEpic E2 · risk low · sprint 1 · depends on S-001, S-004 · source " +
        "[`.sprint/stories/S-007.md`](https://github.com/o/r/blob/HEAD/.sprint/stories/S-007.md)" +
        "\n\n## Story\n\nText.\n\n---\n_Mirrored from `.sprint/`, which is the source of truth. " +
        "Edit the file, not this issue._",
    );
    expect(d.labels).toEqual(["type:story", "epic:E2", "risk:low", "status:refined"]);
    expect(d.milestone).toBe("Sprint 1");
    expect(d.parent).toBe("E2");
  });

  it("renders an epic without a milestone or parent", () => {
    const d = desiredEpic(epic, "o/r", "https://ghe.example");
    expect(d.title).toBe("E2: CLI");
    expect(d.body.split("\n")[1]).toBe(
      "Release v0.1 · first sprint 1 · source [`.sprint/epics/E2.md`](https://ghe.example/o/r/blob/HEAD/.sprint/epics/E2.md)",
    );
    expect(d.labels).toEqual(["type:epic", "epic:E2"]);
    expect(d.milestone).toBeUndefined();
    expect(d.parent).toBeUndefined();
  });

  it("knows which labels it manages", () => {
    expect(["type:story", "epic:E1", "risk:low", "status:done"].every(isManaged)).toBe(true);
    expect(["bug", "status", "Status:done", "priority:high"].some(isManaged)).toBe(false);
  });
});
