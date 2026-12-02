// Probe corpus from the clean-context review of PR #35: criteria with the verdict the
// Definition of Ready must give. Each entry becomes a story with valid front matter and no
// dependencies, so only the Given/When/Then detection decides.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkStoryDor } from "../../../../src/gates/dor/check.js";

interface Probe {
  id: string;
  criteria: string;
  ready: boolean;
  why: string;
}

const probes = JSON.parse(
  readFileSync(new URL("./probes.json", import.meta.url), "utf8"),
) as Probe[];

const root = mkdtempSync(join(tmpdir(), "spl-dor-probes-"));
const stories = join(root, ".sprint", "stories");
mkdirSync(stories, { recursive: true });

afterAll(() => rmSync(root, { recursive: true, force: true }));

function story(probe: Probe): string {
  const text = [
    "---",
    `id: ${probe.id}`,
    `title: "Probe ${probe.id}"`,
    "epic: E1",
    "status: backlog",
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    "  include:",
    '    - "src/**"',
    "---",
    "",
    "## Story",
    "",
    "As a reviewer, I want a probe, so that the detection is pinned.",
    "",
    "## Acceptance criteria",
    "",
    probe.criteria.replace(/\r\n/g, "\n"),
    "",
  ].join("\n");
  const crlf = probe.criteria.includes("\r\n") || probe.why.includes("CRLF");
  return crlf ? text.replace(/\n/g, "\r\n") : text;
}

describe("Definition of Ready probe corpus", () => {
  it("has unique ids and both verdicts", () => {
    expect(new Set(probes.map((p) => p.id)).size).toBe(probes.length);
    expect(probes.some((p) => p.ready)).toBe(true);
    expect(probes.some((p) => !p.ready)).toBe(true);
  });

  it.each(probes)("$id ready=$ready: $why", (probe) => {
    writeFileSync(join(stories, `${probe.id}.md`), story(probe));
    const report = checkStoryDor(root, probe.id);
    expect(report.kind).toBe(probe.ready ? "ready" : "not_ready");
    // Only the criterion item may be missing.
    if (report.kind === "not_ready")
      expect(report.missing).toEqual([expect.stringMatching(/Given\/When\/Then/)]);
  });
});
