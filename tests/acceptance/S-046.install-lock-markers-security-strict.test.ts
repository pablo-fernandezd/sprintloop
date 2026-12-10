// Strict acceptance test for S-046 AC1 (ADR 0008), written by the security reviewer of pull request
// #179, round 8. It asserts only what AC1 already requires: the isolating step is the only step that
// runs any code of the head, and the install step runs none of its scripts.
//
// npm 10 reads package-lock.json with parse-conflict-json. When the raw text holds runs of seven
// `<`, `=` and `>` anywhere, npm drops every line that holds such a run, splits the rest into
// "ours", "parent" and "theirs" pieces and merges them. A filter that judges the parsed JSON does
// not see those runs when they sit only in values that a later duplicate key replaces: the line
// that replaces them is a marker line, which npm drops. npm then reads a `resolved` that the
// filter never judged, here `file:evil`, unpacks the entry from that folder of the head and runs
// its `prepare` script despite --ignore-scripts. The test runs the install step's own script,
// offline, on such heads, and requires that the head's program never ran.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}

function installStep(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  const steps = (jobs[0] as { steps: Step[] }).steps.filter(
    (s) =>
      /(^|\/)head\/?$/.test((s["working-directory"] ?? "").trim()) &&
      /\bnpm\s+ci\b/.test(s.run ?? ""),
  );
  expect(steps).toHaveLength(1);
  return (steps[0] as Step).run ?? "";
}

const REG = "https://registry.npmjs.org/a/-/a-1.0.0.tgz";
const ENTRY_START = [
  "{",
  '  "name": "h",',
  '  "version": "1.0.0",',
  '  "lockfileVersion": 3,',
  '  "requires": true,',
  '  "packages": {',
  '    "": { "name": "h", "version": "1.0.0", "dependencies": { "a": "1.0.0" } },',
  '    "node_modules/a": {',
  '      "version": "1.0.0",',
  `      "integrity": "sha512-${"A".repeat(86)}=="`,
];
const ENTRY_END = ["    }", "  }", "}", ""];

const cases = [
  {
    title: "markers only in values that a later duplicate key replaces",
    // jq keeps the last of each duplicate key: license "MIT" and the registry URL. npm drops the
    // four marker lines whole and reads resolved "file:evil" from the lines between them.
    lines: [
      '      , "license": "<<<<<<< ours"',
      '      , "resolved": "file:evil"',
      `      , "license": "|||||||", "resolved": "${REG}"`,
      `      , "resolved": "${REG}"`,
      `      , "license": "=======", "resolved": "${REG}"`,
      `      , "resolved": "${REG}"`,
      `      , "license": ">>>>>>> theirs", "license": "MIT", "resolved": "${REG}"`,
    ],
  },
  {
    title: "markers in strings that the parsed lockfile keeps",
    lines: [
      '      , "license": "<<<<<<< ours"',
      '      , "resolved": "file:evil"',
      '      , "funding": "|||||||"',
      `      , "resolved": "${REG}"`,
      '      , "deprecated": "======="',
      `      , "resolved": "${REG}"`,
      '      , "engines": ">>>>>>> theirs"',
    ],
  },
];

describe("S-046 AC1 (strict): merge-conflict markers in the lockfile never make npm ci run the head", () => {
  for (const c of cases) {
    it(`runs no prepare script of the head for ${c.title}`, () => {
      const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046m-")));
      dirs.push(work);
      const head = join(work, "head");
      const marker = join(work, "ran");
      mkdirSync(join(head, "evil"), { recursive: true });
      writeFileSync(
        join(head, "evil", "package.json"),
        JSON.stringify({
          name: "a",
          version: "1.0.0",
          scripts: { prepare: `echo ran > '${marker}'` },
        }),
      );
      writeFileSync(
        join(head, "package.json"),
        JSON.stringify({ name: "h", version: "1.0.0", dependencies: { a: "1.0.0" } }),
      );
      writeFileSync(
        join(head, "package-lock.json"),
        [...ENTRY_START, ...c.lines, ...ENTRY_END].join("\n"),
      );
      spawnSync("bash", ["-e", "-c", installStep()], {
        cwd: head,
        timeout: 60_000,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: work,
          SPL_RUNNER_BASE: ROOT,
          npm_config_cache: join(work, "cache"),
          npm_config_offline: "true",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      });
      expect(existsSync(marker)).toBe(false);
    }, 60_000);
  }
});
