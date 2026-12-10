// Strict acceptance test for S-046 AC1 (ADR 0008), reviewer round 2 of pull request #179. It asserts
// only what AC1 already requires: the install step runs no code of the head ("the only step that
// runs any code of the head" is the isolated one). It runs the install step's own script on a head
// whose package.json names a git dependency (a local repository with a prepare script) while the
// lockfile names only registry tarballs, and requires that no script of the dependency ran.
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
const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=a", ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });

function installScript(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<
      string,
      { steps: { name?: string; run?: string; "working-directory"?: string }[] }
    >;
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

describe("S-046 AC1 (strict): the install step runs no code of the head", () => {
  it("runs no script of a git dependency that package.json names and the lockfile does not", () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046i-")));
    dirs.push(work);
    const marker = join(work, "marker");
    const repo = join(work, "dep");
    const head = join(work, "head");
    mkdirSync(repo);
    mkdirSync(head);
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({
        name: "left-pad",
        version: "1.3.0",
        scripts: { prepare: `echo ran > ${marker}`, preinstall: `echo ran > ${marker}` },
      }),
    );
    git(repo, "init", "-q", ".");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "x");
    writeFileSync(
      join(head, "package.json"),
      JSON.stringify({
        name: "h",
        version: "1.0.0",
        dependencies: { "left-pad": `git+file://${repo}` },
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
          "": {
            name: "h",
            version: "1.0.0",
            dependencies: { "left-pad": "git+https://example.com/x.git" },
          },
          "node_modules/left-pad": {
            version: "1.3.0",
            resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz",
            integrity: `sha512-${"A".repeat(86)}==`,
          },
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
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    expect(existsSync(marker)).toBe(false);
  });
});
