// Strict acceptance tests for S-045 (ADR 0008), written by the security reviewer of #156.
// They assert only what AC3 and AC4 already require, on inputs the locked tests do not try:
// - AC4: the gate applies to every minor and major version from `since`, compared as numbers;
// - AC3: a reproduction outside a public finding's section fails, also when it follows a public
//   section under another level-2 heading, when the heading says "reproduce", and with CRLF;
// - AC4: text from the report reaches the output only through `printable`, also when the yaml
//   library would warn about it.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = resolve("dist/cli.js");
const WORKFLOW = join(ROOT, ".sprint", "workflow.yaml");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(version: string, report: string | null): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-s045-strict-")));
  dirs.push(root);
  mkdirSync(join(root, ".sprint"));
  copyFileSync(WORKFLOW, join(root, ".sprint", "workflow.yaml"));
  const folder = join(root, "docs", "security", "pentests");
  mkdirSync(folder, { recursive: true });
  if (report !== null) writeFileSync(join(folder, `${version}.md`), report);
  return root;
}

function release(version: string, dir: string) {
  const r = spawnSync(process.execPath, [CLI, "check", "release", version, "--dir", dir], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    timeout: 30_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}

const FRONT = [
  "---",
  "version: 0.2.0",
  "sign_off:",
  "  by: Maintainer One",
  "  on: 2027-01-20",
  "  in: https://example.org/thread/msg-4711",
  "findings:",
  "  - id: P-001",
  "    title: A planted link redirects a write",
  "    severity: critical",
  "    status: fixed",
  "    surface: cli",
  "    fixed_in: https://github.com/example/project/pull/201",
  "  - id: P-006",
  "    severity: medium",
  "    status: open",
  "    exploitable: true",
  "---",
  "",
];
const PUBLIC = [
  "## P-001: A planted link redirects a write",
  "",
  "### Reproduction",
  "",
  "1. Steps.",
  "",
];

const report = (body: string[], eol = "\n") => [...FRONT, ...body].join(eol);

describe("S-045 strict, AC4: versions compare as numbers", () => {
  for (const v of ["0.10.0", "v0.10.0", "0.20.0"]) {
    it(`${v} is a minor version after 0.2.0: it needs a report`, () => {
      const r = release(v, project(v.replace(/^v/, ""), null));
      expect(r.status, r.all).toBe(1);
    });
  }
});

describe("S-045 strict, AC3: a reproduction outside a public finding's section fails", () => {
  it("passes the control: a reproduction under the public finding's own section", () => {
    const r = release("0.2.0", project("0.2.0", report(PUBLIC)));
    expect(r.status, r.all).toBe(0);
  });

  it("fails when another level-2 section follows the public one", () => {
    const body = [...PUBLIC, "## Appendix", "", "### Reproduction", "", "1. Do this.", ""];
    const r = release("0.2.0", project("0.2.0", report(body)));
    expect(r.status, r.all).toBe(1);
  });

  it("fails when the heading says reproduce", () => {
    const body = ["## Summary", "", "### Steps to reproduce", "", "1. Do this.", "", ...PUBLIC];
    const r = release("0.2.0", project("0.2.0", report(body)));
    expect(r.status, r.all).toBe(1);
  });

  it("fails with CRLF line ends too", () => {
    const body = ["## Summary", "", "### Reproduction", "", "1. Do this.", "", ...PUBLIC];
    const r = release("0.2.0", project("0.2.0", report(body, "\r\n")));
    expect(r.status, r.all).toBe(1);
  });
});

describe("S-045 strict, AC4: the yaml library never prints report text", () => {
  it("does not echo a collection key through a warning", () => {
    const text = report(PUBLIC).replace(
      "version: 0.2.0\n",
      'version: 0.2.0\n? [a, "##[error]forged"]\n: 1\n',
    );
    const r = release("0.2.0", project("0.2.0", text));
    expect(r.status, r.all).toBe(1);
    expect(r.all).not.toContain("##[");
    expect(r.stderr).not.toMatch(/Warning/);
  });
});
