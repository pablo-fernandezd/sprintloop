// Acceptance tests for S-059: the agent's image carries a git that the oracle hook accepts (2.41 or
// later), and its build fails when it does not. Nothing builds an image here: AC1 reads the
// Dockerfile, AC2 runs the build's check script with a stub `git` that is the only one on PATH,
// and AC3 reads docs/bench/container.md. As root, the script runs as uid 1001.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CONTAINER = resolve("bench/container");
const SCRIPT = join(CONTAINER, "check-git.sh");
const ROOT = process.getuid?.() === 0;
// Absolute: the script runs with a PATH that holds only the stub and a few tools.
const AS_1001 = [
  "/usr/bin/setpriv",
  "--reuid=1001",
  "--regid=1001",
  "--clear-groups",
  "--inh-caps=-all",
];
// The bookworm base that S-030 pinned and the tini version of bookworm, which S-059 replaces.
const OLD_DIGEST = "sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e";
const OLD_TINI = "0.19.0-1";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s059-")));
chmodSync(scratch, 0o755);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const read = (p: string) => readFileSync(resolve(p), "utf8");

// Instructions with their continuation lines joined, comments and blank lines dropped.
const instructions = () =>
  read("bench/container/Dockerfile")
    .replace(/\\\r?\n/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
const word = (l: string) => l.split(/\s+/)[0]?.toUpperCase();
const of = (w: string) =>
  instructions()
    .filter((l) => word(l) === w)
    .map((l) => l.slice(w.length).trim());
const indexOf = (pred: (l: string) => boolean) => instructions().findIndex(pred);

// ---------------------------------------------------------------------------------------------

describe("S-059 AC1: a Node 22 base on a Debian release with git 2.41 or later, pinned", () => {
  it("has one FROM: Node 22 on trixie (git 2.47), pinned by a digest that is not bookworm's", () => {
    const from = of("FROM");
    expect(from).toHaveLength(1);
    const base = from[0] as string;
    expect(base).toMatch(/^node:22(\.\d+){0,2}-trixie@sha256:[0-9a-f]{64}$/);
    expect(base).not.toContain(OLD_DIGEST);
  });

  it("names no older Debian release, and no slim variant without git, in any instruction", () => {
    const all = instructions().join("\n");
    for (const old of ["bookworm", "bullseye", "buster", "stretch", "slim", "alpine"]) {
      expect(all).not.toContain(old);
    }
  });

  it("pins every apt-get package to an exact version, tini included, not bookworm's", () => {
    const run = of("RUN").join("\n");
    // Every install, whatever the tool, is apt-get install: no apt, aptitude, dpkg -i or upgrade.
    expect(run).not.toMatch(/\bapt\s+(install|upgrade|full-upgrade)\b/);
    expect(run).not.toMatch(/\baptitude\b|\bdpkg\s+-i\b|\bapt-get\s+(upgrade|dist-upgrade)\b/);
    const installs = [...run.matchAll(/\bapt-get\s+install\s+([^&;|\n]*)/g)].map((m) =>
      (m[1] as string).trim().split(/\s+/),
    );
    expect(installs.length).toBeGreaterThan(0);
    const packages = installs.flat().filter((w) => !w.startsWith("-"));
    expect(packages.length).toBeGreaterThan(0);
    for (const p of packages) {
      expect(p).toMatch(/^[a-z0-9][a-z0-9+.-]*=[0-9][A-Za-z0-9.+~:-]*$/);
      expect(p).not.toMatch(/[*?]/);
    }
    // No release switch (backports) and no option that installs another version than the one named.
    for (const opts of installs.flat().filter((w) => w.startsWith("-"))) {
      expect(opts).not.toMatch(/^(-t|--target-release|--default-release)/);
    }
    const tini = packages.filter((p) => p.startsWith("tini="));
    expect(tini).toHaveLength(1);
    expect(tini[0]).not.toBe(`tini=${OLD_TINI}`);
  });

  it("keeps the rest of S-030's image: tini as PID 1, the user node last, the build checks", () => {
    expect(of("ENTRYPOINT")).toEqual(['["/usr/bin/tini", "--"]']);
    expect(of("USER")).toEqual(["node"]);
    expect(word(instructions().at(-2) as string)).toBe("USER");
    const run = of("RUN").join("\n");
    expect(run).toContain("test -x /usr/bin/tini");
    expect(run).toContain("test ! -e /etc/claude-code");
  });
});

describe("S-059 AC2: the Dockerfile runs bench/container's git check before USER node", () => {
  it("runs check-git.sh, bind-mounted for its step only, after FROM and before USER", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    const steps = of("RUN").filter((r) => r.includes("check-git.sh"));
    expect(steps).toHaveLength(1);
    const step = steps[0] as string;
    const mount = /^--mount=type=bind,source=check-git\.sh,target=(\/[\w./-]+)\s+(.+)$/.exec(step);
    expect(mount, step).not.toBeNull();
    const [, target, command] = mount as RegExpExecArray;
    expect((command as string).trim()).toBe(`sh ${target}`);
    // Not copied into the image (S-030's rule: the tarball is the only file copied in).
    expect(of("COPY").join("\n")).not.toContain("check-git");
    const at = indexOf((l) => word(l) === "RUN" && l.includes("check-git.sh"));
    expect(at).toBeGreaterThan(indexOf((l) => word(l) === "FROM"));
    expect(at).toBeLessThan(indexOf((l) => word(l) === "USER"));
    // The check comes before any step that installs or changes packages: git is the base's.
    const firstInstall = indexOf((l) => /\b(apt-get|npm)\b/.test(l));
    expect(at).toBeLessThan(firstInstall);
  });
});

// ---------------------------------------------------------------------------------------------

let n = 0;
/** Runs the check with a stub `git` as the only git on PATH; the stub prints `out`, exits `code`. */
function check(out: string | undefined, code = 0) {
  n += 1;
  const dir = join(scratch, `case-${n}`);
  const bin = join(dir, "bin");
  const tools = join(dir, "tools");
  mkdirSync(bin, { recursive: true });
  mkdirSync(tools, { recursive: true });
  // Only the tools a POSIX script may need besides its shell builtins; never a git.
  for (const t of ["sed", "grep", "awk", "cut", "tr", "head", "cat", "expr"]) {
    for (const d of ["/usr/bin", "/bin"]) {
      if (existsSync(join(d, t))) {
        symlinkSync(join(d, t), join(tools, t));
        break;
      }
    }
  }
  const calls = join(dir, "calls.txt");
  writeFileSync(calls, "");
  chmodSync(calls, 0o666);
  if (out !== undefined) {
    const body = [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> '${calls}'`,
      `printf '%s\\n' '${out}'`,
      `exit ${code}`,
      "",
    ].join("\n");
    writeFileSync(join(bin, "git"), body);
    chmodSync(join(bin, "git"), 0o755);
  }
  chmodSync(dir, 0o755);
  const argv = [...(ROOT ? AS_1001 : []), "/bin/sh", SCRIPT];
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${bin}:${tools}`, HOME: dir, LANG: "C" },
    timeout: 20_000,
  });
  return {
    status: r.status,
    out: `${r.stdout}${r.stderr}`,
    calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
  };
}

describe("S-059 AC2: the check fails below 2.41, naming the version and 2.41", () => {
  for (const v of ["2.39.5", "2.40.0", "2.40.0.windows.1", "2.9.5", "1.99.0", "2.4.41"]) {
    it(`fails on git version ${v}`, () => {
      const r = check(`git version ${v}`);
      expect(r.status, r.out).not.toBe(0);
      expect(r.status).not.toBeNull();
      expect(r.out).toContain(v);
      expect(r.out).toContain("2.41");
      expect(r.calls).toEqual(["version"]);
    });
  }
});

describe("S-059 AC2: the check passes at 2.41.0 and later", () => {
  for (const v of ["2.41.0", "2.47.3", "2.100.0", "3.0.0", "2.41.0.windows.2"]) {
    it(`passes on git version ${v}`, () => {
      const r = check(`git version ${v}`);
      expect(r.status, r.out).toBe(0);
      expect(r.calls).toEqual(["version"]);
    });
  }
});

describe("S-059 AC2: the check fails closed on anything it cannot read", () => {
  const cases: [string, string | undefined, number][] = [
    ["no git on PATH", undefined, 0],
    ["git version exits non-zero with a new version", "git version 2.47.3", 1],
    ["output without the git version prefix", "version 2.47.3", 0],
    ["a prefix other than git", "hub version 2.47.3", 0],
    ["no minor", "git version 2", 0],
    ["words for numbers", "git version two.fifty", 0],
    ["empty output", "", 0],
    ["text before the prefix", "warning: git version 2.47.3", 0],
  ];
  for (const [name, out, code] of cases) {
    it(`fails on ${name}`, () => {
      const r = check(out, code);
      expect(r.status, r.out).not.toBe(0);
      expect(r.status).not.toBeNull();
      expect(r.out).toContain("2.41");
    });
  }
});

// ---------------------------------------------------------------------------------------------

describe("S-059 AC3: container.md states the git floor, why, and the base it names", () => {
  const doc = () => read("docs/bench/container.md");
  const paragraphs = () => doc().split(/\n\s*\n/);

  it("has a paragraph that gives 2.41 and why: S-047's hook in progress, run and check-reference", () => {
    const floor = paragraphs().filter((p) => p.includes("2.41"));
    expect(floor.length).toBeGreaterThan(0);
    const why = floor.find(
      (p) =>
        p.includes("S-047") &&
        /in progress|in_progress/.test(p) &&
        p.includes("--attr-source") &&
        p.includes("spl bench run") &&
        p.includes("check-reference") &&
        /`?full`?/.test(p),
    );
    expect(why, floor.join("\n---\n")).toBeDefined();
  });

  it("names the Dockerfile's base, digest and tini version, and the check script", () => {
    const text = doc();
    const from = of("FROM")[0] as string;
    const [tag, digest] = from.split("@") as [string, string];
    expect(text).toContain(tag);
    expect(text).toContain(digest);
    const tini = /\btini=(\S+)/.exec(of("RUN").join("\n"))?.[1] as string;
    expect(tini).toBeDefined();
    expect(text).toContain(tini);
    expect(text).toContain("check-git.sh");
  });

  it("records the move from bookworm as a change of the instrument", () => {
    const record = paragraphs().find((p) => p.includes("bookworm") && p.includes("trixie"));
    expect(record).toBeDefined();
    expect(record).toMatch(/instrument/);
    expect(record).toContain(OLD_DIGEST);
  });
});
