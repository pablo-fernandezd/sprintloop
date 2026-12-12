// Stricter acceptance tests for S-051 (ADR 0008), written by the clean-context reviewer of PR #217,
// round 1. They assert only what the criteria already require:
// - AC1 and AC2: links in more than one ignored folder (and from one into another) are kept by
//   `prepare` and copied into each checkout by `score`, so neither step may judge links against
//   one hard-coded top-level folder;
// - AC3: a file or a folder put in a link's place in `deps` while the replica is scored is a changed
//   dependency for every later checkout, as a link with another text already is.
// Same fixture and stub agent as S-051.deps-links.test.ts; no Docker, no network.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-051");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 });

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s051-c1-")));
chmodSync(scratch, 0o755);
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STUBS = join(scratch, "stubs");
for (const d of [TMP, HOME, STUBS]) mkdirSync(d);
writeFileSync(join(STUBS, "claude"), "#!/bin/sh\nprintf '%s\\n' '1.2.3 (Claude Code)'\n");
chmodSync(join(STUBS, "claude"), 0o755);

// As root, spl runs as uid 1001, which owns the scratch while it runs; the test reads it as root
// afterwards, so this file also runs as root without DAC override.
const ROOT = process.getuid?.() === 0;
const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
/** A folder is given to root before its entries, and to 1001 after them (as S-034's tests do). */
function own(uid: number, path = scratch): void {
  if (!ROOT) return;
  if (uid === 0) lchownSync(path, 0, 0);
  if (lstatSync(path).isDirectory())
    for (const name of readdirSync(path)) own(uid, join(path, name));
  if (uid !== 0) lchownSync(path, uid, uid);
}

const IDENTITY = {
  GIT_AUTHOR_NAME: "harness",
  GIT_AUTHOR_EMAIL: "harness@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "harness",
  GIT_COMMITTER_EMAIL: "harness@example.invalid",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};

function env(): NodeJS.ProcessEnv {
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
  };
}

function spl(args: string[]) {
  own(1001);
  const command = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: env(),
    timeout: 200_000,
  });
  own(0);
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function git(args: string[], cwd: string, extra: Record<string, string> = {}): string {
  const r = spawnSync("git", ["-c", "safe.directory=*", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env(), ...extra },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

// Links in a second ignored folder, `cache/`, one within it to a file and one to a folder, and a
// link from node_modules/.bin into it; plus the fixture's own links.
const EXTRA_LINKS = {
  "cache/b": "lib/a.js",
  "cache/libs": "lib",
  "node_modules/.bin/c": "../../cache/lib/a.js",
};
const EXTRA = [
  "printf 'cache/\\n' >> .gitignore",
  "mkdir -p cache/lib",
  "printf 'export const a = 1;\\n' > cache/lib/a.js",
  ...Object.entries(EXTRA_LINKS).map(([path, text]) => `ln -s ${q(text)} ${path}`),
].join(" && ");
const LINKS = {
  "node_modules/.bin/check": "../runner/run.sh",
  "node_modules/.bin/hello": "../hello/lib/cli.mjs",
  "node_modules/greeter": "hello",
  ...EXTRA_LINKS,
};

let count = 0;
/**
 * Prepares a replica of the fixture, with the extra links when `extra` is set, and adds the stub
 * agent's stories; `pre` is code S-501's solution runs when it is imported.
 */
function replica(extra: boolean, pre = "") {
  const root = join(scratch, `r${count++}`);
  const work = join(root, "work");
  cpSync(join(FIX, "pinned"), work, { recursive: true });
  if (extra) writeFileSync(join(work, "variant.sh"), `EXTRA=${q(EXTRA)}\n`);
  // The pinned test checks every link's kind and text in each checkout, the new ones included.
  const base = join(work, "test/base.test.js");
  if (extra)
    writeFileSync(
      base,
      readFileSync(base, "utf8").replace(
        "const LINKS = {",
        `const LINKS = {\n${Object.entries(EXTRA_LINKS)
          .map(([p, t]) => `  ${JSON.stringify(p)}: ${JSON.stringify(t)},`)
          .join("\n")}`,
      ),
    );
  git(["init", "-q", "--initial-branch=main"], work);
  git(["add", "-A"], work);
  git(["commit", "-q", "--no-verify", "-m", "pinned"], work);
  const commit = git(["rev-parse", "HEAD"], work);
  git(["clone", "-q", "--bare", work, join(root, "pinned.git")], root);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  writeFileSync(yaml, readFileSync(yaml, "utf8").replace("{COMMIT}", commit));
  const dir = join(root, "replica");
  const p = spl([
    "bench",
    "prepare",
    bench,
    "--condition",
    "baseline",
    "--replica",
    "1",
    "--out",
    dir,
  ]);
  if (p.code !== 0) return { dir, bench, prepared: p };
  const ws = join(dir, "workspace");
  const g = (...args: string[]) =>
    git(args, ws, { GIT_DIR: join(dir, "harness.git"), GIT_WORK_TREE: ws });
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the agent's source text
  const greet = "export const greet = (name) => `Hello, ${name}!`;\n";
  for (const [id, shout] of [
    ["S-501", "export const shout = (name) => name;\n"],
    ["S-502", "export const shout = (name) => name.toUpperCase();\n"],
  ] as const) {
    writeFileSync(join(ws, "TASKS.md"), readFileSync(join(bench, "stories", `${id}.md`)));
    cpSync(join(bench, "given", id), join(ws, "given", id), { recursive: true });
    g("add", "-A");
    g("commit", "-q", "--no-verify", "-m", `start ${id}`);
    writeFileSync(join(ws, "src/greet.js"), `${id === "S-501" ? pre : ""}${greet}${shout}`);
    g("add", "-A");
    g("commit", "-q", "--no-verify", "-m", `boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, g("rev-parse", "HEAD"));
  }
  return { dir, bench, prepared: p };
}

describe("S-051 AC1 and AC2 (strict): links in more than one ignored folder", () => {
  it("prepare keeps them with their text and hash, and score copies them into each checkout", () => {
    const r = replica(true);
    expect(r.prepared.code, r.prepared.out).toBe(0);
    const deps = join(r.dir, "deps");
    expect(readdirSync(deps).sort()).toEqual(["cache", "node_modules"]);
    const recorded = JSON.parse(readFileSync(join(r.dir, "prepare.json"), "utf8")).hashes.deps;
    for (const [path, text] of Object.entries(LINKS)) {
      expect(lstatSync(join(deps, path)).isSymbolicLink(), path).toBe(true);
      expect(readlinkSync(join(deps, path)), path).toBe(text);
      expect(recorded[path], path).toBe(sha256(text));
    }
    const s = spl(["bench", "score", r.dir, "--benchmark", r.bench]);
    expect(s.code, s.out).toBe(0);
    const lines = readFileSync(join(r.dir, "results.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.story, l.result, l.resolved])).toEqual([
      ["S-501", "scored", true],
      ["S-502", "scored", false],
    ]);
    // The pinned test that checks each link's kind and text passed in every checkout.
    for (const l of lines) {
      expect(l.tests, l.story).toContainEqual({
        id: "test::finds the commands where npm put them",
        origin: "pinned",
        outcome: "passed",
      });
      expect(l.tampered, l.story).toEqual([]);
    }
    expect(readdirSync(r.dir).filter((n) => n.startsWith(".score-"))).toEqual([]);
  });
});

describe("S-051 AC3 (strict): a file or a folder put in a link's place while the replica is scored", () => {
  // S-501's code changes the replica's deps (`../../..` from its checkout) when it first runs, in
  // its regression run; every later checkout must refuse the changed entry, and leave nothing.
  const changes: [string, string, string | undefined][] = [
    [
      "a regular file holding the link's own text",
      [
        'import { rmSync, writeFileSync } from "node:fs";',
        'const l = "../../../deps/node_modules/.bin/hello";',
        'try { rmSync(l); writeFileSync(l, "../hello/lib/cli.mjs"); } catch {}',
        "",
      ].join("\n"),
      "node_modules/.bin/hello",
    ],
    [
      "an empty folder in place of a folder link",
      [
        'import { mkdirSync, rmSync } from "node:fs";',
        'const l = "../../../deps/node_modules/greeter";',
        "try { rmSync(l); mkdirSync(l); } catch {}",
        "",
      ].join("\n"),
      undefined,
    ],
  ];
  for (const [name, pre, shown] of changes) {
    it(`makes every later story an error line for ${name}`, () => {
      const r = replica(false, pre);
      expect(r.prepared.code, r.prepared.out).toBe(0);
      const s = spl(["bench", "score", r.dir, "--benchmark", r.bench]);
      expect(s.code, s.out).toBe(0);
      const lines = readFileSync(join(r.dir, "results.jsonl"), "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l));
      expect(lines.map((l) => [l.story, l.result])).toEqual([
        ["S-501", "error"],
        ["S-502", "error"],
      ]);
      if (shown) for (const l of lines) expect(l.error, l.story).toContain(shown);
      expect(readdirSync(r.dir).filter((n) => n.startsWith(".score-"))).toEqual([]);
    });
  }
});
