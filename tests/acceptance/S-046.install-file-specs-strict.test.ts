// Strict acceptance test for S-046 AC1 (ADR 0008), reviewer round 3 of pull request #179. AC1 says the
// install step runs no code of the head and fetches nothing but registry tarballs of the lockfile.
// A dependency spec that names a file of the head ("y.tgz", ".y.tgz", ".") is not a registry spec:
// npm reads that tarball's own dependencies, which the lockfile filter never sees (they may name a
// hosted git commit, whose prepare script npm runs even with --ignore-scripts). The install step must
// refuse such a head before npm installs anything. Runs offline: the tarball's own dependency is a
// local file, and the test requires that it was not installed.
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
  expect(step?.run).toBeTruthy();
  return step?.run ?? "";
}

function tarball(work: string, name: string, pkg: object): string {
  const src = join(work, `src-${name}`);
  mkdirSync(join(src, "package"), { recursive: true });
  writeFileSync(join(src, "package", "package.json"), JSON.stringify(pkg));
  const out = join(work, `${name}.tgz`);
  expect(spawnSync("tar", ["-czf", out, "-C", src, "package"]).status).toBe(0);
  return out;
}

describe("S-046 AC1 (strict): a dependency spec naming a file of the head is not a registry spec", () => {
  for (const spec of ["y.tgz", ".y.tgz", "y.tar", "."]) {
    it(`refuses the spec "${spec}" before npm installs anything`, () => {
      const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046f-")));
      dirs.push(work);
      const head = join(work, "head");
      mkdirSync(head);
      const w = tarball(work, "w", { name: "w", version: "1.0.0" });
      const x = tarball(work, "x", {
        name: "x",
        version: "1.0.0",
        dependencies: { w: `file:${w}` },
      });
      if (spec !== ".") writeFileSync(join(head, spec), readFileSync(x));
      writeFileSync(
        join(head, "package.json"),
        JSON.stringify({ name: "h", version: "1.0.0", dependencies: { x: spec } }),
      );
      const entry = (n: string) => ({
        version: "1.0.0",
        resolved: `https://registry.npmjs.org/${n}/-/${n}-1.0.0.tgz`,
        integrity: `sha512-${"A".repeat(86)}==`,
      });
      writeFileSync(
        join(head, "package-lock.json"),
        JSON.stringify({
          name: "h",
          version: "1.0.0",
          lockfileVersion: 3,
          requires: true,
          packages: {
            "": { name: "h", version: "1.0.0", dependencies: { x: spec } },
            "node_modules/x": entry("x"),
            "node_modules/w": entry("w"),
          },
        }),
      );
      const r = spawnSync("bash", ["-e", "-c", installScript()], {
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
      expect(existsSync(join(head, "node_modules", "w"))).toBe(false);
      expect(existsSync(join(head, "node_modules", "x"))).toBe(false);
      expect(r.status).not.toBe(0);
    });
  }
});
