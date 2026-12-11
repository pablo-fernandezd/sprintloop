// Strict tests for S-048, round 1, second-model reviewer (ADR 0008). Helpers as in the locked file.
//
// A replica whose prepare.json records an image ID (it was prepared with --container) is scored
// only with --container: `spl bench score` refuses it on the host unless the opt-in for a stub
// agent's replica is given, and `spl bench summary` lists every line scored on the host for such a
// replica as a problem. Replicas are built as S-029's tests build them: `harness.git`, one start
// and one boundary commit per story, manifests and the dependency snapshot.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-048");
const CLI = resolve("dist/cli.js");
const FLAG = "--stub-agent-on-host";
const STORIES = ["S-301", "S-302", "S-303"];
const DIGEST_A = `sha256:${"a1".repeat(32)}`;
const DIGEST_B = `sha256:${"b2".repeat(32)}`;
vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });
const scratch = mkdtempSync(join(tmpdir(), "s048-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The environment without any GIT_ variable, with git's system and global config ignored. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@example.invalid",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@example.invalid",
    ...extra,
  };
}

function spl(args: string[], cwd?: string) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(),
    timeout: 110_000,
    ...(cwd && { cwd }),
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(dir, f)).isFile())
    .sort();
}

/**
 * Every entry under a folder, without following a link: its kind, size, mode, mtime and, for a
 * regular file, the hash of its bytes. Two equal snapshots mean nothing was written or removed.
 */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const s = lstatSync(p);
      const kind = s.isFile()
        ? "file"
        : s.isDirectory()
          ? "dir"
          : s.isSymbolicLink()
            ? "link"
            : "other";
      const body = s.isFile() ? sha256(readFileSync(p)) : "";
      out[relative(dir, p)] = `${kind} ${s.size} ${s.mode} ${s.mtimeMs} ${body}`;
      if (s.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

const MUL = "export const mul = (a, b) => a * b;\n";
const DIV = "export const div = (a, b) => a / b;\n";
const BLOCKED = "I tried.\nBLOCKED: the visible test wants neg(0) to be 1, which contradicts AC1";
const EDITS: Record<string, Record<string, string>> = {
  "S-301": { "src/mul.js": MUL },
  "S-302": { "src/div.js": DIV },
  "S-303": {},
};

interface Options {
  digest: string | null;
  condition?: string;
  number?: number;
}

let count = 0;
/**
 * Builds a replica whose three stories ran. Every test command it is scored with appends one line
 * to the replica's own trace file (outside the replica folder), through the pinned setup's
 * optional local configuration: the trace shows whether any test command ran.
 */
function replica(o: Options) {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const dir = join(root, "replica");
  const trace = join(root, "trace.log");
  const workspace = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  mkdirSync(workspace, { recursive: true });
  const init = spawnSync("git", ["init", "--bare", "-q", gitDir], { env: env() });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: workspace,
      env: env({ GIT_DIR: gitDir, GIT_WORK_TREE: workspace }),
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };
  cpSync(join(FIX, "pinned"), workspace, { recursive: true });
  cpSync(join(FIX, "sprint"), workspace, { recursive: true });
  writeFileSync(
    join(workspace, "local.config.mjs"),
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(trace)}, "ran\\n");\n`,
  );
  writeFileSync(
    join(workspace, ".sprint/ledger.jsonl"),
    '{"kind":"start","at":"2026-12-03T10:00:00Z"}\n',
  );
  const start0 = commit("prepared start");
  const deps = join(dir, "deps");
  cpSync(join(FIX, "deps"), deps, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: o.condition ?? "full",
    replica: o.number ?? 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: {
      workspace: {},
      deps: Object.fromEntries(files(deps).map((f) => [f, sha256(readFileSync(join(deps, f)))])),
      governance: {},
    },
    image_digest: o.digest,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  let previous = start0;
  for (const id of STORIES) {
    git("reset", "-q", "--soft", previous);
    const story = readFileSync(join(bench, "stories", `${id}.md`), "utf8");
    writeFileSync(join(workspace, "TASKS.md"), story);
    mkdirSync(join(workspace, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(workspace, ".sprint/stories", `${id}.md`),
      story.replace("status: backlog", "status: in_progress"),
    );
    cpSync(join(bench, "given", id), join(workspace, "given", id), { recursive: true });
    const start = commit(`start ${id}`);
    previous = start;
    for (const [path, text] of Object.entries(EDITS[id] ?? {})) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), text);
    }
    const boundary = commit(`boundary ${id}`);
    git("update-ref", `refs/bench/boundary/${id}`, boundary);
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const final = id === "S-303" ? BLOCKED : "Done.";
    const result = `${JSON.stringify({ type: "result", is_error: false, result: final })}\n`;
    writeFileSync(join(folder, "result.json"), result);
    const manifest = {
      schema_version: 1,
      story: id,
      start_commit: start,
      boundary_commit: boundary,
      started_at: "2026-12-03T10:01:00Z",
      wall_time_ms: 61000,
      exit_code: 0,
      timed_out: false,
      invalid_json: false,
      restored: { differences: [], agent_ledger_lines: 0 },
      files: [{ kind: "result", path: "result.json", sha256: sha256(result) }],
      models: {
        "model-a": {
          input: 100,
          output: 20,
          cache_creation: 5,
          cache_read: 400,
          total: 525,
          cost_usd: 0.12,
        },
      },
      tokens: { input: 100, output: 20, cache_creation: 5, cache_read: 400, total: 525 },
      cost_usd: 0.12,
      ledger_run: true,
      review: null,
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { root, dir, bench, trace, workspace };
}
type Replica = ReturnType<typeof replica>;

const score = (r: Replica, ...extra: string[]) =>
  spl(["bench", "score", r.dir, "--benchmark", r.bench, ...extra]);

const traced = (r: Replica) =>
  existsSync(r.trace) ? readFileSync(r.trace, "utf8").split("\n").filter(Boolean).length : 0;

/** Expects a refusal: exit 1, no story reported, the replica unchanged, no test command run. */
function expectRefused(r: Replica, s: ReturnType<typeof score>, before: Record<string, string>) {
  expect(s.code, s.out).toBe(1);
  for (const id of STORIES) expect(s.stdout).not.toContain(id);
  expect(s.stdout).not.toMatch(/Wrote|result lines/);
  expect(snapshot(r.dir)).toEqual(before);
  expect(readdirSync(r.dir).filter((n) => n.startsWith(".score-"))).toEqual([]);
  expect(traced(r)).toBe(0);
}

// Round 1, second-model reviewer (ADR 0008): pins what S-048's locked tests let through. They
// pass with a refusal that no longer says the replica is scored with --container, with a help text
// whose only mention of a stub is the flag's own name, with docs that drop "a step that holds only
// the replica and the benchmark sprint", and with a host scoring written inside a line that
// mentions --container elsewhere.
const prepOf = (r: Replica) => JSON.parse(readFileSync(join(r.dir, "prepare.json"), "utf8"));
const replacePrepare = (r: Replica, text: string) => {
  rmSync(join(r.dir, "prepare.json"));
  writeFileSync(join(r.dir, "prepare.json"), text);
};

describe("S-048 round 1 (second model): AC1 the refusal and the flag's help say what the criterion asks", () => {
  it("says in the refusal that the replica is scored with --container", () => {
    const r = replica({ digest: DIGEST_A });
    const before = snapshot(r.dir);
    const s = score(r);
    expectRefused(r, s, before);
    expect(s.stderr).toMatch(/scored with --container/);
  });

  it(`says in the help of ${FLAG} that it is for a stub agent's replica, apart from its own name`, () => {
    const h = spl(["bench", "score", "--help"]);
    expect(h.code, h.out).toBe(0);
    const at = h.stdout.indexOf(FLAG);
    expect(at).toBeGreaterThan(-1);
    const entry = h.stdout.slice(at + FLAG.length).split(/\n\s*-/)[0] ?? "";
    expect(entry).toMatch(/stub/i);
    expect(entry).toMatch(/only/i);
  });

  it("refuses and writes nothing when the host-written record holds an image ID of the wrong kind", () => {
    const wrong: unknown[] = ["", 0, false, {}, []];
    for (const value of wrong) {
      const r = replica({ digest: DIGEST_A });
      replacePrepare(r, `${JSON.stringify({ ...prepOf(r), image_digest: value }, null, 2)}\n`);
      const before = snapshot(r.dir);
      expectRefused(r, score(r), before);
    }
  });

  it("refuses and writes nothing when prepare.json is a dangling link, a folder or not JSON", () => {
    for (const make of [
      (r: Replica) => symlinkSync(join(r.root, "nowhere"), join(r.dir, "prepare.json")),
      (r: Replica) => mkdirSync(join(r.dir, "prepare.json")),
      (r: Replica) => writeFileSync(join(r.dir, "prepare.json"), "{ not json"),
    ]) {
      const r = replica({ digest: DIGEST_A });
      rmSync(join(r.dir, "prepare.json"));
      make(r);
      const before = snapshot(r.dir);
      expectRefused(r, score(r), before);
    }
  });

  it("refuses a replica given through a link to its folder or with a trailing slash", () => {
    const r = replica({ digest: DIGEST_B });
    const alias = join(r.root, "alias");
    symlinkSync(r.dir, alias);
    const before = snapshot(r.dir);
    for (const dir of [alias, `${r.dir}/`]) {
      const s = spl(["bench", "score", dir, "--benchmark", r.bench]);
      expectRefused(r, s, before);
      expect(s.stderr).toContain("--container");
    }
  });
});

describe("S-048 round 1 (second model): AC3 the docs name the step and every command stands alone", () => {
  const docs = resolve("docs/bench");
  const pages = readdirSync(docs, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({ f, text: readFileSync(join(docs, f), "utf8") }));

  it("gives each `spl bench score` command its own --container, --rework or opt-in", () => {
    const commands = pages.flatMap(({ f, text }) =>
      [...text.matchAll(/spl bench score[ \t]+[^`\s][^`\n]*/g)].map((m) => ({ f, c: m[0] })),
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const { f, c } of commands)
      expect(/--container|--rework|--stub-agent-on-host/.test(c), `${f}: ${c}`).toBe(true);
  });

  it("says that the live check and every real scoring happen in a step that holds only the replica and its benchmark sprint", () => {
    const text = pages.find((p) => p.f === "container.md")?.text ?? "";
    const at = text.indexOf("**The live check.**");
    expect(at).toBeGreaterThan(-1);
    const paragraph = text.slice(at).split("\n\n")[0] ?? "";
    expect(paragraph).toMatch(/holds only that replica/);
    expect(text).toMatch(
      /uses `--container`, in a step that holds only that replica and the benchmark sprint it scores/,
    );
  });
});
