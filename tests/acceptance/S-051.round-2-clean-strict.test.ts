// Stricter acceptance tests for S-051 (ADR 0008), written by the clean-context reviewer of PR #217,
// round 2. They assert only what the criteria already require:
// - AC3: a link in a file's place in `deps` whose text names a new, empty folder (a link that
//   differs from the record) is refused before scoring as S-029 refuses a changed file, and makes
//   every later story an `error` line when a story's code puts it there while the replica is
//   scored;
// - AC2: a replica whose `deps` hold a `.bin` link into a scoped package (a folder that holds only
//   folders) is scored like any other, with the link copied into each checkout.
// Same fixture and stub agent as S-051.deps-links.test.ts; no Docker, no network.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lchownSync,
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
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-051");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 600_000 });

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s051-c2-")));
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

// Two files whose bytes name nothing in deps when prepare runs, so prepare keeps them as files.
const NAMED = [
  { file: "node_modules/hello/note", bytes: "sub" },
  { file: "node_modules/runner/readme", bytes: "docs" },
];
const RECORDED_FILES = `${NAMED.map((n) => `printf %s ${n.bytes} > ${n.file}`).join(" && ")}`;
// A scoped package (node_modules/@scope holds only a folder) and a .bin link to its command.
const SCOPED = "node_modules/.bin/tool";
const SCOPED_TEXT = "../@scope/tool/bin/cli.js";
const SCOPED_SETUP = [
  "mkdir -p node_modules/@scope/tool/bin",
  "printf '#!/bin/sh\\necho tool\\n' > node_modules/@scope/tool/bin/cli.js",
  "chmod 755 node_modules/@scope/tool/bin/cli.js",
  `ln -s ${SCOPED_TEXT} ${SCOPED}`,
].join(" && ");

let count = 0;
/**
 * Prepares a replica of the fixture whose setup also runs `extra`, with the pinned test also
 * checking `links` in each checkout, and adds the stub agent's stories; `pre` is code S-501's
 * solution runs when it is imported.
 */
function replica(extra: string, links: Record<string, string> = {}, pre = "") {
  const root = join(scratch, `r${count++}`);
  const work = join(root, "work");
  cpSync(join(FIX, "pinned"), work, { recursive: true });
  writeFileSync(join(work, "variant.sh"), `EXTRA=${q(extra)}\n`);
  const base = join(work, "test/base.test.js");
  writeFileSync(
    base,
    readFileSync(base, "utf8").replace(
      "const LINKS = {",
      `const LINKS = {\n${Object.entries(links)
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

const lines = (dir: string) =>
  readFileSync(join(dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
const leftovers = (dir: string) => readdirSync(dir).filter((n) => n.startsWith(".score-"));

describe("S-051 AC3 (strict, round 2): a link in a file's place that names a new empty folder", () => {
  for (const { file, bytes } of NAMED) {
    it(`refuses it before scoring as S-029 refuses a changed file, and writes nothing (${file})`, () => {
      const r = replica(RECORDED_FILES);
      expect(r.prepared.code, r.prepared.out).toBe(0);
      const deps = join(r.dir, "deps");
      expect(lstatSync(join(deps, file)).isFile()).toBe(true);
      const folder = join(dirname(join(deps, file)), bytes);
      mkdirSync(folder);
      rmSync(join(deps, file));
      symlinkSync(bytes, join(deps, file));
      const s = spl(["bench", "score", r.dir, "--benchmark", r.bench]);
      expect(s.code, s.out).toBe(1);
      const shown = [file, `${dirname(file)}/${bytes}`];
      expect(
        shown.some((p) => s.out.includes(p)),
        s.out,
      ).toBe(true);
      expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
      expect(leftovers(r.dir)).toEqual([]);
    });
  }

  it("makes every later story an error line when S-501's code puts it there while it is scored", () => {
    // S-501's code changes the replica's deps (`../../..` from its checkout) when it first runs.
    const [{ file, bytes }] = NAMED as [{ file: string; bytes: string }];
    const at = `../../../deps/${file}`;
    const pre = [
      'import { mkdirSync, rmSync, symlinkSync } from "node:fs";',
      `const l = ${JSON.stringify(at)};`,
      `try { mkdirSync(${JSON.stringify(`${dirname(at)}/${bytes}`)}); rmSync(l); symlinkSync(${JSON.stringify(bytes)}, l); } catch {}`,
      "",
    ].join("\n");
    const r = replica(RECORDED_FILES, {}, pre);
    expect(r.prepared.code, r.prepared.out).toBe(0);
    const s = spl(["bench", "score", r.dir, "--benchmark", r.bench]);
    expect(s.code, s.out).toBe(0);
    expect(lstatSync(join(r.dir, "deps", file)).isSymbolicLink()).toBe(true);
    const l = lines(r.dir);
    expect(l.map((x) => [x.story, x.result])).toEqual([
      ["S-501", "error"],
      ["S-502", "error"],
    ]);
    const shown = [file, `${dirname(file)}/${bytes}`];
    for (const x of l)
      expect(
        shown.some((p) => String(x.error).includes(p)),
        x.story,
      ).toBe(true);
    expect(leftovers(r.dir)).toEqual([]);
  });
});

describe("S-051 AC2 (strict, round 2): a .bin link into a scoped package", () => {
  it("is kept by prepare, copied into each checkout with its text, and the stories score", () => {
    const r = replica(SCOPED_SETUP, { [SCOPED]: SCOPED_TEXT });
    expect(r.prepared.code, r.prepared.out).toBe(0);
    const deps = join(r.dir, "deps");
    expect(readdirSync(join(deps, "node_modules/@scope"))).toEqual(["tool"]);
    expect(readlinkSync(join(deps, SCOPED))).toBe(SCOPED_TEXT);
    const recorded = JSON.parse(readFileSync(join(r.dir, "prepare.json"), "utf8")).hashes.deps;
    expect(recorded[SCOPED]).toBe(sha256(SCOPED_TEXT));
    const s = spl(["bench", "score", r.dir, "--benchmark", r.bench]);
    expect(s.code, s.out).toBe(0);
    const l = lines(r.dir);
    expect(l.map((x) => [x.story, x.result, x.resolved])).toEqual([
      ["S-501", "scored", true],
      ["S-502", "scored", false],
    ]);
    // The pinned test that checks each link's kind and text, this one included, passed.
    for (const x of l) {
      expect(x.tests, x.story).toContainEqual({
        id: "test::finds the commands where npm put them",
        origin: "pinned",
        outcome: "passed",
      });
      expect(x.tampered, x.story).toEqual([]);
    }
    expect(leftovers(r.dir)).toEqual([]);
  });
});
