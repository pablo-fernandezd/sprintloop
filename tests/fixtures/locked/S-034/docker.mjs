// A stub `docker` for S-034's tests: no daemon. Every call is logged as one JSON line in
// STUB_DOCKER_LOG. `run` reads the options up to the image ID and starts the command after it on
// this host, in `--workdir`, with only the variables that its `-e` options give (and a PATH with
// node), so a scoring container's test command really runs. A container's state is a file in
// STUB_DOCKER_STATE until `rm` removes it, so `ps --all --filter volume=<path>` lists the
// containers that mount <path> and have not been removed, and `ps --all --filter name=<text>` those
// whose name holds <text>.
//
// STUB_IMAGES maps image names to IDs (`image inspect`). STUB_FAIL names one failure: "run" (a
// run exits 125 and starts nothing), "rm" (every `rm` fails), "ps" (`ps` fails). STUB_PS adds a
// line to every `ps` output. STUB_MARKERS is a JSON list of texts: each `run` logs whether a file
// under one of its mount sources holds one of them.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
const LOG = process.env.STUB_DOCKER_LOG;
const STATE = process.env.STUB_DOCKER_STATE;
const FAIL = process.env.STUB_FAIL ?? "";
const IMAGES = JSON.parse(process.env.STUB_IMAGES ?? "{}");
const MARKERS = JSON.parse(process.env.STUB_MARKERS ?? "[]");
const IMAGE_PROXY = "/usr/local/lib/node_modules/sprintloop/dist/bench/proxy.js";
const log = (o) => appendFileSync(LOG, `${JSON.stringify({ argv, at: Date.now(), ...o })}\n`);
const stateOf = (name) => join(STATE, `${name}.json`);
const cmd = argv[0];

/** Whether a regular file under `path` (never through a link) holds a marker. */
function holds(path) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return false;
  if (st.isDirectory()) return readdirSync(path).some((n) => holds(join(path, n)));
  if (!st.isFile() || st.size > 4 * 1024 * 1024) return false;
  const text = readFileSync(path, "utf8");
  return MARKERS.some((m) => text.includes(m));
}

/** The `run-*` checkouts that exist under `<replica>/.score-*`. */
function checkouts(replica) {
  if (!existsSync(replica)) return [];
  return readdirSync(replica)
    .filter((n) => n.startsWith(".score-"))
    .flatMap((n) => readdirSync(join(replica, n)).filter((r) => r.startsWith("run-")));
}

if (cmd === "image") {
  const id = IMAGES[argv.at(-1)];
  log({});
  if (!id) process.exit(1);
  console.log(id);
  process.exit(0);
}
if (cmd === "network") {
  log({});
  process.exit(0);
}
if (cmd === "ps") {
  const filter = argv[argv.indexOf("--filter") + 1] ?? "";
  const volume = filter.startsWith("volume=") ? filter.slice("volume=".length) : undefined;
  const named = filter.startsWith("name=") ? filter.slice("name=".length) : undefined;
  log({ checkouts: volume ? checkouts(dirname(volume)) : [] });
  if (FAIL === "ps") process.exit(1);
  const names = existsSync(STATE) ? readdirSync(STATE).filter((n) => n.endsWith(".json")) : [];
  for (const n of names) {
    const st = JSON.parse(readFileSync(join(STATE, n), "utf8"));
    if (volume !== undefined && st.mounts.includes(volume)) console.log(st.name);
    if (named !== undefined && st.name.includes(named)) console.log(st.name);
  }
  if (process.env.STUB_PS) console.log(process.env.STUB_PS);
  process.exit(0);
}
if (cmd === "kill" || cmd === "rm") {
  const name = argv.at(-1);
  if (!existsSync(stateOf(name))) {
    log({ known: false, name });
    process.exit(1);
  }
  const st = JSON.parse(readFileSync(stateOf(name), "utf8"));
  log({ known: true, name });
  try {
    process.kill(-st.pid, "SIGKILL");
  } catch {} // gone already
  if (cmd === "rm") {
    if (FAIL === "rm") process.exit(1);
    rmSync(stateOf(name));
  }
  process.exit(0);
}
if (cmd === "run") {
  const VALUED = new Set([
    "--name",
    "--user",
    "--security-opt",
    "--tmpfs",
    "--pids-limit",
    "--mount",
    "--workdir",
    "-e",
  ]);
  const o = { env: [], mounts: [] };
  let i = 1;
  for (; i < argv.length && argv[i].startsWith("-"); i++) {
    if (VALUED.has(argv[i])) {
      if (argv[i] === "-e") o.env.push(argv[i + 1]);
      else if (argv[i] === "--mount") o.mounts.push(argv[i + 1]);
      else o[argv[i]] = argv[i + 1];
      i++;
    }
  }
  const image = argv[i];
  const command = argv.slice(i + 1);
  const name = o["--name"];
  const sources = o.mounts.map((m) => /source=([^,]*)/.exec(m)?.[1] ?? "");
  const targets = o.mounts.map((m) => /target=([^,]*)/.exec(m)?.[1] ?? "");
  const score = command[0] === "/bin/sh";
  const marked = sources.some((s) => holds(s));
  if (!Object.values(IMAGES).includes(image) || FAIL === "run") {
    log({ name, failed: true, marked });
    process.exit(125);
  }
  const bin = score ? dirname(process.execPath) : process.env.STUB_BIN;
  const env = { PATH: `${bin}:/usr/bin:/bin`, IN_STUB_CONTAINER: "1" };
  for (const e of o.env) {
    const at = e.indexOf("=");
    if (at > 0) env[e.slice(0, at)] = e.slice(at + 1);
    else if (process.env[e] !== undefined) env[e] = process.env[e];
  }
  const proxy = command[0] === "node" && command[1] === IMAGE_PROXY;
  let file = command[0];
  let args = command.slice(1);
  if (proxy) {
    file = process.execPath;
    args = ["-e", "console.log('listening 8080'); setInterval(() => {}, 1000)"];
  }
  const child = spawn(file, args, {
    cwd: o["--workdir"],
    env,
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  writeFileSync(stateOf(name), JSON.stringify({ name, pid: child.pid, mounts: targets }));
  log({ name, proxy, score, marked, env });
  child.on("error", () => process.exit(127));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 137 : 1)));
}
