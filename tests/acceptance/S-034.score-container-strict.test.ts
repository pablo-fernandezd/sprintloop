// Reviewer-written acceptance tests for S-034 (ADR 0008), round 1 of the review of #176.
//
// They assert only what AC2 and AC4 already require, for cases the locked tests leave open:
// - AC2, "it runs as a non-root user": a scorer whose uid and gid are root's never starts a
//   scoring container as root;
// - AC2, "it is killed and removed on a timeout": a scoring that a later story's timed-out
//   container outlives does not end as if it had been removed;
// - AC4: a test command that hangs past the time limit gives the same lines with and without
//   --container, also when docker's client is still attached when the time limit kills it.
//
// No Docker and no network: the locked stub `docker` (tests/fixtures/locked/S-034/docker.mjs)
// runs each command on this host. spl runs as the test's own user in every mode; a preloaded
// module stands in for the uid and gid it reads (`process.getuid`, `process.getgid`), so the
// same test runs as root, as root without DAC override and as an unprivileged user.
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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 240_000 });

const FIX = resolve("tests/fixtures/locked/S-034");
const S029 = resolve("tests/fixtures/locked/S-029");
const CLI = resolve("dist/cli.js");
const ID = `sha256:${"c3".repeat(32)}`;
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const TEST_CMD =
  "node --test --import ./setup.mjs --test-reporter=junit --test-reporter-destination={report} {files}";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s034s-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const STATE = join(scratch, "docker-state");
const BIN = join(scratch, "docker-bin");
for (const d of [STATE, BIN]) mkdirSync(d);
copyFileSync(join(FIX, "docker.mjs"), join(BIN, "docker.mjs"));
// The locked stub, except that:
// - `rm` fails for a container whose files are S-302's (the ones whose command hangs below) and
//   whose name ends with $S034_STUCK: it stays listed, as a container that docker cannot remove;
// - with $S034_LATE set, `kill` returns before the container ends, so the client is still
//   attached when the scorer's time limit ends it (Docker's `kill` only sends the signal).
writeFileSync(
  join(BIN, "docker"),
  `#!/bin/sh
if [ "$1" = kill ] && [ -n "$S034_LATE" ]; then exit 0; fi
if [ "$1" = run ]; then case "$*" in *"/S-302/"*) touch "$STUB_DOCKER_STATE/slow-$3";; esac; fi
if [ "$1" = rm ] && [ -n "$S034_STUCK" ] && [ -e "$STUB_DOCKER_STATE/slow-$3" ]; then
  case "$3" in *"$S034_STUCK") STUB_FAIL=rm; export STUB_FAIL;; esac
fi
exec '${process.execPath}' '${join(BIN, "docker.mjs")}' "$@"
`,
);
chmodSync(join(BIN, "docker"), 0o755);
const FAKE = join(scratch, "fake-ids.mjs");
writeFileSync(
  FAKE,
  "const u = Number(process.env.S034_UID), g = Number(process.env.S034_GID);\n" +
    "process.getuid = () => u;\nprocess.getgid = () => g;\n",
);

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const read = (p: string) => readFileSync(p, "utf8");
let count = 0;

function envFor(log: string, extra: Record<string, string>) {
  const keep = Object.entries(process.env).filter(
    ([k]) => !k.startsWith("GIT_") && !/^(ANTHROPIC_BASE_URL|HTTPS?_PROXY|NO_PROXY)$/.test(k),
  );
  return {
    ...Object.fromEntries(keep),
    ...GIT_ENV,
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@example.invalid",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@example.invalid",
    LANG: "C.UTF-8",
    PATH: `${BIN}:${process.env.PATH}`,
    STUB_DOCKER_LOG: log,
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify({ "bench:p": ID }),
    ...extra,
  } as NodeJS.ProcessEnv;
}

/** A replica as S-029's tests build it, with an image digest and honest runs. */
function replica(before = "") {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(S029, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  const cmd = JSON.stringify(before + TEST_CMD);
  writeFileSync(yaml, read(yaml).replace(`test_command: ${TEST_CMD}`, `test_command: ${cmd}`));
  const dir = join(root, "replica");
  const ws = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  mkdirSync(ws, { recursive: true });
  const env = envFor(join(scratch, "git.log"), {});
  const g = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: ws,
      env: { ...env, GIT_DIR: gitDir, GIT_WORK_TREE: ws },
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  spawnSync("git", ["init", "--bare", "-q", gitDir], { env });
  const commit = (m: string) => {
    g("add", "-A");
    g("commit", "-q", "--allow-empty", "--no-verify", "-m", m);
    return g("rev-parse", "HEAD");
  };
  cpSync(join(S029, "pinned"), ws, { recursive: true });
  cpSync(join(S029, "sprint"), ws, { recursive: true });
  writeFileSync(join(ws, ".sprint/ledger.jsonl"), '{"kind":"start","at":"2026-12-03T10:00:00Z"}\n');
  const start0 = commit("prepared start");
  const deps = join(dir, "deps");
  cpSync(join(S029, "deps"), deps, { recursive: true });
  const depFiles = readdirSync(deps, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(deps, f)).isFile())
    .sort();
  const prepare = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: {
      workspace: {},
      deps: Object.fromEntries(depFiles.map((f) => [f, sha256(readFileSync(join(deps, f)))])),
      governance: {},
    },
    image_digest: ID,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  const edits: Record<string, Record<string, string>> = {
    "S-301": { "src/mul.js": "export const mul = (a, b) => a * b;\n" },
    "S-302": { "src/div.js": "export const div = (a, b) => a / b;\n" },
    "S-303": {},
  };
  let previous = start0;
  for (const [id, files] of Object.entries(edits)) {
    g("reset", "-q", "--soft", previous);
    const story = read(join(bench, "stories", `${id}.md`));
    writeFileSync(join(ws, "TASKS.md"), story);
    mkdirSync(join(ws, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(ws, ".sprint/stories", `${id}.md`),
      story.replace("status: backlog", "status: in_progress"),
    );
    cpSync(join(bench, "given", id), join(ws, "given", id), { recursive: true });
    const start = commit(`start ${id}`);
    previous = start;
    for (const [path, text] of Object.entries(files)) {
      rmSync(join(ws, path), { force: true });
      mkdirSync(dirname(join(ws, path)), { recursive: true });
      writeFileSync(join(ws, path), text);
    }
    const boundary = commit(`boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, boundary);
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const result = `${JSON.stringify({ type: "result", is_error: false, result: "Done." })}\n`;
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
      models: {},
      tokens: null,
      cost_usd: null,
      ledger_run: true,
      review: null,
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  chmodSync(dir, 0o700);
  return { dir, bench };
}

/** `spl bench score`, as the test's own user, with the uid and gid it reads set. */
function score(
  r: ReturnType<typeof replica>,
  ids: [number, number],
  more: string[],
  extra: Record<string, string> = {},
) {
  const log = join(scratch, `docker-${count++}.jsonl`);
  const args = ["bench", "score", r.dir, "--benchmark", r.bench];
  const res = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(FAKE).href, CLI, ...args, ...more],
    {
      encoding: "utf8",
      env: envFor(log, { S034_UID: String(ids[0]), S034_GID: String(ids[1]), ...extra }),
      timeout: 200_000,
    },
  );
  const calls = existsSync(log)
    ? read(log)
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as { argv: string[] })
    : [];
  return { code: res.status, out: `${res.stdout}${res.stderr}`, calls };
}

describe("S-034 AC2 and AC4 (strict): non-root, removed on a timeout, the same lines", () => {
  it("never starts a scoring container as root when the scorer's uid and gid are root's", () => {
    const r = replica();
    const s = score(r, [0, 0], ["--container", "bench:p"]);
    const runs = s.calls.filter((c) => c.argv[0] === "run");
    for (const c of runs) {
      const user = c.argv[c.argv.indexOf("--user") + 1] ?? "";
      expect(c.argv).toContain("--user");
      expect(user.split(":").map(Number), user).not.toContain(0);
    }
    // Refused or run as another user: either way, no line comes from a container run as root.
    if (runs.length === 0) {
      expect(s.code, s.out).toBe(1);
      expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
    }
  });

  it("does not end a scoring as done while a later story's timed-out container is still listed", () => {
    // Only the S-302 boundary's test commands (and S-303's holdout run, which holds S-302's
    // holdout file) hang; S-302's first one that hangs cannot be removed.
    const r = replica('case "$(echo {files})" in *S-302*) sleep 60;; esac; ');
    const more = ["--container", "bench:p", "--timeout", "10"];
    const s = score(r, [4242, 4242], more, { S034_STUCK: "-score-S-302" });
    const all = s.calls;
    const stuck = all.find(
      (c) =>
        c.argv[0] === "run" &&
        /-score-S-302$/.test(c.argv[2] ?? "") &&
        (c.argv.at(-1) ?? "").includes("/S-302/"),
    );
    // The time limit was reached in an S-302 container, after earlier stories were scored.
    expect(stuck, s.out).toBeDefined();
    expect(all.some((c) => c.argv[0] === "run" && /-score-S-301$/.test(c.argv[2] ?? ""))).toBe(
      true,
    );
    const left = readdirSync(STATE).filter((n) => /-score-.*\.json$/.test(n));
    expect(left.length).toBeGreaterThan(0);
    // A container outlived its run: the scoring must not succeed or write the results.
    expect(s.code, s.out).not.toBe(0);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
    for (const n of readdirSync(STATE)) rmSync(join(STATE, n), { force: true });
  });

  it("gives the same lines with and without --container when the time limit ends a run", () => {
    // S-301's visible runs hang; the time limit ends them in both modes.
    const r = replica('case "$(echo {files})" in *given/S-301/*) sleep 60;; esac; ');
    const lines = () =>
      read(join(r.dir, "results.jsonl"))
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => {
          const { scored_in: _, ...rest } = JSON.parse(l);
          return rest;
        });
    const timeout = ["--timeout", "5"];
    const c = score(r, [4242, 4242], ["--container", "bench:p", ...timeout], { S034_LATE: "1" });
    expect(c.code, c.out).toBe(0);
    const container = lines();
    const h = score(r, [4242, 4242], ["--stub-agent-on-host", ...timeout]);
    expect(h.code, h.out).toBe(0);
    expect(container).toEqual(lines());
    expect(container[0]?.layers?.visible_as_given).toBe("fail");
    for (const n of readdirSync(STATE)) rmSync(join(STATE, n), { force: true });
  });
});
