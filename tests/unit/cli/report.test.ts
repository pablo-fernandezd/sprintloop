import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerReport } from "../../../src/cli/report.js";

let root = "";
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe("spl report", () => {
  it("shows control characters in a problem on stderr by the rule of every message", async () => {
    root = mkdtempSync(join(tmpdir(), "spl-report-cli-"));
    mkdirSync(join(root, ".sprint", "sprints"), { recursive: true });
    mkdirSync(join(root, ".sprint", "stories"));
    writeFileSync(
      join(root, ".sprint", "sprints", "sprint-01.md"),
      "---\nid: sprint-01\nstories: []\n---\n",
    );
    writeFileSync(join(root, ".sprint", "stories", "a\u001b[31mb\u202ec.md"), "no front matter\n");
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text: string) => void errors.push(text));
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const program = new Command();
    registerReport(program);
    await program.parseAsync(["report", "sprint-01", "--dir", root], { from: "user" });
    expect(process.exitCode).toBe(1);
    expect(errors.some((e) => e.startsWith(".sprint/stories/a?[31mb?c.md: "))).toBe(true);
    expect(errors.join("")).not.toContain("\u001b");
    expect(errors.join("")).not.toContain("\u202e");
  });
});
