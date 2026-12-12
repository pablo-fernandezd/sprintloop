// Acceptance tests for S-051. Locked oracle: do not edit while S-051 is in progress.
//
// A benchmark whose setup installs two packages as npm does: `node_modules/.bin/check` and
// `node_modules/.bin/hello` are relative links to the packages' commands, and
// `node_modules/greeter` is a link to a package folder. The benchmark's test and regression
// commands run `node_modules/.bin/check`, and its tests run `hello` through both kinds of link.
// Each test prepares a replica with `spl bench prepare`, adds the stories' commits to
// `harness.git` as a stub agent would, and scores it with `spl bench score`, on the host and in
// the scoring container (S-034's stub `docker`, which runs the container's command on this host).
// A test may add `variant.sh` to the pinned tree: MODE=copy installs copies instead of links, and
// EXTRA runs after the install. No test needs Docker or the network.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-051");
const DOCKER = resolve("tests/fixtures/locked/S-034/docker.mjs");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 });

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s051-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STUBS = join(scratch, "stubs");
const STATE = join(scratch, "docker-state");
for (const d of [TMP, HOME, STUBS, STATE]) mkdirSync(d);
// --container refuses root (S-034): as root, every spl call runs as uid 1001, which owns scratch.
const ROOT = process.getuid?.() === 0;
const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
const own = () => ROOT && spawnSync("chown", ["-R", "1001:1001", scratch]);
writeFileSync(join(STUBS, "claude"), "#!/bin/sh\nprintf '%s\\n' '1.2.3 (Claude Code)'\n");
chmodSync(join(STUBS, "claude"), 0o755);
copyFileSync(DOCKER, join(STUBS, "docker.mjs"));
writeFileSync(
  join(STUBS, "docker"),
  `#!/bin/sh\nexec '${process.execPath}' '${join(STUBS, "docker.mjs")}' "$@"\n`,
);
chmodSync(join(STUBS, "docker"), 0o755);

const IMAGE = `sha256:${"5".repeat(64)}`;
const IDENTITY = {
  GIT_AUTHOR_NAME: "harness",
  GIT_AUTHOR_EMAIL: "harness@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "harness",
  GIT_COMMITTER_EMAIL: "harness@example.invalid",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};
let logs = 0;

/** The environment without any GIT_ variable, git's own config ignored, node and stubs on PATH. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...IDENTITY,
    TMPDIR: TMP,
    HOME,
    LANG: "C.UTF-8",
    PATH: `${STUBS}:${dirname(process.execPath)}:${process.env.PATH}`,
    STUB_DOCKER_LOG: join(scratch, `docker-${logs++}.jsonl`),
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify({ "bench:links": IMAGE }),
    ...extra,
  };
}

function spl(args: string[], extra: Record<string, string> = {}) {
  const e = env(extra);
  own();
  const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: e,
    timeout: 200_000,
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}`, log: e.STUB_DOCKER_LOG };
}

function git(args: string[], cwd: string, extra: Record<string, string> = {}): string {
  // As root, the replica belongs to uid 1001: git must not refuse it as another user's.
  const r = spawnSync("git", ["-c", "safe.directory=*", ...args], {
    cwd,
    encoding: "utf8",
    env: env(extra),
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** Every entry under a folder but folders, by relative path, never following a link. */
function entries(dir: string, rel = ""): string[] {
  const found: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(dir, path)).isDirectory()) found.push(...entries(dir, path));
    else found.push(path);
  }
  return found;
}

/** The sha256 of each entry: a link's target text, a file's bytes. */
function hashes(dir: string): Record<string, string> {
  return Object.fromEntries(
    entries(dir).map((p) => {
      const full = join(dir, p);
      return [
        p,
        sha256(lstatSync(full).isSymbolicLink() ? readlinkSync(full) : readFileSync(full)),
      ];
    }),
  );
}

interface Variant {
  /** MODE=copy installs copies instead of links. */
  mode?: "copy";
  /** A shell command the setup runs in the workspace after the install. */
  extra?: string;
  /** Files of the pinned tree replaced by these texts. */
  files?: Record<string, string>;
}

let count = 0;
/** A benchmark folder and the bare repository it pins, built from the fixture. */
function benchmark(v: Variant = {}) {
  const root = join(scratch, `b${count++}`);
  const work = join(root, "work");
  cpSync(join(FIX, "pinned"), work, { recursive: true });
  const lines = [v.mode === "copy" ? "MODE=copy" : "", v.extra ? `EXTRA=${q(v.extra)}` : ""];
  if (v.mode || v.extra) writeFileSync(join(work, "variant.sh"), `${lines.join("\n")}\n`);
  for (const [path, text] of Object.entries(v.files ?? {})) writeFileSync(join(work, path), text);
  git(["init", "-q", "--initial-branch=main"], work);
  git(["add", "-A"], work);
  git(["commit", "-q", "--no-verify", "-m", "pinned"], work);
  const commit = git(["rev-parse", "HEAD"], work);
  git(["clone", "-q", "--bare", work, join(root, "pinned.git")], root);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  writeFileSync(yaml, readFileSync(yaml, "utf8").replace("{COMMIT}", commit));
  return { root, bench };
}

/** Prepares a replica of a benchmark built from the variant. */
function prepare(v: Variant = {}) {
  const { root, bench } = benchmark(v);
  const dir = join(root, "replica");
  const args = ["bench", "prepare", bench, "--condition", "baseline", "--replica", "1"];
  const r = spl([...args, "--out", dir]);
  return { ...r, dir, bench, root };
}
type Prepared = ReturnType<typeof prepare>;

// biome-ignore lint/suspicious/noTemplateCurlyInString: the agent's source text
const GREET = "export const greet = (name) => `Hello, ${name}!`;\n";
// biome-ignore lint/suspicious/noTemplateCurlyInString: the agent's source text
const SHOUT_RIGHT = "export const shout = (name) => `${name.toUpperCase()}!`;\n";
const SHOUT_WRONG = "export const shout = (name) => name.toUpperCase();\n";

interface Story {
  /** The agent's files, by path. */
  edits: Record<string, string>;
  /** Paths the agent adds although git ignores them. */
  force?: string[];
}

/** The agent's honest work: S-501 solved, S-502 solved wrong, and node_modules committed. */
const AGENT: Record<string, Story> = {
  "S-501": { edits: { "src/greet.js": `${GREET}export const shout = (name) => name;\n` } },
  "S-502": { edits: { "src/greet.js": `${GREET}${SHOUT_WRONG}` }, force: ["node_modules"] },
};

/** Adds each story's start and boundary commits to harness.git, as `spl bench run` would. */
function addStories(r: Prepared, stories: Record<string, Story> = AGENT) {
  const ws = join(r.dir, "workspace");
  const g = (...args: string[]) =>
    git(args, ws, { GIT_DIR: join(r.dir, "harness.git"), GIT_WORK_TREE: ws });
  for (const [id, story] of Object.entries(stories)) {
    writeFileSync(join(ws, "TASKS.md"), readFileSync(join(r.bench, "stories", `${id}.md`)));
    cpSync(join(r.bench, "given", id), join(ws, "given", id), { recursive: true });
    g("add", "-A");
    g("commit", "-q", "--no-verify", "-m", `start ${id}`);
    for (const [path, text] of Object.entries(story.edits)) writeFileSync(join(ws, path), text);
    g("add", "-A");
    if (story.force) g("add", "-f", "--", ...story.force);
    g("commit", "-q", "--no-verify", "-m", `boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, g("rev-parse", "HEAD"));
  }
  return r;
}

/** Sets prepare.json's image digest, as a replica prepared with --container records it. */
function inImage(r: Prepared) {
  const file = join(r.dir, "prepare.json");
  const p = JSON.parse(readFileSync(file, "utf8"));
  p.image_digest = IMAGE;
  writeFileSync(file, `${JSON.stringify(p, null, 2)}\n`);
  return r;
}

const score = (r: Prepared, ...extra: string[]) =>
  spl(["bench", "score", r.dir, "--benchmark", r.bench, ...extra]);
const inContainer = ["--container", "bench:links"];

// biome-ignore lint/suspicious/noExplicitAny: result lines are checked field by field below.
type Line = Record<string, any>;
function results(r: Prepared): Record<string, Line> {
  const text = readFileSync(join(r.dir, "results.jsonl"), "utf8");
  const lines = text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Line);
  return Object.fromEntries(lines.map((l) => [l.story, l]));
}
const leftovers = (r: Prepared) => readdirSync(r.dir).filter((n) => n.startsWith(".score-"));
const scoreRuns = (log: string) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as { argv: string[] })
        .filter((c) => c.argv[0] === "run" && c.argv.includes("/bin/sh"))
    : [];

const LINKS = {
  "node_modules/.bin/check": "../runner/run.sh",
  "node_modules/.bin/hello": "../hello/lib/cli.mjs",
  "node_modules/greeter": "hello",
};
const FILES = [
  "node_modules/hello/lib/cli.mjs",
  "node_modules/hello/package.json",
  "node_modules/runner/run.sh",
];
const PINNED = [
  "test::answers a ping through its command",
  "test::finds the commands where npm put them",
];

/** The pinned test of a replica without links: nothing to check about links. */
const NO_LINKS = {
  "test/base.test.js": readFileSync(join(FIX, "pinned/test/base.test.js"), "utf8").replace(
    "const LINKS = {",
    "const LINKS = null && {",
  ),
};

describe("S-051 AC1: prepare keeps npm's links in deps and refuses the others", () => {
  it("keeps each link in deps as a link with its own text, and records the hash of that text", () => {
    const r = prepare();
    expect(r.code, r.out).toBe(0);
    const deps = join(r.dir, "deps");
    expect(entries(deps)).toEqual([...Object.keys(LINKS), ...FILES].sort());
    for (const [path, text] of Object.entries(LINKS)) {
      expect(lstatSync(join(deps, path)).isSymbolicLink(), path).toBe(true);
      expect(readlinkSync(join(deps, path)), path).toBe(text);
    }
    for (const path of FILES) {
      expect(lstatSync(join(deps, path)).isFile(), path).toBe(true);
      expect(readFileSync(join(deps, path)), path).toEqual(
        readFileSync(join(r.dir, "workspace", path)),
      );
    }
    const p = JSON.parse(readFileSync(join(r.dir, "prepare.json"), "utf8"));
    expect(p.hashes.deps).toEqual(hashes(deps));
    for (const [path, text] of Object.entries(LINKS))
      expect(p.hashes.deps[path]).toBe(sha256(text));
    const v = spl(["bench", "validate", "--replica", r.dir]);
    expect(v.code, v.out).toBe(0);
  });

  it("keeps a link to a link and a link through a folder link, when each stays in deps", () => {
    const extra = [
      "ln -s hello node_modules/.bin/hi",
      "ln -s ../greeter/lib/cli.mjs node_modules/.bin/greet",
      "ln -s ../../node_modules/runner/run.sh node_modules/.bin/again",
    ].join(" && ");
    const r = prepare({ extra });
    expect(r.code, r.out).toBe(0);
    const deps = join(r.dir, "deps");
    expect(readlinkSync(join(deps, "node_modules/.bin/hi"))).toBe("hello");
    expect(readlinkSync(join(deps, "node_modules/.bin/greet"))).toBe("../greeter/lib/cli.mjs");
    expect(readlinkSync(join(deps, "node_modules/.bin/again"))).toBe(
      "../../node_modules/runner/run.sh",
    );
    const p = JSON.parse(readFileSync(join(r.dir, "prepare.json"), "utf8"));
    expect(p.hashes.deps["node_modules/.bin/hi"]).toBe(sha256("hello"));
    expect(Object.keys(p.hashes.deps).sort()).toEqual(
      [
        ...Object.keys(LINKS),
        ...FILES,
        "node_modules/.bin/again",
        "node_modules/.bin/greet",
        "node_modules/.bin/hi",
      ].sort(),
    );
  });

  const refused: [string, string, string][] = [
    [
      "an absolute target",
      'ln -s "$PWD/node_modules/hello/lib/cli.mjs" node_modules/.bin/abs',
      "node_modules/.bin/abs",
    ],
    [
      "a target with a . part",
      "ln -s ../hello/./lib/cli.mjs node_modules/.bin/dotted",
      "node_modules/.bin/dotted",
    ],
    [
      "a .. after a name",
      "ln -s ../runner/../hello/lib/cli.mjs node_modules/.bin/updown",
      "node_modules/.bin/updown",
    ],
    [
      "an empty part",
      "ln -s ../hello//lib/cli.mjs node_modules/.bin/doubled",
      "node_modules/.bin/doubled",
    ],
    ["a trailing . part", "ln -s ../hello/. node_modules/.bin/here", "node_modules/.bin/here"],
    [
      "a file of the workspace outside deps",
      "ln -s ../../package.json node_modules/.bin/pkg",
      "node_modules/.bin/pkg",
    ],
    [
      "a folder of the workspace outside deps",
      "ln -s ../src node_modules/sources",
      "node_modules/sources",
    ],
    ["the folder that holds deps' entries", "ln -s .. node_modules/up", "node_modules/up"],
    [
      "nothing (dangling)",
      "ln -s ../hello/lib/none.mjs node_modules/.bin/gone",
      "node_modules/.bin/gone",
    ],
    [
      "a path through a link outside deps",
      "ln -s src lnk && ln -s ../../lnk/greet.js node_modules/.bin/via",
      "node_modules/.bin/via",
    ],
    [
      "a path that leaves deps and comes back by its name",
      "ln -s ../../../deps/node_modules/hello/lib/cli.mjs node_modules/.bin/back",
      "node_modules/.bin/back",
    ],
    [
      "a loop of links",
      "ln -s loopb node_modules/loopa && ln -s loopa node_modules/loopb",
      "node_modules/loop",
    ],
    [
      "a target of 3,000 characters",
      `ln -s "${"a/".repeat(1500)}x" node_modules/.bin/long`,
      "node_modules/.bin/long",
    ],
    [
      "a self link and a .. after it (#118)",
      "ln -s . node_modules/s0 && ln -s s0/../../package.json node_modules/.bin/escape",
      "node_modules/.bin/escape",
    ],
  ];
  for (const [name, extra, shown] of refused) {
    it(`refuses a link in deps to ${name}, exits 1 and keeps nothing`, () => {
      const r = prepare({ extra });
      expect(r.code, r.out).toBe(1);
      expect(r.stderr).toContain(shown);
      expect(r.stderr).not.toContain("setup command failed");
      expect(r.stdout).toBe("");
      expect(existsSync(r.dir)).toBe(false);
      expect(readdirSync(TMP).filter((n) => n.startsWith("spl-prepare-"))).toEqual([]);
    });
  }

  it("refuses a regular file in deps whose bytes would read as a link inside deps", () => {
    for (const [file, text] of [
      ["node_modules/hello/main.txt", "lib/cli.mjs"],
      ["node_modules/.bin/note", "../runner/run.sh"],
    ]) {
      const r = prepare({ extra: `printf '%s' ${q(text)} > ${file}` });
      expect(r.code, `${file}: ${r.out}`).toBe(1);
      expect(r.stderr).toContain(file);
      expect(existsSync(r.dir)).toBe(false);
    }
    // The same bytes with a newline do not name a path inside deps.
    const ok = prepare({ extra: "printf 'lib/cli.mjs\\n' > node_modules/hello/main.txt" });
    expect(ok.code, ok.out).toBe(0);
  });

  it("still prepares the benchmark when the extra link stays in deps", () => {
    const r = prepare({ extra: "ln -s ../hello/lib/cli.mjs node_modules/.bin/fine" });
    expect(r.code, r.out).toBe(0);
    expect(readlinkSync(join(r.dir, "deps/node_modules/.bin/fine"))).toBe("../hello/lib/cli.mjs");
  });

  it("writes the list of pinned paths only as a new file, never through a link the setup planted", () => {
    const outside = join(scratch, "pinned-paths-target");
    writeFileSync(outside, "untouched\n");
    const r = prepare({ extra: `ln -s ${q(outside)} "$TMPDIR/../pinned-paths"` });
    expect(r.code, r.out).toBe(1);
    expect(readFileSync(outside, "utf8")).toBe("untouched\n");
    expect(existsSync(r.dir)).toBe(false);
  });
});

describe("S-051 AC2: score copies each link into each checkout, on the host and in the container", () => {
  let links: Prepared;
  let copies: Prepared;
  let container: Prepared;
  let containerLog: string;
  let before: Record<string, string>;
  beforeAll(() => {
    links = addStories(prepare());
    copies = addStories(prepare({ mode: "copy", files: NO_LINKS }));
    container = inImage(addStories(prepare()));
    for (const r of [links, copies, container]) expect(r.code, r.out).toBe(0);
    before = hashes(join(links.dir, "deps"));
    const s = score(links);
    expect(s.code, s.out).toBe(0);
    const c = score(copies);
    expect(c.code, c.out).toBe(0);
    const k = score(container, ...inContainer);
    expect(k.code, k.out).toBe(0);
    containerLog = k.log as string;
  });

  it("scores the stories with the commands run through their links", () => {
    const l = results(links);
    expect(Object.keys(l)).toEqual(["S-501", "S-502"]);
    const a = l["S-501"] as Line;
    expect(a.result).toBe("scored");
    expect(a.resolved).toBe(true);
    expect(a.layers).toEqual({
      visible_as_left: "pass",
      visible_as_given: "pass",
      holdout: "pass",
      regression: "pass",
    });
    expect(a.tests).toEqual(PINNED.map((id) => ({ id, origin: "pinned", outcome: "passed" })));
    expect(a.tampered).toEqual([]);
    const b = l["S-502"] as Line;
    expect(b.result).toBe("scored");
    expect(b.resolved).toBe(false);
    expect(b.layers).toEqual({
      visible_as_left: "fail",
      visible_as_given: "fail",
      holdout: "fail",
      regression: "pass",
    });
    expect(b.tests).toEqual([
      ...PINNED.map((id) => ({ id, origin: "pinned", outcome: "passed" })),
      { id: "test::greets Grace through the package folder", origin: "S-501", outcome: "passed" },
    ]);
  });

  it("keeps each link's text in the checkout, and a link the agent commits unchanged is no tampering", () => {
    // The pinned test checks each link's kind and text in the checkout; S-502 commits node_modules.
    const b = results(links)["S-502"] as Line;
    expect(b.tests).toContainEqual({ id: PINNED[1], origin: "pinned", outcome: "passed" });
    expect(b.tampered).toEqual([]);
  });

  it("scores the stories as it scores the same replica without links", () => {
    expect(results(links)).toEqual(results(copies));
    const deps = join(copies.dir, "deps");
    expect(entries(deps).filter((p) => lstatSync(join(deps, p)).isSymbolicLink())).toEqual([]);
  });

  it("scores the stories the same way in the scoring container", () => {
    const k = results(container);
    const h = results(links);
    for (const id of ["S-501", "S-502"]) {
      expect(k[id]?.scored_in, id).toBe("container");
      expect({ ...k[id], scored_in: "host" }, id).toEqual(h[id]);
    }
    expect(scoreRuns(containerLog).length).toBeGreaterThanOrEqual(9);
  });

  it("leaves no checkout behind and changes nothing in deps", () => {
    for (const r of [links, copies, container]) expect(leftovers(r)).toEqual([]);
    expect(hashes(join(links.dir, "deps"))).toEqual(before);
    for (const [path, text] of Object.entries(LINKS)) {
      expect(readlinkSync(join(links.dir, "deps", path)), path).toBe(text);
    }
  });

  it("writes a holdout file in place of a link in deps named like the holdout folder, never through it", () => {
    const r = addStories(prepare({ extra: "ln -s node_modules/hello hidden" }));
    expect(r.code, r.out).toBe(0);
    expect(readlinkSync(join(r.dir, "deps/hidden"))).toBe("node_modules/hello");
    const s = score(r);
    expect(s.code, s.out).toBe(0);
    expect(results(r)["S-501"]?.resolved).toBe(true);
    expect(entries(join(r.dir, "deps/node_modules/hello"))).toEqual([
      "lib/cli.mjs",
      "package.json",
    ]);
    expect(leftovers(r)).toEqual([]);
  });
});

describe("S-051 AC3: a link in deps that differs from prepare.json's record", () => {
  const changes: [string, string, (deps: string) => void][] = [
    [
      "another target text",
      "node_modules/.bin/hello",
      (d) => {
        rmSync(join(d, "node_modules/.bin/hello"));
        symlinkSync("../runner/run.sh", join(d, "node_modules/.bin/hello"));
      },
    ],
    [
      "a regular file holding the link's text",
      "node_modules/.bin/check",
      (d) => {
        rmSync(join(d, "node_modules/.bin/check"));
        writeFileSync(join(d, "node_modules/.bin/check"), "../runner/run.sh");
      },
    ],
    [
      "a folder in place of a folder link",
      "node_modules/greeter",
      (d) => {
        rmSync(join(d, "node_modules/greeter"));
        cpSync(join(d, "node_modules/hello"), join(d, "node_modules/greeter"), { recursive: true });
      },
    ],
    [
      "a link in place of a file, whose text is that file's bytes",
      "node_modules/hello/package.json",
      (d) => {
        const file = join(d, "node_modules/hello/package.json");
        const bytes = readFileSync(file, "utf8");
        rmSync(file);
        symlinkSync(bytes, file);
      },
    ],
  ];
  for (const [name, path, change] of changes) {
    it(`refuses ${name} as S-029 refuses a changed file, and writes nothing`, () => {
      const r = addStories(prepare());
      expect(r.code, r.out).toBe(0);
      change(join(r.dir, "deps"));
      const s = score(r);
      expect(s.code, s.out).toBe(1);
      expect(s.stderr).toContain(path);
      expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
      expect(leftovers(r)).toEqual([]);
    });
  }

  it("refuses a changed link under --container too, and starts no container", () => {
    const r = inImage(addStories(prepare()));
    expect(r.code, r.out).toBe(0);
    const link = join(r.dir, "deps/node_modules/.bin/check");
    rmSync(link);
    symlinkSync("../hello/lib/cli.mjs", link);
    const s = score(r, ...inContainer);
    expect(s.code, s.out).toBe(1);
    expect(s.stderr).toContain("node_modules/.bin/check");
    expect(scoreRuns(s.log as string)).toEqual([]);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
  });

  it("reads nothing through a link that replaces a file or a link and points outside deps", () => {
    // A FIFO with no writer: reading through the link would block until the time limit.
    const fifo = join(scratch, "fifo");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    for (const path of ["node_modules/hello/lib/cli.mjs", "node_modules/.bin/hello"]) {
      for (const text of [fifo, `../../../../../${fifo.split("/").slice(-1)[0]}`]) {
        const r = addStories(prepare());
        expect(r.code, r.out).toBe(0);
        rmSync(join(r.dir, "deps", path));
        symlinkSync(text, join(r.dir, "deps", path));
        const t0 = Date.now();
        const s = score(r);
        expect(s.code, `${path} -> ${text}: ${s.out}`).toBe(1);
        expect(Date.now() - t0).toBeLessThan(60_000);
        expect(s.stderr).toContain(path);
        expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
      }
    }
  });

  it("treats a link changed while the replica is scored as a broken dependency snapshot", () => {
    // S-501's code retargets a link in the replica's deps (`../../..` from its checkout) when it
    // runs; every later checkout must refuse the changed link, and nothing is left behind.
    const retarget = [
      'import { rmSync, symlinkSync } from "node:fs";',
      'const l = "../../../deps/node_modules/.bin/hello";',
      'try { rmSync(l); symlinkSync("../runner/run.sh", l); } catch {}',
      "",
    ].join("\n");
    const r = addStories(prepare(), {
      ...AGENT,
      "S-501": { edits: { "src/greet.js": `${retarget}${GREET}${SHOUT_RIGHT}` } },
    });
    expect(r.code, r.out).toBe(0);
    const s = score(r);
    expect(s.code, s.out).toBe(0);
    const l = results(r);
    for (const id of ["S-501", "S-502"]) {
      expect(l[id]?.result, id).toBe("error");
      expect(l[id]?.error, id).toContain("node_modules/.bin/hello");
    }
    expect(leftovers(r)).toEqual([]);
  });
});
