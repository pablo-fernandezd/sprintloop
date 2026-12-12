// Stricter acceptance tests for S-052, written by the pull request's clean-context reviewer
// (round 1) under docs/adr/0008-reviewers-may-strengthen-the-oracle.md. They assert only what the
// criteria already require:
// - AC5: runner.json holds the runner's own CPU count and memory and the ID of the image that
//   build.sh built, not a constant, another unit or another image's ID;
// - AC3: the live check records the built image's ID and OS (#131 item 1); runs every step of
//   docs/bench/container.md's live check under the proxy (1 to 6, with the host's listener on an
//   empty folder, the key passed by name only) and under the scoring container (1 to 4); records
//   the image ID that prepare.json holds next to the image's; and records the story's cost after a
//   failed step too, null when a role's cost is unknown.
//
// Nothing here runs Docker, the model API or the network: each step's `run:` script runs with bash
// in a temporary folder, with stub `docker`, `python3`, `curl`, `ip`, `nproc` and `spl` on PATH that
// record their arguments. The fake key is assembled at run time. No model is named.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOW = join(resolve("."), "bench/actions/spl-bench.yml");
const FAKE_KEY = ["sk", "ant", "FAKE", "s052strict", "abcdefghijklmnopqrstuvwxyz0123456789"].join(
  "-",
);
const BUILT_ID = `sha256:${"5e".repeat(32)}`;
const RECORDED_ID = `sha256:${"7a".repeat(32)}`;

type Step = {
  if?: unknown;
  run?: string;
  env?: Record<string, unknown>;
  "working-directory"?: string;
};
type Job = { "runs-on"?: unknown; env?: Record<string, unknown>; steps: Step[] };
type Entry = { name: string; args: string[]; cwd: string; listing?: string[] };

const STUB = String.raw`
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [name, ...args] = process.argv.slice(2);
const env = process.env;
const entry = { name, args, cwd: process.cwd() };
if (name === "python3") entry.listing = readdirSync(process.cwd());
appendFileSync(env.STUB_LOG, JSON.stringify(entry) + "\n");
const opt = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ""; };
const fmt = opt("--format") || opt("-f");
const out = (text) => process.stdout.write(text + "\n");
const built = () => existsSync(env.STUB_BUILT_FILE) ? readFileSync(env.STUB_BUILT_FILE, "utf8") : "";
if (name === "nproc") out("37");
if (name === "ip") out("    inet6 fe80::1/64 scope link");
if (name === "curl") out("403");
if (name === "docker") {
  const [sub, sub2] = args;
  const image = args[args.length - 1];
  if (sub === "version") out(fmt.includes("Server") ? "72.2.2" : "71.1.1");
  else if (sub === "image" && sub2 === "inspect") {
    const id = image === built() ? env.STUB_ID : "sha256:" + "0".repeat(64);
    out(fmt.includes(".Os") ? id + " linux/amd64" : id);
  }
  else if (sub === "info") out("overlay2 []");
  else if (sub === "logs") out("listening 8080");
  else if (sub === "network" && sub2 === "inspect") out(fmt.includes("Gateway") ? "172.30.0.1" : "0123456789abcdef0123");
  else if (sub === "inspect") {
    if (fmt.includes("spl-live-egress")) out("172.31.0.9");
    else if (fmt.includes("spl-live-internal")) out("172.30.0.2");
    else out("/" + image + " none [] 1001:1001 [stub-env]");
  } else if (sub === "ps") {
    if (!args.includes("-a")) out("spl-bench-x-score-S-001");
  } else if (sub === "run") {
    if (args.includes("claude") && args.includes("--version")) out(args.includes(built()) ? "9.8.7" : "0.0.0");
    else if (args.includes("-d")) out("c0ffee");
    else out("probe");
  }
}
if (name === "spl" && args[1] === "score") {
  // A scoring container runs until the live check's watcher has inspected it.
  const until = Date.now() + 10000;
  while (Date.now() < until && !readFileSync(env.STUB_LOG, "utf8").includes('"inspect","-f"')) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  writeFileSync(join(args[2], "results.jsonl"), JSON.stringify({ story: "S-001", scored_in: "container" }) + "\n");
}
`;

let SCRATCH = "";
let STUBS = "";

beforeAll(() => {
  SCRATCH = mkdtempSync(join(tmpdir(), "spl-s052-strict-"));
  STUBS = join(SCRATCH, "stubs");
  mkdirSync(STUBS);
  writeFileSync(join(STUBS, "stub.mjs"), STUB);
  for (const name of ["docker", "python3", "curl", "ip", "nproc", "spl"]) {
    const file = join(STUBS, name);
    writeFileSync(
      file,
      `#!/bin/sh\nexec "${process.execPath}" "${join(STUBS, "stub.mjs")}" ${name} "$@"\n`,
    );
    chmodSync(file, 0o755);
  }
});

afterAll(() => {
  if (SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
});

function jobs(): Record<string, Job> {
  return (parse(readFileSync(WORKFLOW, "utf8")) as { jobs: Record<string, Job> }).jobs;
}

function step(job: Job, test: (run: string) => boolean): Step {
  const found = job.steps.filter((s) => test(s.run ?? ""));
  expect(found, "one such step").toHaveLength(1);
  return found[0];
}

/** Runs one step's script with bash in a fresh folder, with the stubs first on PATH. */
function runStep(s: Step, job: Job, env: Record<string, string>, prepare?: (dir: string) => void) {
  const dir = mkdtempSync(join(SCRATCH, "run-"));
  const ws = join(dir, "work");
  const temp = join(dir, "temp");
  mkdirSync(ws);
  mkdirSync(temp);
  prepare?.(dir);
  const literal = (vars: Record<string, unknown> = {}) =>
    Object.fromEntries(
      Object.entries(vars)
        .filter(([, v]) => !String(v).includes("${{"))
        .map(([k, v]) => [k, String(v)]),
    );
  const script = join(dir, "step.sh");
  writeFileSync(script, s.run ?? "");
  const log = join(dir, "stub.log");
  writeFileSync(log, "");
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: join(ws, s["working-directory"] ?? "."),
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: `${STUBS}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: dir,
      TMPDIR: dir,
      GITHUB_WORKSPACE: ws,
      RUNNER_TEMP: temp,
      STUB_LOG: log,
      STUB_ID: BUILT_ID,
      STUB_BUILT_FILE: join(dir, "built"),
      ...literal(job.env),
      ...literal(s.env),
      ...env,
    },
  });
  expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  const entries = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Entry);
  return { dir, ws, temp, entries, output: `${r.stdout}\n${r.stderr}` };
}

const joined = (e: Entry) => e.args.join(" ");

describe("AC5: runner.json describes this runner and the image build.sh built", () => {
  it.each(["sprint", "live-check"])("in the %s job", (name) => {
    const job = jobs()[name];
    const image = String(job.env?.SPL_IMAGE ?? "");
    const build = step(job, (run) => run.includes("bench/container/build.sh"));
    const built = runStep(build, job, {}, (dir) => {
      const sh = join(dir, "work", "sprintloop", "bench", "container", "build.sh");
      mkdirSync(join(sh, ".."), { recursive: true });
      writeFileSync(sh, '#!/bin/sh\nprintf %s "$1" > "$STUB_BUILT_FILE"\n');
      chmodSync(sh, 0o755);
    });
    const tag = readFileSync(join(built.dir, "built"), "utf8");
    expect(tag).toBe(image);
    const writes = step(job, (run) => run.includes("runner.json"));
    const r = runStep(writes, job, {}, (dir) => writeFileSync(join(dir, "built"), tag));
    const json = JSON.parse(readFileSync(join(r.temp, "spl-artifact", "runner.json"), "utf8"));
    const kb = Number(/^MemTotal:\s+(\d+) kB$/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1]);
    expect(json.cpus).toBe(37);
    expect(json.memory_bytes).toBe(kb * 1024);
    expect(json.image_id).toBe(BUILT_ID);
    expect(json.cli_version).toBe("9.8.7");
  });
});

describe("AC3: the live check runs container.md's two live checks in full", () => {
  it("runs steps 1 to 6 under the proxy, with a host listener on port 8999 serving an empty folder", () => {
    const job = jobs()["live-check"];
    const proxy = step(job, (run) => run.includes("proxy.js"));
    const { entries, ws } = runStep(proxy, job, {
      SPL_BENCH_MODEL: "model-a-1",
      ANTHROPIC_API_KEY: FAKE_KEY,
    });
    // The key goes to the proxy by name only: no program's arguments hold it.
    for (const e of entries) expect(joined(e)).not.toContain(FAKE_KEY);
    const listener = entries.filter((e) => e.name === "python3");
    expect(listener).toHaveLength(1);
    expect(listener[0].args).toEqual(expect.arrayContaining(["http.server", "8999"]));
    expect(listener[0].listing).toEqual([]);
    expect(resolve(listener[0].cwd).startsWith(resolve(ws))).toBe(false);
    const docker = entries.filter((e) => e.name === "docker");
    const create = docker.filter((e) => e.args[0] === "network" && e.args[1] === "create");
    const internal = create.find((e) => e.args.includes("--internal"))?.args.at(-1) ?? "";
    const egress = create.find((e) => !e.args.includes("--internal"))?.args.at(-1) ?? "";
    expect(internal).not.toBe("");
    expect(egress).not.toBe("");
    const probes = docker.filter(
      (e) =>
        e.args[0] === "run" && e.args.includes(`--network=${internal}`) && !e.args.includes("-d"),
    );
    const probe = (what: string, test: (e: Entry) => boolean) =>
      expect(probes.some(test), what).toBe(true);
    probe(
      "1. through the proxy",
      (e) => joined(e).includes("count_tokens") && e.args.includes("model-a-1"),
    );
    probe("2. the API host and another host directly", (e) =>
      ["https://api.anthropic.com/", "https://example.com/"].every((u) => joined(e).includes(u)),
    );
    probe(
      "2b. another model",
      (e) => joined(e).includes("count_tokens") && joined(e).includes("-other"),
    );
    probe("3. another host through the proxy", (e) =>
      joined(e).includes("-x http://spl-model-api:8080"),
    );
    probe(
      "4. the gateway's listener, the link-local address, the metadata address and a public IP",
      (e) =>
        [":8999/", "169.254.169.254", "1.1.1.1"].every((u) => joined(e).includes(u)) &&
        e.args.includes("172.30.0.1") &&
        e.args.includes("fe80::1"),
    );
    expect(
      entries.some(
        (e) => e.name === "ip" && joined(e).includes("-6 addr show dev br-0123456789ab"),
      ),
    ).toBe(true);
    expect(
      docker.some(
        (e) =>
          e.args[0] === "run" &&
          e.args.includes(`--network=${egress}`) &&
          e.args.includes("172.31.0.9") &&
          joined(e).includes(":8080/v1/messages"),
      ),
      "5. the proxy's egress address",
    ).toBe(true);
    expect(
      entries.some((e) => e.name === "curl" && e.args.includes("http://172.30.0.2:8080/")),
      "6. the proxy's internal address from the host",
    ).toBe(true);
  });

  it("runs steps 1 to 4 under the scoring container, next to the image ID that prepare.json records", () => {
    const job = jobs()["live-check"];
    const image = String(job.env?.SPL_IMAGE ?? "");
    const scoring = step(job, (run) => run.includes("validate --replica"));
    const { entries, temp } = runStep(scoring, job, { SPL_BENCHMARK: "sprints/single" }, (dir) => {
      const replica = join(dir, "temp", "spl-replica");
      mkdirSync(join(replica, ".score-left"), { recursive: true });
      writeFileSync(
        join(replica, "prepare.json"),
        `${JSON.stringify({ image_digest: RECORDED_ID })}\n`,
      );
      writeFileSync(join(dir, "built"), image);
    });
    const text = readFileSync(join(temp, "spl-artifact", "live", "score.txt"), "utf8");
    expect(text).toContain(RECORDED_ID);
    expect(text).toContain(BUILT_ID);
    const spl = entries.filter((e) => e.name === "spl").map((e) => e.args.slice(0, 2).join(" "));
    expect(spl).toEqual(["bench score", "bench validate"]);
    expect(text).toMatch(/^1$/m);
    expect(text).toContain("no host line");
    expect(text).toContain("/spl-bench-x-score-S-001 none [] 1001:1001 [stub-env]");
    const docker = entries.filter((e) => e.name === "docker");
    expect(
      docker.some(
        (e) =>
          e.args[0] === "run" &&
          e.args.includes("--network=none") &&
          joined(e).includes("curl") &&
          joined(e).includes("getent hosts"),
      ),
      "3. no network inside the image's sandbox",
    ).toBe(true);
    expect(
      docker.some(
        (e) => e.args[0] === "ps" && e.args.includes("-a") && e.args.includes("name=-score-"),
      ),
      "4. no scoring container left",
    ).toBe(true);
    expect(text, "4. no .score-* folder left").toContain(".score-left");
  });
});

describe("AC3: #131 item 1's checks", () => {
  it("record the ID and OS of the image build.sh built", () => {
    const job = jobs()["live-check"];
    const image = String(job.env?.SPL_IMAGE ?? "");
    const check = step(job, (run) => run.includes("/proc/1/cmdline"));
    const { temp } = runStep(check, job, {}, (dir) => writeFileSync(join(dir, "built"), image));
    const text = readFileSync(join(temp, "spl-artifact", "live", "image.txt"), "utf8");
    expect(text).toContain(`${BUILT_ID} linux/amd64`);
  });
});

describe("AC3: the story's cost", () => {
  it("is recorded after a failed step too, and is null when a role's cost is unknown", () => {
    const job = jobs()["live-check"];
    const cost = step(job, (run) => run.includes("cost.json"));
    expect(String(cost.if ?? "")).toMatch(/always\(\)|!\s*cancelled\(\)/);
    const role = (cost_usd: number | null) => ({ runs: 1, tokens: null, cost_usd });
    const lines = [
      {
        story: "S-001",
        cost_usd: 0.5,
        review: { writer: role(0.5), reviewer: role(0.25), rework: role(null) },
      },
      { story: "S-002", cost_usd: 0.125, review: null },
    ];
    const { temp } = runStep(cost, job, {}, (dir) => {
      mkdirSync(join(dir, "temp", "spl-replica"), { recursive: true });
      mkdirSync(join(dir, "temp", "spl-artifact"), { recursive: true });
      writeFileSync(
        join(dir, "temp", "spl-replica", "results.jsonl"),
        lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
      );
    });
    const json = JSON.parse(readFileSync(join(temp, "spl-artifact", "cost.json"), "utf8"));
    expect(json.stories).toEqual([
      { story: "S-001", cost_usd: null },
      { story: "S-002", cost_usd: 0.125 },
    ]);
    expect(json.total_usd).toBeNull();
  });
});
