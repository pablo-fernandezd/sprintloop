import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readPullRequest } from "../../../../src/gates/pr/event.js";

const dir = mkdtempSync(join(tmpdir(), "spl-event-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const SHA = "a".repeat(40);
const HEAD = "b".repeat(40);

function file(payload: unknown): string {
  const path = join(dir, `${Math.random()}.json`);
  writeFileSync(path, typeof payload === "string" ? payload : JSON.stringify(payload));
  return path;
}

describe("readPullRequest", () => {
  it("reads title, body, labels and base sha", () => {
    const pr = readPullRequest(
      file({
        pull_request: {
          number: 3,
          title: "S-001 x",
          body: null,
          labels: [{ name: "no-story" }, { name: "bug" }],
          base: { sha: SHA },
          head: { sha: HEAD },
        },
      }),
    );
    expect(pr).toEqual({
      number: 3,
      title: "S-001 x",
      body: "",
      labels: ["no-story", "bug"],
      baseSha: SHA,
      headSha: HEAD,
    });
  });

  it("throws on anything that is not a usable pull_request payload", () => {
    const ok = { title: "t", body: "", labels: [], base: { sha: SHA }, head: { sha: HEAD } };
    expect(() => readPullRequest(undefined)).toThrow(/GITHUB_EVENT_PATH/);
    expect(() => readPullRequest(join(dir, "missing.json"))).toThrow();
    expect(() => readPullRequest(file("{oops"))).toThrow();
    expect(() => readPullRequest(file({ ref: "refs/heads/main" }))).toThrow();
    expect(() => readPullRequest(file({ pull_request: { ...ok, title: 1 } }))).toThrow();
    expect(() => readPullRequest(file({ pull_request: { ...ok, labels: ["x"] } }))).toThrow();
    expect(() => readPullRequest(file({ pull_request: { ...ok, base: {} } }))).toThrow();
    expect(() =>
      readPullRequest(file({ pull_request: { ...ok, base: { sha: "HEAD" } } })),
    ).toThrow();
    expect(() => readPullRequest(file({ pull_request: { ...ok, body: 5 } }))).toThrow();
    expect(() => readPullRequest(file({ pull_request: { ...ok, head: {} } }))).toThrow();
    expect(readPullRequest(file({ pull_request: ok })).headSha).toBe(HEAD);
  });
});
