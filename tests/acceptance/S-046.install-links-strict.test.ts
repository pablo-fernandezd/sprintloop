// Strict acceptance tests for S-046 AC1 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 3. They assert only what AC1 already requires: the install step outside the
// isolation runs no code of the head ("the only step that runs any code of the head" is the
// isolated one). Each runs the install step's own script, offline, on a head whose package.json
// has a `prepare` script, and requires that the script never ran.
//
// npm runs the `prepare` script of a linked package even under --ignore-scripts. A head that
// links a dependency back to itself, with a folder spec (`.`, `file:.`) or with a lockfile entry
// whose `link` is truthy but not `true` and whose `resolved` climbs back out of the registry URL,
// therefore gets its own `prepare` run as the runner's user, with sudo and the network.
//
// The first and third tests failed at a4b3bed (the filter accepted `.` and `"link": 1`) and pass
// from a1cde87 on.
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

function installScript(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: { run?: string; "working-directory"?: string }[] }>;
  };
  const job = Object.values(ci.jobs).find((j) =>
    j.steps.some((s) => (s.run ?? "").includes("isolate-locked-tests.sh")),
  );
  const step = job?.steps.find(
    (s) => s["working-directory"] === "head" && /\bnpm\s+ci\b/.test(s.run ?? ""),
  );
  expect(step?.["working-directory"]).toBe("head");
  return step?.run ?? "";
}

const SHA512 = `sha512-${"A".repeat(86)}==`;

// Runs the install step on a head whose package.json names `deps`, with a lockfile whose root
// names `x@1.0.0` and whose entry `node_modules/x` is `entry`, and says whether the head's own
// `prepare` script ran.
function headPrepareRan(deps: Record<string, string>, entry: Record<string, unknown>): boolean {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046l-")));
  dirs.push(work);
  const head = join(work, "head");
  const marker = join(work, "marker");
  mkdirSync(head);
  writeFileSync(
    join(head, "package.json"),
    JSON.stringify({
      name: "h",
      version: "1.0.0",
      dependencies: deps,
      scripts: { prepare: `echo ran > ${marker}` },
    }),
  );
  writeFileSync(
    join(head, "package-lock.json"),
    JSON.stringify({
      name: "h",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "h", version: "1.0.0", dependencies: { x: "1.0.0" } },
        "node_modules/x": entry,
      },
    }),
  );
  spawnSync("bash", ["-e", "-c", installScript()], {
    cwd: head,
    timeout: 60_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: work,
      SPL_RUNNER_BASE: ROOT,
      npm_config_cache: join(work, "cache"),
      npm_config_offline: "true",
      npm_config_update_notifier: "false",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  return existsSync(marker);
}

const registryEntry = {
  version: "1.0.0",
  resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz",
  integrity: SHA512,
};

describe("S-046 AC1 (strict): the install step runs no code of a head that links to itself", () => {
  it("runs no script of a head whose package.json names the head itself as a folder", () => {
    expect(headPrepareRan({ x: "." }, registryEntry)).toBe(false);
  });

  it("runs no script of a head whose package.json names the head itself with file:", () => {
    expect(headPrepareRan({ x: "file:." }, registryEntry)).toBe(false);
  });

  it("runs no script of a head whose lockfile links a package back to the head", () => {
    const entry = { link: 1, resolved: "https://registry.npmjs.org/../..", integrity: SHA512 };
    expect(headPrepareRan({ x: "1.0.0" }, entry)).toBe(false);
  });
});
