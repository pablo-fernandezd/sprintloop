// Strict acceptance test for S-046 AC1 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 8. It asserts only what AC1 already requires: the isolating step is the only
// step that runs any code of the head.
//
// npm 10 reads package-lock.json with parse-conflict-json. When the raw text holds a run of 7 `<`,
// 7 `=` and 7 `>` anywhere, it drops every line that holds one (or a run of 7 `|`), parses the
// pieces between them and merges them. A JSON reader that keeps the last of two equal keys, as jq
// and JSON.parse both do, never sees a marker whose key a later one overwrites, so such markers
// can make npm read a lock entry that no check of the parsed lockfile ever saw: here a `resolved`
// that names a folder of the head, whose `prepare` script pacote runs despite --ignore-scripts.
// The test runs the install step's own script, offline, on such heads, and requires that the
// head's program never ran.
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

const ROOT_ENTRY = '{ "name": "h", "version": "1.0.0", "dependencies": { "a": "^1.0.0" } }';
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const REGISTRY = "https://registry.npmjs.org/a/-/a-1.0.0.tgz";
const entry = (resolved: string) =>
  `{ "version": "1.0.0", "resolved": "${resolved}", "integrity": "${INTEGRITY}" }`;
const packages = (resolved: string) =>
  `{ "": ${ROOT_ENTRY}, "node_modules/a": ${entry(resolved)} }`;

// In both lockfiles the last of each repeated key holds no marker and a registry tarball URL.
const cases = [
  {
    title: "markers in lock entry keys that later keys overwrite",
    lock: [
      "{",
      '  "name": "h", "version": "1.0.0", "lockfileVersion": 3, "requires": true,',
      `  "packages": { "": ${ROOT_ENTRY}, "node_modules/a": {`,
      `    "version": "1.0.0", "resolved": "${REGISTRY}", "integrity": "${INTEGRITY}",`,
      '    "license": "<<<<<<< ours",',
      '    "resolved": "file:evil",',
      '    "license": "=======",',
      `    "resolved": "${REGISTRY}",`,
      '    "license": ">>>>>>> theirs",',
      '    "license": "MIT"',
      "  } }",
      "}",
    ],
  },
  {
    title: "markers in top-level keys that later keys overwrite",
    lock: [
      "{",
      '  "name": "h", "version": "1.0.0", "lockfileVersion": 3, "requires": true,',
      `  "packages": ${packages(REGISTRY)},`,
      '  "name": "<<<<<<< ours",',
      `  "packages": ${packages("file:evil")},`,
      '  "name": "|||||||",',
      '  "name": "=======",',
      `  "packages": ${packages(REGISTRY)},`,
      '  "name": ">>>>>>> theirs",',
      '  "name": "h"',
      "}",
    ],
  },
];

describe("S-046 AC1 (strict): merge-conflict markers hidden from a JSON reader never make npm ci run the head", () => {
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
      writeFileSync(join(head, "package.json"), ROOT_ENTRY);
      writeFileSync(join(head, "package-lock.json"), `${c.lock.join("\n")}\n`);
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
