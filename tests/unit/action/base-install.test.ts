import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

// S-062: the three steps that install the base (spl-locked-tests' runner file, the action's build
// of spl, spl-security's build of spl), run with an npm that only logs and lays out the tree that
// `install` describes, so that each step's checks before and after the install can be seen.
const ROOT = resolve(".");
const SHA = `sha512-${"A".repeat(86)}==`;
const PKG = JSON.stringify({ name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } });
const LOCK = JSON.stringify({
  name: "h",
  version: "1.0.0",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": { name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } },
    "node_modules/a": {
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz",
      integrity: SHA,
    },
  },
});

interface Step {
  run?: string;
  uses?: string;
  "working-directory"?: string;
}
interface Job {
  steps: Step[];
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-base-install-")));
  dirs.push(dir);
  return dir;
}
function write(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const action = parse(readFileSync(join(ROOT, "action/action.yml"), "utf8")) as { runs: Job };
const one = (steps: Step[], pick: (s: Step) => boolean): Step => {
  const found = steps.filter((s) => /\bnpm\s+ci\b/.test(s.run ?? "") && pick(s));
  expect(found).toHaveLength(1);
  return found[0] as Step;
};
const lockedJob = Object.values(ci.jobs).find((j) =>
  j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
) as Job;

/** A package folder and its .bin link, as `npm ci` lays them out: [folder, bin field, links]. */
type Tree = { packages: Record<string, unknown>; links: Record<string, string> };
const OWN: Tree = {
  packages: {
    vitest: { name: "vitest", bin: { vitest: "vitest.mjs" } },
    typescript: { name: "typescript", bin: { tsc: "bin/tsc", tsserver: "bin/tsserver" } },
    "@s/tool": { name: "@s/tool", bin: "cli.js" },
    plain: { name: "plain" },
  },
  links: {
    vitest: "../vitest/vitest.mjs",
    tsc: "../typescript/bin/tsc",
    tsserver: "../typescript/bin/tsserver",
    tool: "../@s/tool/cli.js",
  },
};

/** An npm that logs and, on `ci`, lays out `tree` under node_modules. */
function npmStub(bin: string, log: string, tree: Tree | null) {
  const lines = ["#!/bin/sh", `printf '%s\\n' "npm $*" >> '${log}'`, '[ "$1" = ci ] || exit 0'];
  if (tree !== null) {
    for (const [folder, manifest] of Object.entries(tree.packages)) {
      const json = JSON.stringify(manifest).replaceAll("'", "");
      lines.push(
        `mkdir -p 'node_modules/${folder}' && printf '%s' '${json}' > 'node_modules/${folder}/package.json'`,
      );
      lines.push(`: > 'node_modules/${folder}/index.js'`);
      const bins = (manifest as { bin?: unknown }).bin;
      const files =
        typeof bins === "string" ? [bins] : Object.values((bins ?? {}) as Record<string, string>);
      for (const f of files) {
        lines.push(
          `mkdir -p "$(dirname 'node_modules/${folder}/${f}')" && : > 'node_modules/${folder}/${f}'`,
        );
      }
    }
    lines.push("mkdir -p node_modules/.bin");
    for (const [name, target] of Object.entries(tree.links)) {
      lines.push(`ln -s '${target}' 'node_modules/.bin/${name}'`);
    }
  }
  write(bin, { npm: `${lines.join("\n")}\n` });
  spawnSync("chmod", ["+x", join(bin, "npm")]);
}

interface Options {
  tree?: Tree | null;
  files?: Record<string, string>;
  /** Links in the base, in place of its own file: name → target. */
  links?: Record<string, string>;
}

function base(dir: string, { files = {}, links = {} }: Options) {
  write(dir, {
    "package.json": PKG,
    "package-lock.json": LOCK,
    ".github/workflows/ci.yml": "# runs action/registry-only.jq\n",
    "src/security/x.ts": "export {};\n",
    ...files,
  });
  cpSync(join(ROOT, "action/registry-only.jq"), join(dir, "action/registry-only.jq"));
  for (const [name, target] of Object.entries(links)) {
    rmSync(join(dir, name), { force: true });
    symlinkSync(target, join(dir, name));
  }
}

function run(step: Step, cwd: string, env: Record<string, string>, tree: Tree | null) {
  const bin = temp();
  const log = join(bin, "npm.log");
  npmStub(bin, log, tree);
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run ?? ""], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: bin,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...env,
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status: r.status, calls, out: `${r.stdout}${r.stderr}` };
}

const steps: Record<string, (o: Options) => ReturnType<typeof run>> = {
  "spl-locked-tests' install of the base's runner": ({ tree = OWN, ...rest }) => {
    const ws = temp();
    base(join(ws, "base"), rest);
    const step = one(lockedJob.steps, (s) => /(^|\/)base$/.test(s["working-directory"] ?? ""));
    return run(step, join(ws, "base"), {}, tree);
  },
  "the action's build of spl": ({ tree = OWN, ...rest }) => {
    const ws = temp();
    base(join(ws, "base"), rest);
    return run(
      one(action.runs.steps, () => true),
      ws,
      {
        SPL_SOURCE: join(ws, "base"),
        RUNNER_TEMP: temp(),
        GITHUB_ACTION_PATH: join(ROOT, "action"),
      },
      tree,
    );
  },
  "spl-security's build of spl": ({ tree = OWN, ...rest }) => {
    const ws = temp();
    base(join(ws, "base"), rest);
    write(join(ws, "head"), { "package.json": PKG });
    const runnerTemp = temp();
    const job = ci.jobs.security as Job;
    return run(
      one(job.steps, () => true),
      ws,
      { RUNNER_TEMP: runnerTemp, GITHUB_ENV: join(runnerTemp, "env") },
      tree,
    );
  },
};

const withLink = (name: string, target: string, extra: Record<string, unknown> = {}): Tree => ({
  packages: { ...OWN.packages, ...extra },
  links: { ...OWN.links, [name]: target },
});

for (const [name, runStep] of Object.entries(steps)) {
  describe(`${name} (S-062)`, () => {
    it("installs from the registry only, and accepts tools that belong to their packages", () => {
      const r = runStep({});
      expect(r.status, r.out).toBe(0);
      const ci = r.calls.find((c) => c.startsWith("npm ci "));
      expect(ci).toMatch(/ --ignore-scripts\b/);
      expect(ci).toMatch(/ --registry=https:\/\/registry\.npmjs\.org\/ /);
      expect(ci).toMatch(/ --replace-registry-host=never\b/);
    });

    it("accepts a base whose install made no node_modules", () => {
      expect(runStep({ tree: null }).status).toBe(0);
    });

    for (const [what, files] of Object.entries({
      "npm-shrinkwrap.json": { "npm-shrinkwrap.json": LOCK },
      ".npmrc": { ".npmrc": "registry=https://registry.example.invalid/\n" },
      "a conflict marker in package-lock.json": {
        "package-lock.json": LOCK.replace('"h"', '"h<<<<<<<"'),
      },
      "a conflict marker in package.json": { "package.json": PKG.replace('"h"', '"=======h"') },
    })) {
      it(`fails before npm when the base has ${what}`, () => {
        const r = runStep({ files });
        expect(r.status, r.out).not.toBe(0);
        expect(r.calls).toEqual([]);
        expect(r.out).toMatch(/::error\b/);
      });
    }

    it("fails before npm when a repeated key hides a conflict marker from the filter (S-066)", () => {
      const files = { "package-lock.json": LOCK.replace("{", '{"name":"|||||||",') };
      const r = runStep({ files });
      expect(r.status, r.out).not.toBe(0);
      expect(r.calls).toEqual([]);
      expect(r.out).toMatch(/::error\b[^\n]*merge-conflict marker/);
    });

    // Each target holds what the step accepts, or nothing for .npmrc: only the link is refused.
    for (const [link, files] of Object.entries({
      "package.json": { "copy.json": PKG },
      "package-lock.json": { "copy.json": LOCK },
      ".npmrc": {},
    })) {
      it(`fails before npm when the base's ${link} is a link (S-066)`, () => {
        const r = runStep({ files, links: { [link]: "copy.json" } });
        expect(r.status, r.out).not.toBe(0);
        expect(r.calls).toEqual([]);
        expect(r.out).toMatch(/::error\b[^\n]*linked/);
      });
    }

    const refused: Record<string, Tree> = {
      "a tool linked into another package": withLink("vitest", "../plain/index.js"),
      "a tool linked outside node_modules": withLink("vitest", "../../outside.js"),
      "a tool no package declares": withLink("extra", "../plain/index.js"),
      "a tool two packages declare": withLink("vitest", "../vitest/vitest.mjs", {
        other: { name: "other", bin: { vitest: "x.js" } },
      }),
      "a tool another package declares in the folder of its own name": withLink(
        "vitest",
        "../other/x.js",
        {
          other: { name: "other", bin: { vitest: "x.js" } },
          vitest: { name: "vitest" },
        },
      ),
      "a tool its package declares outside its own folder": withLink("thing", "../plain/index.js", {
        other: { name: "other", bin: { thing: "../plain/index.js" } },
      }),
      "a tool that is not the file its package declares": withLink(
        "tsserver",
        "../typescript/bin/tsc",
      ),
    };
    for (const [what, tree] of Object.entries(refused)) {
      it(`fails after npm, naming the tool, for ${what}`, () => {
        const r = runStep({ tree });
        expect(r.status, r.out).not.toBe(0);
        expect(r.out).toMatch(/::error\b[^\n]*\.bin\//);
      });
    }
  });
}

describe("the builds of spl (S-062)", () => {
  for (const name of ["the action's build of spl", "spl-security's build of spl"]) {
    it(`${name} refuses a tsc that typescript does not ship`, () => {
      const tree: Tree = {
        packages: {
          ...OWN.packages,
          typescript: { name: "typescript", bin: { tsserver: "bin/tsserver" } },
          other: { name: "other", bin: { tsc: "x.js" } },
        },
        links: { ...OWN.links, tsc: "../other/x.js" },
      };
      const r = (steps[name] as (o: Options) => ReturnType<typeof run>)({ tree });
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toMatch(/::error\b[^\n]*\.bin\/tsc/);
    });
  }
});
