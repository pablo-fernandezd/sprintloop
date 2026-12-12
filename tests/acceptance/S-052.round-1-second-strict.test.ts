// Stricter acceptance tests for S-052, round 1, second-model review (ADR 0008).
// They assert only what the criteria and the Refinement already require, by running single steps
// of bench/actions/spl-bench.yml with bash against stub commands: no Docker, no network, no key.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

type Step = { name?: string; run?: string; if?: string | boolean; env?: Record<string, unknown> };
type Workflow = { jobs: Record<string, { steps: Step[] }> };

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function step(job: string, name: RegExp): Step {
  const w = parse(readFileSync(join(ROOT, "bench/actions/spl-bench.yml"), "utf8")) as Workflow;
  const found = w.jobs[job].steps.filter((s) => name.test(s.name ?? ""));
  expect(found, `one step of ${job} named ${name}`).toHaveLength(1);
  return found[0];
}

type Run = { status: number | null; out: string; dir: string; temp: string };

/** Runs a step's script as GitHub does (bash -e -o pipefail) in a fresh workspace with stubs. */
function runStep(
  s: Step,
  stubs: Record<string, string>,
  opts: {
    env?: Record<string, string>;
    setup?: (temp: string, ws: string) => void;
    sub?: string;
  } = {},
): Run {
  const dir = mkdtempSync(join(tmpdir(), "spl-strict-"));
  made.push(dir);
  const bin = join(dir, "bin");
  const temp = join(dir, "temp");
  const ws = join(dir, "ws");
  for (const d of [bin, temp, ws]) mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  opts.setup?.(temp, ws);
  const own = Object.fromEntries(
    Object.entries(s.env ?? {}).filter(([, v]) => typeof v === "string" && !v.includes("${{")),
  );
  writeFileSync(join(dir, "step.sh"), s.run ?? "");
  const r = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-e", "-o", "pipefail", join(dir, "step.sh")],
    {
      cwd: opts.sub ? join(ws, opts.sub) : ws,
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: dir,
        RUNNER_TEMP: temp,
        GITHUB_WORKSPACE: ws,
        SPL_IMAGE: "img:t",
        SPL_BENCH_MODEL: "model-a",
        ...GIT_ENV,
        ...own,
        ...opts.env,
      },
    },
  );
  return { status: r.status, out: `${r.stdout}${r.stderr}`, dir, temp };
}

describe("AC5: runner.json takes each field from its source", () => {
  it("reads the CPU count, MemTotal, both Docker versions, the image ID and the CLI's version", () => {
    const r = runStep(step("sprint", /^Record the runner/), {
      nproc: "echo 7",
      docker: `case "$*" in
  *"claude --version"*) echo "9.9.9 (stub CLI)" ;;
  "version --format {{.Client.Version}}") echo client-1.1 ;;
  "version --format {{.Server.Version}}") echo server-2.2 ;;
  "image inspect --format {{.Id}} img:t") echo sha256:feedbeef ;;
  *) echo "wrong source: $*" ;;
esac`,
    });
    expect(r.status, r.out).toBe(0);
    const json = JSON.parse(readFileSync(join(r.temp, "spl-artifact/runner.json"), "utf8"));
    const kb = Number(/^MemTotal:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1]);
    expect(json).toEqual({
      runner_label: "ubuntu-24.04",
      cpus: 7,
      memory_bytes: kb * 1024,
      docker_client: "client-1.1",
      docker_server: "server-2.2",
      image_id: "sha256:feedbeef",
      cli_version: "9.9.9 (stub CLI)",
    });
  });
});

describe("AC3: cost.json", () => {
  const cost = (lines: unknown[]) => {
    const s = step("live-check", /^Record the story's cost/);
    const r = runStep(
      s,
      {},
      {
        setup: (temp) => {
          mkdirSync(join(temp, "spl-replica"));
          mkdirSync(join(temp, "spl-artifact"));
          writeFileSync(
            join(temp, "spl-replica/results.jsonl"),
            `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
          );
        },
      },
    );
    expect(r.status, r.out).toBe(0);
    return JSON.parse(readFileSync(join(r.temp, "spl-artifact/cost.json"), "utf8"));
  };
  const role = (cost_usd: number | null) => ({ runs: 1, tokens: null, cost_usd });

  it("is recorded also after a failed step, so that a run that stopped keeps its cost", () => {
    expect(String(step("live-check", /^Record the story's cost/).if)).toContain("always()");
  });

  it("is null, never a smaller sum, where one role's or the line's cost is unknown", () => {
    const c = cost([
      {
        story: "S-001",
        cost_usd: 1,
        review: { writer: role(1), reviewer: role(null), rework: role(0.5) },
      },
      { story: "S-002", cost_usd: null, review: null },
      { story: "S-003", cost_usd: 0.25, review: null },
      {
        story: "S-004",
        cost_usd: 9,
        review: { writer: role(0.5), reviewer: role(0.25), rework: role(0.125) },
      },
    ]);
    expect(c.stories).toEqual([
      { story: "S-001", cost_usd: null },
      { story: "S-002", cost_usd: null },
      { story: "S-003", cost_usd: 0.25 },
      { story: "S-004", cost_usd: 0.875 },
    ]);
    expect(c.total_usd).toBeNull();
  });

  it("sums the stories when every cost is known", () => {
    const c = cost([
      { story: "S-001", cost_usd: 1, review: null },
      {
        story: "S-002",
        cost_usd: 1,
        review: { writer: role(0.5), reviewer: role(0.25), rework: role(0.125) },
      },
    ]);
    expect(c.total_usd).toBe(1.875);
  });
});

describe("AC3: the live check's steps fail when a check fails", () => {
  const score = (scoreRc: number, validateRc: number) =>
    runStep(
      step("live-check", /^Live check of the scoring container/),
      {
        docker: "echo sha256:x",
        spl: `case "$2" in score) exit ${scoreRc} ;; validate) exit ${validateRc} ;; esac`,
      },
      {
        env: { SPL_BENCHMARK: "b" },
        setup: (temp) => {
          mkdirSync(join(temp, "spl-replica"));
          writeFileSync(join(temp, "spl-replica/prepare.json"), '{"image_digest":"sha256:x"}');
          writeFileSync(join(temp, "spl-replica/results.jsonl"), '{"scored_in":"container"}\n');
        },
      },
    );

  it("fails the scoring step when score --container fails, or when validate --replica fails", () => {
    expect(score(0, 0).status).toBe(0);
    expect(score(1, 0).status).not.toBe(0);
    expect(score(0, 1).status).not.toBe(0);
  });

  const stories = (n: number) =>
    runStep(
      step("live-check", /^Check that the benchmark sprint has one story/),
      { spl: "exit 0" },
      {
        env: { SPL_BENCHMARK: "b" },
        sub: "sprintloop",
        setup: (_temp, ws) => {
          mkdirSync(join(ws, "sprintloop"));
          symlinkSync(join(ROOT, "node_modules"), join(ws, "sprintloop/node_modules"));
          mkdirSync(join(ws, "benchmark-repo/b"), { recursive: true });
          const list = Array.from({ length: n }, (_, i) => `  - id: S-00${i + 1}`).join("\n");
          writeFileSync(
            join(ws, "benchmark-repo/b/benchmark.yaml"),
            n ? `stories:\n${list}\n` : "stories: []\n",
          );
        },
      },
    );

  it("runs a benchmark sprint of exactly one story: none and two are refused", () => {
    expect(stories(1).status).toBe(0);
    expect(stories(0).status).not.toBe(0);
    expect(stories(2).status).not.toBe(0);
  });
});

describe("AC1: the records", () => {
  it("copies a manifest only from a runs/ entry named S-NNN", () => {
    const r = runStep(
      step("sprint", /^Collect the records/),
      {},
      {
        setup: (temp) => {
          for (const name of ["S-001", "S-abc", "S-1x", "Sx", "S-"]) {
            mkdirSync(join(temp, "spl-replica/runs", name), { recursive: true });
            writeFileSync(join(temp, "spl-replica/runs", name, "manifest.json"), "{}");
          }
        },
      },
    );
    expect(r.status, r.out).toBe(0);
    expect(readdirSync(join(r.temp, "spl-artifact/runs"))).toEqual(["S-001"]);
  });

  it("writes the summary as Markdown for the study's model", () => {
    const r = runStep(
      step("sprint", /^spl bench summary --model/),
      { spl: 'echo "$@"' },
      { setup: (temp) => mkdirSync(join(temp, "spl-artifact"), { recursive: true }) },
    );
    expect(r.status, r.out).toBe(0);
    const text = readFileSync(join(r.temp, "spl-artifact/summary.md"), "utf8");
    expect(text).toContain("--format md");
    expect(text).toContain("--model model-a");
  });
});

describe("AC3: the proxy's live check", () => {
  const proxyStep = () => {
    const r = runStep(step("live-check", /^Live check of the proxy/), {
      sleep: "exit 0",
      curl: "echo 000",
      ip: 'echo "    inet6 fe80::1/64 scope link"',
      python3: 'echo "python3 $* in $(pwd) with $(ls -A | wc -l) entries" >> "$RUNNER_TEMP/calls"',
      docker: `calls="$RUNNER_TEMP/calls"; printf 'docker %s\n' "$(echo "$*" | tr '\\n' ' ')" >> "$calls"
case "$*" in
  "logs spl-live-proxy"*)
    n=$(cat "$calls.n" 2> /dev/null || echo 0); echo $((n + 1)) > "$calls.n"
    [ "$n" -ge 2 ] && echo "listening 8080" ;;
  "network inspect -f {{(index .IPAM.Config 0).Gateway}}"*) echo 172.30.0.1 ;;
  "network inspect -f {{.Id}}"*) echo abcdef0123456789abcdef ;;
  "inspect -f"*) echo 172.30.0.2 ;;
esac
exit 0`,
    });
    expect(r.status, r.out).toBe(0);
    return readFileSync(join(r.temp, "calls"), "utf8");
  };

  it("serves an empty folder on every address, and waits for the proxy before the egress network", () => {
    const log = proxyStep();
    expect(log).toMatch(/^python3 -m http\.server 8999 --bind 0\.0\.0\.0 in \S+ with 0 entries$/m);
    const lines = log.split("\n");
    const connect = lines.findIndex((l) =>
      l.startsWith("docker network connect spl-live-egress spl-live-proxy"),
    );
    expect(connect).toBeGreaterThan(-1);
    expect(
      lines.slice(0, connect).filter((l) => l.startsWith("docker logs spl-live-proxy")).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("probes the host's listener at the gateway, the metadata address and a public IP, never pulling", () => {
    const log = proxyStep();
    const runs = log.split("\n").filter((l) => l.startsWith("docker run "));
    expect(runs.length).toBeGreaterThanOrEqual(7);
    for (const l of runs) expect(l).toContain("--pull=never");
    const probe = runs.find((l) => l.includes("8999"));
    expect(probe).toBeDefined();
    expect(probe).toContain("--network=spl-live-internal");
    expect(probe).toContain("--dns=192.0.2.1");
    expect(probe).toContain('"http://$0:8999/"');
    expect(probe).toContain("169.254.169.254");
    expect(probe).toContain("1.1.1.1");
    expect(probe).toContain("172.30.0.1 fe80::1");
  });
});
