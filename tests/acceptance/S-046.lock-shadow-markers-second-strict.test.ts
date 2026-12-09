// Strict acceptance test for S-046 AC1 (ADR 0008), written by the second-model reviewer of pull
// request #179, round 8. It asserts only what AC1 already requires: before the isolating step, the
// install step runs no code of the head, so the lockfile npm reads must be the one the base's
// filter judged.
//
// npm 10 reads package-lock.json with parse-conflict-json: when the raw text holds a run of seven
// "<", "=" and ">" anywhere, it drops every line with a marker and merges the pieces. jq judges
// the parsed value, in which a repeated key keeps only its last value, so markers inside a
// value that a later duplicate key shadows are invisible to a filter that looks at jq's strings.
// Here npm's view of the lock holds a dependency (evil) that the jq view never has, installed from
// a folder of the head whose `prepare` script writes a file: that is the head's code running in
// the install step, outside the isolation.
//
// The test runs the install step's own script with bash -e, with `npm` replaced by a stub that
// records the lockfile text it was run on (no network, no real install). It requires that npm
// never ran on a lockfile whose raw text holds the three marker runs, and that the control (the
// same layout without markers) still gets npm.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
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

function write(file: string, text: string, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
}

const A = "https://registry.npmjs.org/a/-/a-1.0.0.tgz";
const B = "https://registry.npmjs.org/b/-/b-1.0.0.tgz";
const SHA = `sha512-${"A".repeat(86)}==`;

/** One lock layout; `markers` puts the three marker runs inside values that a later duplicate key shadows. */
function lock(markers: boolean) {
  const m = (run: string) => (markers ? run : "x");
  return `{
  "name": "x",
  "version": "1.0.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": { "name": "x", "version": "1.0.0", "dependencies": { "a": "^1.0.0" } },
    "node_modules/a": {
      "version": "1.0.0",
      "resolved": "${A}",
      "integrity": "${SHA}"
      , "license": { "m": "${m("<<<<<<< ours")}"
      , "dependencies": { "evil": "^1.0.0" }
      , "n": "${m("=======")}"
      , "o": "${m(">>>>>>> theirs")}" }
      , "license": "MIT"
    }
    , "node_modules/b": { "m": "${m("<<<<<<< ours")}"
    , "node_modules/evil": { "version": "1.0.0", "resolved": "file:evil" }
    , "o": "${m(">>>>>>> theirs")}" }
    , "node_modules/b": {
      "version": "1.0.0",
      "resolved": "${B}",
      "integrity": "${SHA}"
    }
  }
}
`;
}

/** Runs the install step with a stub npm; returns the status and whether (and on what) npm ran. */
function run(markers: boolean) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046m-")));
  dirs.push(work);
  const head = join(work, "ws", "head");
  const bin = join(work, "bin");
  const seen = join(work, "npm-saw-lock");
  write(
    join(head, "package.json"),
    JSON.stringify({ name: "x", version: "1.0.0", dependencies: { a: "^1.0.0" } }),
  );
  write(join(head, "package-lock.json"), lock(markers));
  write(join(head, "evil", "package.json"), '{"name":"evil","version":"1.0.0"}');
  write(
    join(bin, "npm"),
    `#!/bin/sh\ncp package-lock.json ${JSON.stringify(seen)}\nexit 0\n`,
    0o755,
  );
  const r = spawnSync("bash", ["-e", "-c", installStep()], {
    cwd: head,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: join(work, "home"),
      GITHUB_WORKSPACE: join(work, "ws"),
      SPL_RUNNER_BASE: ROOT,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  return { r, ran: existsSync(seen), text: existsSync(seen) ? readFileSync(seen, "utf8") : "" };
}

describe("S-046 AC1 (strict): the lockfile npm reads is the one the filter judged", () => {
  it("does not run npm on a lockfile with merge-conflict marker runs hidden in shadowed values", () => {
    const control = run(false);
    expect(control.r.status, `${control.r.stdout}\n${control.r.stderr}`).toBe(0);
    expect(control.ran).toBe(true);

    const hostile = run(true);
    // npm never reads a lockfile that holds the three marker runs: it would merge the pieces.
    const sawMarkers =
      hostile.ran &&
      /<{7}/.test(hostile.text) &&
      /={7}/.test(hostile.text) &&
      />{7}/.test(hostile.text);
    expect(sawMarkers, `${hostile.r.stdout}\n${hostile.r.stderr}`).toBe(false);
  }, 120_000);
});
