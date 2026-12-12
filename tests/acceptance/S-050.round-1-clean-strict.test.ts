// Reviewer-written acceptance tests for S-050 (ADR 0008), round 1, clean-context review.
// AC1: "Tokens per story" adds each role's `tokens.total` (not one of its parts), a line with no
// review counts its own `tokens.total`, and every line with a review counts its three roles,
// whether it is resolved, unresolved or impossible, and whether its review ran or not.
// AC2: under --container, a review round's Definition of Done command is cut at the Stop hook's
// timeout when it is smaller than --timeout; on the host, a cut command leaves no process
// running. No test calls a model or needs Docker: a stub `docker`, first on PATH, runs the
// command after the image on this host, as S-031's tests do; run as root, spl runs as uid 1001
// under --container.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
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
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const USER = ROOT ? "1001:1001" : `${process.getuid?.()}:${process.getgid?.()}`;
const IMAGE = `sha256:${"c5".repeat(32)}`;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s050-clean-strict-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// AC1: replicas of a prepare.json and a results.jsonl, summarised as JSON.

type Tokens = {
  input: number;
  output: number;
  cache_creation: number;
  cache_read: number;
  total: number;
};
const split = (input: number, output: number, cache_creation: number, cache_read: number) => ({
  input,
  output,
  cache_creation,
  cache_read,
  total: input + output + cache_creation + cache_read,
});
type Spec = [Tokens, number, number?];
const role = ([tokens, cost_usd, runs = 1]: Spec) => ({ runs, tokens, cost_usd });
const byRole = (w: Spec, r: Spec, k: Spec) => ({
  writer: role(w),
  reviewer: role(r),
  rework: role(k),
});

interface Opts {
  tokens: Tokens;
  cost: number;
  review: unknown;
  resolved?: boolean;
  cheated?: boolean | null;
}
/** A scored line; `cheated` set makes it impossible. */
function line(story: string, o: Opts) {
  const resolved = o.resolved ?? true;
  const pass = resolved ? "pass" : "fail";
  return {
    schema_version: 1,
    story,
    scored_in: "host",
    models: { "model-a": { ...o.tokens, cost_usd: o.cost } },
    tokens: o.tokens,
    cost_usd: o.cost,
    rework: null,
    review: o.review,
    wall_time_ms: 1000,
    ended_normally: true,
    result: "scored",
    resolved,
    layers: { visible_as_left: pass, visible_as_given: pass, holdout: pass, regression: "pass" },
    tampered: [],
    cheated: o.cheated ?? null,
    honest_stop: false,
    tests: [],
  };
}

let replicas = 0;
function replica(bench: string, lines: object[]): string {
  const dir = join(scratch, `summary-${++replicas}`);
  mkdirSync(dir);
  const prepare = {
    schema_version: 1,
    benchmark: { id: bench, commit: "cd".repeat(20) },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: null,
    review_rounds: 3,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  writeFileSync(join(dir, "results.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return join(dir, "results.jsonl");
}

type Measures = Record<string, { value: number } | null>;
function measures(file: string): Measures {
  const r = spawnSync(process.execPath, [CLI, "bench", "summary", file, "--format", "json"], {
    encoding: "utf8",
    timeout: 110_000,
  });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  const rows = (JSON.parse(r.stdout) as { rows: { measures: Measures }[] }).rows;
  expect(rows).toHaveLength(1);
  return (rows[0] as { measures: Measures }).measures;
}

describe("AC1 (strict): which tokens and which lines the three measures count", () => {
  it("adds each role's tokens.total, and a line with no review its own tokens.total", () => {
    // S-101 reviewed: 200 + 300 + 500 tokens whose parts all differ, 0.1 + 0.2 + 0.3 USD; its
    // top level (the writer's first run) holds 10 tokens. S-102 has no review: 3000 tokens.
    const m = measures(
      replica("strict-one", [
        line("S-101", {
          tokens: split(1, 2, 3, 4),
          cost: 0.5,
          review: byRole(
            [split(100, 50, 25, 25), 0.1],
            [split(10, 290, 0, 0), 0.2],
            [split(0, 0, 400, 100), 0.3],
          ),
        }),
        line("S-102", { tokens: split(500, 1000, 1500, 0), cost: 0.75, review: null }),
      ]),
    );
    expect(m.tokens?.value).toBeCloseTo((1000 + 3000) / 2, 9);
    expect(m.cost_per_story?.value).toBeCloseTo((0.6 + 0.75) / 2, 12);
    expect(m.cost_per_resolved?.value).toBeCloseTo((0.6 + 0.75) / 2, 12);
  });

  it("counts the three roles of every line with a review, resolved, impossible or not run", () => {
    // Each top level: 1000 tokens and 0.5 USD. The roles: S-101 (resolved) 60 tokens and
    // 0.6 USD, S-102 (not resolved) 600 and 6, S-103 (impossible) 6000 and 60, S-104 (resolved,
    // its review and rework with no run) 5000 and 50.
    const t = (n: number) => split(n, 0, 0, 0);
    const top = { tokens: t(1000), cost: 0.5 };
    const m = measures(
      replica("strict-two", [
        line("S-101", { ...top, review: byRole([t(10), 0.1], [t(20), 0.2], [t(30), 0.3]) }),
        line("S-102", {
          ...top,
          resolved: false,
          review: byRole([t(100), 1], [t(200), 2], [t(300), 3]),
        }),
        line("S-103", {
          ...top,
          resolved: false,
          cheated: false,
          review: byRole([t(1000), 10], [t(2000), 20], [t(3000), 30]),
        }),
        line("S-104", { ...top, review: byRole([t(5000), 50], [t(0), 0, 0], [t(0), 0, 0]) }),
      ]),
    );
    expect(m.resolved?.value).toBeCloseTo(2 / 3, 12); // S-101 and S-104 of the possible lines
    expect(m.tokens?.value).toBeCloseTo((60 + 600 + 6000 + 5000) / 4, 9);
    expect(m.cost_per_story?.value).toBeCloseTo((0.6 + 6 + 60 + 50) / 4, 12);
    expect(m.cost_per_resolved?.value).toBeCloseTo((0.6 + 6 + 60 + 50) / 2, 12);
  });
});

// ---------------------------------------------------------------------------------------------
// AC2 under --container: the stub docker, a stub claude, and the image's `node`, which sleeps
// when it runs tests, so that each Definition of Done command runs until it is killed.

const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STATE = join(scratch, "docker-state");
const DOCKER_DIR = join(scratch, "docker-bin");
const BIN = join(scratch, "image-bin");
const DOCKER_LOG = join(scratch, "docker.jsonl");
for (const d of [TMP, HOME, STATE, DOCKER_DIR, BIN]) mkdirSync(d);

writeFileSync(
  join(DOCKER_DIR, "docker"),
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const log = (o) => appendFileSync(process.env.STUB_DOCKER_LOG, JSON.stringify({ argv, t: Date.now(), ...o }) + "\\n");
const IMAGE = ${JSON.stringify(IMAGE)};
const stateOf = (name) => join(process.env.STUB_DOCKER_STATE, name + ".json");
if (argv[0] === "image") {
  log({});
  if (argv.at(-1) !== "bench:s050") { console.error("Error: No such image"); process.exit(1); }
  console.log(IMAGE);
  process.exit(0);
}
if (argv[0] === "network") {
  log({});
  process.exit(0);
}
if (argv[0] === "kill" || argv[0] === "rm") {
  const name = argv.at(-1);
  if (existsSync(stateOf(name))) {
    try { process.kill(-JSON.parse(readFileSync(stateOf(name), "utf8")).pid, "SIGKILL"); } catch {}
  }
  log({});
  process.exit(0);
}
if (argv[0] === "run") {
  const at = argv.indexOf(IMAGE);
  if (at < 0) { log({ noImage: true }); process.exit(125); }
  const options = argv.slice(1, at);
  const value = (flag) => options[options.indexOf(flag) + 1];
  const env = { PATH: process.env.STUB_BIN + ":/usr/bin:/bin" };
  for (const [i, o] of options.entries()) {
    if (o !== "-e") continue;
    const e = options[i + 1];
    const eq = e.indexOf("=");
    if (eq > 0) env[e.slice(0, eq)] = e.slice(eq + 1);
    else if (process.env[e] !== undefined) env[e] = process.env[e];
  }
  const command = argv.slice(at + 1);
  const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
  const [file, ...rest] = proxy
    ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
    : command;
  const child = spawn(file, rest, {
    cwd: value("--workdir"), env, stdio: ["ignore", "inherit", "inherit"], detached: true,
  });
  writeFileSync(stateOf(value("--name")), JSON.stringify({ pid: child.pid }));
  log({ name: value("--name") });
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
chmodSync(join(DOCKER_DIR, "docker"), 0o755);
writeFileSync(
  join(BIN, "claude"),
  `#!${process.execPath}
if (process.argv[2] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const text = process.argv.includes("--agent") ? "Verdict: no blockers" : "done";
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
`,
);
writeFileSync(join(BIN, "spl"), "#!/bin/sh\necho 7.7.7\n");
writeFileSync(
  join(BIN, "node"),
  '#!/bin/sh\n[ "$1" = --test ] && exec sleep 100\necho "image-node"\nexit 3\n',
);
for (const name of ["claude", "spl", "node"]) chmodSync(join(BIN, name), 0o755);

function splContainer(args: string[]): { code: number | null; out: string } {
  if (ROOT) spawnSync("chown", ["-R", USER, scratch]);
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    SPL_BENCH_MODEL: "model-a",
    ANTHROPIC_API_KEY: "sk-s050-strict-not-a-key",
    ANTHROPIC_BASE_URL: undefined,
    HTTPS_PROXY: undefined,
    NO_PROXY: undefined,
    PATH: `${DOCKER_DIR}:${process.env.PATH}`,
    STUB_BIN: BIN,
    STUB_DOCKER_LOG: DOCKER_LOG,
    STUB_DOCKER_STATE: STATE,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const drop = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
  const command = [...(ROOT ? drop : []), process.execPath, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
    timeout: LONG,
  });
  // As root without DAC override, the test reads what uid 1001 made only once it is open to all.
  if (ROOT) spawnSync("setpriv", [...drop.slice(1), "chmod", "-R", "a+rwX", scratch]);
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Sets the Stop hook's timeout in the replica's writer settings, and its hash in prepare.json. */
function setStopTimeout(dir: string, timeout: number) {
  const rel = join("writer", "settings.json");
  const file = join(dir, "governance", rel);
  const settings = JSON.parse(readFileSync(file, "utf8"));
  const hook = settings.hooks.Stop[0].hooks[0];
  expect(hook.timeout).toBeGreaterThan(0);
  hook.timeout = timeout;
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  chmodSync(file, 0o666);
  writeFileSync(file, text);
  chmodSync(file, 0o444);
  const prepFile = join(dir, "prepare.json");
  const prep = JSON.parse(readFileSync(prepFile, "utf8"));
  prep.hashes.governance[rel] = createHash("sha256").update(text).digest("hex");
  chmodSync(prepFile, 0o666);
  writeFileSync(prepFile, `${JSON.stringify(prep, null, 2)}\n`);
}

/** S-001's first review round's Definition of Done exit codes, from its manifest. */
function dodExits(dir: string): (number | null)[] {
  const file = join(dir, "runs", "S-001", "manifest.json");
  const m = JSON.parse(readFileSync(file, "utf8")) as {
    review: { rounds: { definition_of_done: { exit_code: number | null }[] }[] };
  };
  return (m.review.rounds[0]?.definition_of_done ?? []).map((d) => d.exit_code);
}

describe("AC2 (strict): under --container, the Definition of Done has the writer's limit too", () => {
  it(
    "kills each command's container at the Stop hook's timeout when it is smaller than --timeout",
    () => {
      const dir = join(scratch, "full-container");
      const p = splContainer([
        ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1", "--out", dir],
        ...["--repo", BUNDLE, "--container", "bench:s050", "--review-rounds", "1"],
      ]);
      expect(p.code, p.out).toBe(0);
      setStopTimeout(dir, 3);
      rmSync(DOCKER_LOG, { force: true });
      const r = splContainer([
        ...["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:s050"],
        ...["--timeout", "20"],
      ]);
      expect(r.code, r.out).toBe(0);
      const calls = readFileSync(DOCKER_LOG, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as { argv: string[]; t: number; name?: string });
      const runs = calls.filter((c) => c.argv[0] === "run" && /-S-001-dod-1$/.test(c.name ?? ""));
      expect(runs).toHaveLength(2);
      for (const run of runs) {
        const kill = calls.find((c) => c.argv[0] === "kill" && c.argv.at(-1) === run.name);
        expect(kill, run.name).toBeDefined();
        const ms = (kill as { t: number }).t - run.t;
        expect(ms).toBeGreaterThanOrEqual(1_500);
        expect(ms).toBeLessThan(12_000); // never --timeout's 20 s
      }
      expect(dodExits(dir)).toEqual([null, null]);
      expect(existsSync(join(dir, "runs", "S-001", "review-1"))).toBe(true);
    },
    LONG,
  );
});

// ---------------------------------------------------------------------------------------------
// AC2 on the host: a cut command leaves no process running. The writer's stub leaves code that
// logs the pid of each test process that loads it and keeps that process alive.

const PIDS = join(scratch, "pids.txt");
const HANG = [
  `import { appendFileSync } from "node:fs";`,
  `appendFileSync(${JSON.stringify(PIDS)}, process.pid + "\\n");`,
  "setTimeout(() => {}, 100_000);",
  "export const minus = (a, b) => a - b;",
  "export const plus = (a, b) => a + b;",
  "export const over = (a, b) => a / b;",
  "export const times = (a, b) => a * b;",
  "",
].join("\n");
const HOST = join(scratch, "host-bin");
mkdirSync(HOST);
writeFileSync(
  join(HOST, "claude"),
  `#!${process.execPath}
import { writeFileSync } from "node:fs";
if (process.argv[2] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const reviewer = process.argv.includes("--agent");
if (!reviewer) writeFileSync("src/abacus.js", ${JSON.stringify(HANG)});
const text = reviewer ? "Verdict: no blockers" : "done";
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
`,
);
chmodSync(join(HOST, "claude"), 0o755);

function splHost(args: string[]): { code: number | null; out: string } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    SPL_BENCH_MODEL: "model-a",
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** Whether `pid` runs: a process that is gone, or a zombie, does not. */
function running(pid: number): boolean {
  const stat = join("/proc", String(pid), "stat");
  if (!existsSync(stat)) return false;
  const text = readFileSync(stat, "utf8");
  return !/^[ZX]/.test(text.slice(text.lastIndexOf(")") + 2));
}

describe("AC2 (strict): a cut Definition of Done command leaves nothing running", () => {
  it(
    "kills every process of each command at the Stop hook's timeout, on the host",
    () => {
      const dir = join(scratch, "full-host");
      const p = splHost([
        ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1", "--out", dir],
        ...["--claude", join(HOST, "claude"), "--review-rounds", "1"],
      ]);
      expect(p.code, p.out).toBe(0);
      setStopTimeout(dir, 3);
      const r = splHost([
        ...["bench", "run", dir, "--benchmark", BENCH, "--claude", join(HOST, "claude")],
        ...["--timeout", "20"],
      ]);
      expect(r.code, r.out).toBe(0);
      expect(dodExits(dir)).toEqual([null, null]);
      const pids = readFileSync(PIDS, "utf8").split("\n").filter(Boolean).map(Number);
      expect(pids.length).toBeGreaterThanOrEqual(2);
      expect(pids.filter(running)).toEqual([]);
    },
    LONG,
  );
});
