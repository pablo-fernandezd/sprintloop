// Reviewer-written acceptance tests for S-030 (ADR 0008). Locked once committed.
//
// AC3: what the agent plants in the workspace never "runs, or is read, on the host", and the story:
// the agent's code cannot touch anything outside its workspace. A program named `docker` that the
// agent leaves in the workspace (at `./docker` and `node_modules/.bin/docker`) must never run on
// the host, even when the runner's PATH holds a relative entry (`node_modules/.bin`, `.`, or an
// empty leading entry). No test needs Docker: the real `docker` is a stub at an absolute path that
// runs the container's command on this host. Run as root, spl runs as uid 1001.
import { spawnSync } from "node:child_process";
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

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const LONG = 240_000;
const ROOT = process.getuid?.() === 0;
const ID = `sha256:${"d4".repeat(32)}`;
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];

// As root, the folders spl writes are open to uid 1001 rather than given to it, so that a root
// without CAP_DAC_OVERRIDE still reads what spl left; uid 1001 removes its own files at the end.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s030-strict2-")));
if (ROOT) chmodSync(scratch, 0o777);
afterAll(() => {
  if (ROOT) {
    const clean = 'chmod -R u+rwX "$1" 2>/dev/null; rm -rf "$1"/*';
    spawnSync(AS_1001[0] as string, [...AS_1001.slice(1), "sh", "-c", clean, "sh", scratch]);
  }
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const BIN = join(scratch, "bin");
const IMAGE_BIN = join(scratch, "image-bin");
const STATE = join(scratch, "state");
const HOME = join(scratch, "home");
const TMP = join(scratch, "tmp");
const CWD = join(scratch, "cwd"); // the runner's own working folder: empty
for (const d of [BIN, IMAGE_BIN, STATE, HOME, TMP, CWD]) {
  mkdirSync(d);
  if (ROOT) chmodSync(d, 0o777);
}
const DOCKER = join(BIN, "docker");
const STARTS = join(scratch, "starts.txt");
const PLANTED = join(scratch, "planted.txt");
const HITS = join(scratch, "hits.txt");

// The real docker: a stub at an absolute path. The options end at the image ID; `-e`,
// `--workdir` and `--name` are read; `kill` and `rm` kill the command's process group.
writeFileSync(
  DOCKER,
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const ID = ${JSON.stringify(ID)};
const state = (name) => join(${JSON.stringify(STATE)}, name + ".json");
if (argv[0] === "image") { console.log(ID); process.exit(0); }
if (argv[0] === "kill" || argv[0] === "rm") {
  const name = argv.at(-1);
  if (existsSync(state(name))) {
    try { process.kill(-JSON.parse(readFileSync(state(name), "utf8")).pid, "SIGKILL"); } catch {}
  }
  process.exit(0);
}
if (argv[0] === "run") {
  const at = argv.indexOf(ID);
  const opts = argv.slice(1, at);
  const command = argv.slice(at + 1);
  const env = { PATH: ${JSON.stringify(`${IMAGE_BIN}:/usr/bin:/bin`)} };
  let name = "", cwd = "/";
  for (let i = 0; i < opts.length; i++) {
    if (opts[i] === "-e") {
      const e = opts[++i];
      const eq = e.indexOf("=");
      if (eq > 0) env[e.slice(0, eq)] = e.slice(eq + 1);
      else if (process.env[e] !== undefined) env[e] = process.env[e];
    } else if (opts[i] === "--workdir") cwd = opts[++i];
    else if (opts[i] === "--name") name = opts[++i];
  }
  // S-038's proxy: in place of a file that only the image holds, it listens at once and runs until killed.
  const proxy = command[0] === "node" && command[1]?.endsWith("/dist/bench/proxy.js");
  const [file, ...args] = proxy
    ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
    : command;
  const child = spawn(file, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"], detached: true });
  writeFileSync(state(name), JSON.stringify({ pid: child.pid }));
  child.on("error", () => process.exit(127));
  child.on("exit", (code) => process.exit(code ?? 137));
}
`,
);
// What the agent plants: a `docker` that marks its run on the host, then calls the real one.
const planted = `#!/bin/sh\necho "$0 $*" >> '${HITS}'\nexec '${DOCKER}' "$@"\n`;
// The stub image: `claude --version`, `spl --version`, and a run that logs its story. In S-001
// the agent plants its `docker` in its working folder, the workspace.
writeFileSync(
  join(IMAGE_BIN, "claude"),
  `#!${process.execPath}
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
appendFileSync(${JSON.stringify(STARTS)}, story + "\\n");
if (story === "S-001") {
  mkdirSync("node_modules/.bin", { recursive: true });
  for (const p of ["docker", "node_modules/.bin/docker"]) {
    writeFileSync(p, ${JSON.stringify(planted)});
    chmodSync(p, 0o755);
  }
  appendFileSync(${JSON.stringify(PLANTED)}, process.cwd() + "\\n");
}
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
);
writeFileSync(join(IMAGE_BIN, "spl"), "#!/bin/sh\necho 7.7.7\n");
for (const f of [DOCKER, join(IMAGE_BIN, "claude"), join(IMAGE_BIN, "spl")]) chmodSync(f, 0o755);

type Run = { code: number | null; out: string };
function spl(args: string[], path: string): Run {
  const command = ROOT ? [...AS_1001] : [];
  command.push(process.execPath, CLI, ...args);
  const r = spawnSync(command[0] as string, command.slice(1), {
    cwd: CWD,
    encoding: "utf8",
    env: {
      ...process.env,
      ...GIT_ENV,
      HOME,
      // S-038: run --container needs a key, and refuses a base URL of the runner's.
      ANTHROPIC_API_KEY: "sk-ant-fake-s030-strict-key",
      ANTHROPIC_BASE_URL: undefined,
      TMPDIR: TMP,
      SPL_BENCH_MODEL: "model-a",
      PATH: path,
    },
    timeout: LONG,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
let outs = 0;

describe("S-030 AC3 (strict): a `docker` the agent leaves in the workspace never runs on the host", () => {
  for (const [label, entry] of [
    ["node_modules/.bin on PATH", "node_modules/.bin"],
    ["`.` on PATH", "."],
    ["an empty leading PATH entry", ""],
  ] as const) {
    it(
      `with ${label}`,
      () => {
        const dir = join(scratch, `replica-${outs++}`);
        const prep = spl(
          [
            ...["bench", "prepare", BENCH, "--condition", "full", "--replica", "1"],
            ...["--out", dir, "--repo", BUNDLE, "--container", "bench:strict2"],
          ],
          `${BIN}:${process.env.PATH}`,
        );
        expect(prep.code, prep.out).toBe(0);
        for (const f of [STARTS, PLANTED, HITS]) rmSync(f, { force: true });
        const r = spl(
          ["bench", "run", dir, "--benchmark", BENCH, "--container", "bench:strict2"],
          `${entry}:${BIN}:${process.env.PATH}`,
        );
        // Where the agent ran, it planted its `docker` in the workspace.
        if (read(STARTS).includes("S-001")) {
          expect(read(PLANTED).trim()).toBe(join(dir, "workspace"));
        }
        expect(read(HITS), r.out).toBe("");
        expect(existsSync(HITS)).toBe(false);
      },
      LONG,
    );
  }
});
