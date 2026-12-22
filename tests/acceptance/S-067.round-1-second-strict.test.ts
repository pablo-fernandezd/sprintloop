// Strengthens S-067 AC3: a base whose action declares the report input is copied, whatever
// comments and line endings the file holds. Locked oracle once committed (ADR 0008).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Step = { run?: string };
type Job = { name?: string; steps?: Step[] };

/** The script of the spl-gates step that copies the base's action. */
function copyScript(): string {
  const ci = parse(readFileSync(resolve(".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, Job>;
  };
  const gates = Object.values(ci.jobs).find((j) => j.name === "spl-gates");
  const step = gates?.steps?.find((s) => s.run?.includes("base/action"));
  return String(step?.run);
}

function copy(yml: string) {
  const cwd = mkdtempSync(join(tmpdir(), "spl-s067-strict-"));
  dirs.push(cwd);
  mkdirSync(join(cwd, "base/action"), { recursive: true });
  writeFileSync(join(cwd, "base/action/action.yml"), yml);
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", copyScript()], {
    cwd,
    env: { PATH: "/usr/bin:/bin", HOME: cwd },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, cwd };
}

const lines = (...l: string[]) => `${["name: gates", ...l].join("\n")}\n`;
const RUNS = ["runs:", "  using: composite", "  steps: []"];

const DECLARED: Record<string, string> = {
  "a comment at the margin before the input": lines(
    "inputs:",
    "  dir:",
    "    required: false",
    "# The report.",
    "  report:",
    "    required: false",
    ...RUNS,
  ),
  "a comment indented less than the inputs": lines(
    "inputs:",
    "  # The inputs.",
    "    report:",
    "      required: false",
    ...RUNS,
  ),
  "CRLF line endings": lines("inputs:", "  report:", "    required: false", ...RUNS).replaceAll(
    "\n",
    "\r\n",
  ),
};

describe("S-067 AC3: a declared report input is found among comments and CRLF", () => {
  for (const [what, yml] of Object.entries(DECLARED)) {
    it(`copies the base's action: ${what}`, () => {
      expect(parse(yml).inputs.report).toBeDefined();
      const { code, out, cwd } = copy(yml);
      expect(code, out).toBe(0);
      expect(readFileSync(join(cwd, "action/action.yml"), "utf8")).toBe(yml);
    });
  }
});
