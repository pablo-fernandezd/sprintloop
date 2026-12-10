// Strict acceptance test for S-046 AC1 (ADR 0008), written by the security reviewer of pull request
// #179, round 5. It asserts only what AC1 already requires: the isolating step is the only step that
// runs any code of the head.
//
// npm ci unpacks a lock entry from `<folder name>@<resolved>`. When the folder name is one npm reads
// as a file ("x.tgz", a valid package name) or as a URL scheme ("file:", for an entry no dependency
// reaches, which npm ci still installs), npm reads that string as a path in the head. A `resolved`
// that ends in a newline still matches a regex anchored with `$`, and then that path names a folder,
// whose `prepare` script pacote runs despite --ignore-scripts. The test runs the install step's own
// script, offline, on such heads, and requires that the head's program never ran.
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

const cases = [
  {
    title: "a dependency named x.tgz whose resolved URL ends in a newline",
    key: "node_modules/x.tgz",
    deps: { "x.tgz": "1.0.0" },
    resolved: "https://registry.npmjs.org/x.tgz/-/x.tgz-1.0.0.tgz\n",
    folder: ["x.tgz@https:", "registry.npmjs.org", "x.tgz", "-", "x.tgz-1.0.0.tgz\n"],
  },
  {
    title: 'a lock entry no dependency reaches, in a folder named "file:"',
    key: "node_modules/file:",
    deps: {},
    resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz\n",
    folder: ["@https:", "registry.npmjs.org", "x", "-", "x-1.0.0.tgz\n"],
  },
];

describe("S-046 AC1 (strict): a lock entry's folder name and resolved URL never make npm ci run the head", () => {
  for (const c of cases) {
    it(`runs no prepare script of the head for ${c.title}`, () => {
      const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046n-")));
      dirs.push(work);
      const head = join(work, "head");
      const marker = join(work, "ran");
      const folder = join(head, ...c.folder);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "package.json"),
        JSON.stringify({
          name: "x",
          version: "1.0.0",
          scripts: { prepare: `echo ran > '${marker}'` },
        }),
      );
      const root = { name: "h", version: "1.0.0", dependencies: c.deps };
      writeFileSync(join(head, "package.json"), JSON.stringify(root));
      writeFileSync(
        join(head, "package-lock.json"),
        JSON.stringify({
          name: "h",
          version: "1.0.0",
          lockfileVersion: 3,
          requires: true,
          packages: {
            "": root,
            [c.key]: {
              version: "1.0.0",
              resolved: c.resolved,
              integrity: `sha512-${"A".repeat(86)}==`,
            },
          },
        }),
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
