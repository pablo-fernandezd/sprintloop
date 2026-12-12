// Stricter acceptance tests for S-051 (ADR 0008), written by the clean-context reviewer of PR #217,
// round 3. They assert only what the criteria already require:
// - AC1: `prepare` keeps a link in `deps` that the kernel opens, and refuses (exit 1, nothing kept)
//   one that needs one more link than the kernel follows in one lookup, its own hop counted: such
//   a link does not resolve;
// - AC3: when the setup leaves links and a file in `deps` that could trade kinds through a loop
//   of links (the file's text needs more links than the kernel follows), either `prepare` refuses
//   the replica, or, once they have traded kinds after `prepare`, `score` refuses it as S-029
//   refuses a changed file: a link in a file's place and files in links' places.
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s051-c3-")));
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

let count = 0;
/** Prepares a replica of the fixture whose setup also runs `extra`, and adds the stub agent's stories. */
function replica(extra: string) {
  const root = join(scratch, `r${count++}`);
  const work = join(root, "work");
  cpSync(join(FIX, "pinned"), work, { recursive: true });
  writeFileSync(join(work, "variant.sh"), `EXTRA=${q(extra)}\n`);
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
    writeFileSync(join(ws, "src/greet.js"), `${greet}${shout}`);
    g("add", "-A");
    g("commit", "-q", "--no-verify", "-m", `boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, g("rev-parse", "HEAD"));
  }
  return { dir, bench, prepared: p };
}

/** Shell that makes, in `dir`, the links L1 -> L2 -> ... -> L<n> -> `last`. */
const chain = (dir: string, n: number, last: string) =>
  `mkdir -p ${dir} && cd ${dir} && i=1; while [ $i -lt ${n} ]; do ln -s L$((i+1)) L$i; i=$((i+1)); done; ln -s ${last} L${n}`;

/** Whether this kernel opens `L0` -> L1 -> ... -> L<n> -> a file, built in the scratch folder. */
function kernelOpens(n: number): boolean {
  const dir = join(scratch, `kernel-${n}`, "ch");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "f"), "x");
  for (let i = 1; i < n; i++) symlinkSync(`L${i + 1}`, join(dir, `L${i}`));
  symlinkSync("f", join(dir, `L${n}`));
  symlinkSync("L1", join(dir, "L0"));
  try {
    readFileSync(join(dir, "L0"));
    return true;
  } catch {
    return false;
  }
}

describe("S-051 AC1 (strict, round 3): a link that needs more links than the kernel follows", () => {
  it("keeps a link the kernel opens, and refuses one that needs one more link, its own hop counted", () => {
    // L0 -> L1 -> ... -> L<n> -> ../hello/package.json: opening L0 follows n + 1 links.
    const opens = [39, 40].map(kernelOpens);
    expect(opens, "this kernel follows 40 links in one lookup").toEqual([true, false]);
    const kept = replica(`${chain("node_modules/ch", 39, "../hello/package.json")} && ln -s L1 L0`);
    expect(kept.prepared.code, kept.prepared.out).toBe(0);
    const link = join(kept.dir, "deps/node_modules/ch/L0");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe("L1");
    const recorded = JSON.parse(readFileSync(join(kept.dir, "prepare.json"), "utf8")).hashes.deps;
    expect(recorded["node_modules/ch/L0"]).toBe(sha256("L1"));
    const refused = replica(
      `${chain("node_modules/ch", 40, "../hello/package.json")} && ln -s L1 L0`,
    );
    expect(refused.prepared.code, refused.prepared.out).toBe(1);
    expect(refused.prepared.out).toContain("deps/node_modules/ch/L0");
    expect(existsSync(refused.dir)).toBe(false);
  });
});

describe("S-051 AC3 (strict, round 3): links and a file that trade kinds through a loop of links", () => {
  it("are refused by prepare, or by score once they have traded kinds", () => {
    // In node_modules/kit: L1 -> ... -> L37 -> ., links X and Lb -> L1/Y, Y -> Z, and a file Z
    // holding L2/Lb, whose resolution needs more than 40 links.
    const extra = `${chain("node_modules/kit", 37, ".")} && ln -s L1/Y X && ln -s L1/Y Lb && ln -s Z Y && printf %s L2/Lb > Z`;
    const r = replica(extra);
    if (r.prepared.code !== 0) {
      expect(r.prepared.code, r.prepared.out).toBe(1);
      expect(r.prepared.out).toContain("deps/node_modules/kit/");
      expect(existsSync(r.dir)).toBe(false);
      return;
    }
    // After prepare, with the same hashes: X and Lb become files holding their texts, and Z a
    // link to its bytes. The file recorded at Z would now read Lb's bytes.
    const kit = join(r.dir, "deps/node_modules/kit");
    for (const name of ["X", "Lb"]) {
      rmSync(join(kit, name));
      writeFileSync(join(kit, name), "L1/Y");
    }
    rmSync(join(kit, "Z"));
    symlinkSync("L2/Lb", join(kit, "Z"));
    const s = spl(["bench", "score", r.dir, "--benchmark", r.bench]);
    expect(s.code, s.out).toBe(1);
    expect(
      ["X", "Lb", "Z"].some((n) => s.out.includes(`deps/node_modules/kit/${n}`)),
      s.out,
    ).toBe(true);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
    expect(readdirSync(r.dir).filter((n) => n.startsWith(".score-"))).toEqual([]);
  });
});
