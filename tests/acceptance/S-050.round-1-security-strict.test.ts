// Stricter acceptance tests for S-050 AC2 (ADR 0008), round 1 of #218's security review.
// AC2 cuts a review round's Definition of Done command at the smaller of `--timeout` and the
// writer's Stop hook timeout, whatever runs the command. The locked tests run on the host only, so
// a runner that kept `--timeout` for commands under `--container` passed them. Here a stub
// `docker`, first on PATH, runs the command after the image on this host (as S-031's tests do),
// and the image's `node` is a stub whose first start never ends. Run as root, spl runs as uid 1001.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const USER = ROOT ? "1001:1001" : `${process.getuid?.()}:${process.getgid?.()}`;
const IMAGE = `sha256:${"c5".repeat(32)}`;
const NODE = process.execPath;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s050-sec-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
});
const [TMP, HOME, STATE, BIN, DOCKER] = ["tmp", "home", "state", "bin", "docker"].map((d) =>
  join(scratch, d),
);
for (const d of [TMP, HOME, STATE, BIN, DOCKER]) mkdirSync(d);
const LOADS = join(scratch, "loads.jsonl");
const STARTS = join(scratch, "starts.jsonl");

/** A program in `dir`: DOCKER is on the host's PATH, BIN only on the stub container's. */
const program = (dir: string, name: string, text: string) => {
  writeFileSync(join(dir, name), `#!${NODE}\n${text}`);
  chmodSync(join(dir, name), 0o755);
};
// The stub docker: `run` starts the command after the image here, in --workdir, with the -e
// variables only, in a process group that `kill` and `rm` kill. S-038's proxy just listens.
program(
  DOCKER,
  "docker",
  `import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const stateOf = (name) => join(${JSON.stringify(STATE)}, name + ".json");
if (argv[0] === "image") {
  if (argv.at(-1) !== "bench:c") process.exit(1);
  console.log(${JSON.stringify(IMAGE)});
  process.exit(0);
}
if (argv[0] === "kill" || argv[0] === "rm") {
  const file = stateOf(argv.at(-1));
  if (existsSync(file)) {
    try { process.kill(-JSON.parse(readFileSync(file, "utf8")).pid, "SIGKILL"); } catch {}
  }
  process.exit(0);
}
if (argv[0] !== "run") process.exit(0);
const at = argv.indexOf(${JSON.stringify(IMAGE)});
if (at < 0) process.exit(125);
const options = argv.slice(1, at);
const value = (flag) => options[options.indexOf(flag) + 1];
const env = { PATH: ${JSON.stringify(BIN)} + ":/usr/bin:/bin" };
for (const [i, o] of options.entries()) {
  const e = o === "-e" ? options[i + 1] : "";
  if (e.indexOf("=") > 0) env[e.slice(0, e.indexOf("="))] = e.slice(e.indexOf("=") + 1);
}
const command = argv.slice(at + 1);
const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
const [file, ...rest] = proxy
  ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
  : command;
const child = spawn(file, rest, { cwd: value("--workdir"), env, stdio: ["ignore", "inherit", "inherit"], detached: true });
writeFileSync(stateOf(value("--name")), JSON.stringify({ pid: child.pid }));
child.on("error", () => process.exit(127));
child.on("exit", (code) => process.exit(code ?? 137));
`,
);
// The image's claude: logs each start and prints a result; the reviewer finds no blocker.
program(
  BIN,
  "claude",
  `import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
appendFileSync(${JSON.stringify(STARTS)}, JSON.stringify({ story, argv }) + "\\n");
const text = argv.includes("--agent") ? "Verdict: no blockers" : "done";
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
`,
);
// The image's node: logs each start; the first one never ends, every later one fails at once.
program(
  BIN,
  "node",
  `import { appendFileSync, existsSync } from "node:fs";
const first = !existsSync(${JSON.stringify(LOADS)});
appendFileSync(${JSON.stringify(LOADS)}, JSON.stringify({ t: Date.now() }) + "\\n");
if (first) setTimeout(() => {}, 150_000); // long enough to be killed, and never left running past it
else process.exit(1);
`,
);
writeFileSync(join(BIN, "spl"), "#!/bin/sh\necho 7.7.7\n");
chmodSync(join(BIN, "spl"), 0o755);

/** spl with the stub docker first on PATH; as root, as uid 1001, the container's user. */
function spl(args: string[]): { code: number | null; out: string } {
  if (ROOT) spawnSync("chown", ["-R", USER, scratch]);
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    HOME,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    SPL_BENCH_MODEL: "model-a",
    ANTHROPIC_API_KEY: "sk-s050-strict-not-a-key",
    ANTHROPIC_BASE_URL: undefined,
    HTTPS_PROXY: undefined,
    NO_PROXY: undefined,
    PATH: `${DOCKER}:${process.env.PATH}`,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const as = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
  const command = [...(ROOT ? as : []), NODE, CLI, ...args];
  const r = spawnSync(command[0] as string, command.slice(1), {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
    timeout: LONG,
  });
  // Root without DAC override reads what uid 1001 made once it is open to all.
  if (ROOT) spawnSync("setpriv", [...as.slice(1), "chmod", "-R", "a+rwX", scratch]);
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const lines = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));

describe("S-050 AC2 under --container: the Definition of Done command has the writer's limit", () => {
  it(
    "cuts the command's container at the Stop hook's timeout when it is smaller than --timeout",
    () => {
      const dir = join(scratch, "full");
      const p = spl([
        ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1", "--out", dir],
        ...["--repo", BUNDLE, "--container", "bench:c", "--review-rounds", "1"],
      ]);
      expect(p.code, p.out).toBe(0);
      // The writer's Stop hook timeout set to 3 s, with its hash, as a replica prepared with it has.
      const file = join(dir, "governance", "writer", "settings.json");
      const settings = JSON.parse(readFileSync(file, "utf8"));
      settings.hooks.Stop[0].hooks[0].timeout = 3;
      const text = `${JSON.stringify(settings, null, 2)}\n`;
      chmodSync(file, 0o666);
      writeFileSync(file, text);
      chmodSync(file, 0o444);
      const prep = JSON.parse(readFileSync(join(dir, "prepare.json"), "utf8"));
      prep.hashes.governance["writer/settings.json"] = createHash("sha256")
        .update(text)
        .digest("hex");
      writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prep, null, 2)}\n`);

      const r = spl([
        ...["bench", "run", dir, "--benchmark", BENCH],
        ...["--container", "bench:c", "--timeout", "30"],
      ]);
      expect(r.code, r.out).toBe(0);
      // S-001's first command ran until it was killed; the second started after that.
      const [first, second] = lines(LOADS) as { t: number }[];
      expect(second, JSON.stringify(lines(LOADS))).toBeDefined();
      const ran = (second as { t: number }).t - (first as { t: number }).t;
      expect(ran).toBeGreaterThanOrEqual(2_500);
      expect(ran).toBeLessThan(15_000); // never --timeout's 30 s
      const manifest = JSON.parse(
        readFileSync(join(dir, "runs", "S-001", "manifest.json"), "utf8"),
      );
      const dod = manifest.review.rounds[0].definition_of_done;
      expect(dod.map((d: { exit_code: number | null }) => d.exit_code)).toEqual([null, 1]);
      const review = lines(STARTS).find((s) => s.story === "S-001" && s.argv.includes("--agent"));
      expect(review.argv.at(-1).match(/^\(killed at the time limit\)$/gm)).toHaveLength(1);
    },
    LONG,
  );
});
