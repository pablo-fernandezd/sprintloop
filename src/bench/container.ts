// The agent's container (S-030, docs/bench/container.md): the image's ID, the `docker run`
// arguments, and the container's lifetime. The runner and `prepare` call docker; nothing here
// runs a command that a workspace file names.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Where the image (bench/container/Dockerfile) has node and spl: the hooks call them. */
export const IMAGE_NODE = "/usr/local/bin/node";
export const IMAGE_CLI = "/usr/local/lib/node_modules/sprintloop/dist/cli.js";

/**
 * No capabilities, no privilege gain, a read-only root file system with a private `/tmp`, a
 * bound on processes, and the image by ID only (never pulled).
 */
export const HARDENING = [
  "--cap-drop=ALL",
  "--security-opt",
  "no-new-privileges",
  "--read-only",
  "--tmpfs",
  "/tmp",
  "--pids-limit",
  "1024",
  "--pull=never",
];

/**
 * The docker client, found in the absolute entries of `PATH`. A relative or empty entry is
 * skipped: it would resolve against a folder the agent can write (B1, round 1 of #130).
 */
export function findDocker(path = process.env.PATH ?? ""): string {
  const found = findProgram("docker", path);
  if (!found) throw new Error("--container finds no docker in an absolute PATH entry");
  return found;
}

/** A program in the absolute entries of `path`, or undefined. */
export function findProgram(name: string, path = process.env.PATH ?? ""): string | undefined {
  for (const dir of path.split(":")) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {} // not there, or not a program
  }
  return undefined;
}

let client: string | undefined;
/** The docker client's absolute path, resolved once, on first use. */
export const dockerClient = () => {
  client ??= findDocker();
  return client;
};

/**
 * A docker call's command line: in a session of its own (`setsid`, where it exists), so a Ctrl-C
 * at the terminal never stops it halfway (#130 R3-2).
 */
function session(args: string[]): [string, string[]] {
  const setsid = findProgram("setsid");
  return setsid ? [setsid, [dockerClient(), ...args]] : [dockerClient(), args];
}

/** Every docker call starts outside the workspace, from `/`, in a session of its own. */
export const docker = (args: string[]) =>
  spawnSync(...session(args), {
    cwd: "/",
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });

/** The uid and gid the container runs as: the runner's own, which must not be root. */
export function containerUser(uid = process.getuid?.(), gid = process.getgid?.()): string {
  if (uid === undefined || gid === undefined) throw new Error("--container needs a POSIX host");
  if (uid === 0 || gid === 0) {
    throw new Error("--container refuses root's uid or gid: the agent runs as the runner's own");
  }
  return `${uid}:${gid}`;
}

/** The image's ID (`sha256:` and the digest of its configuration), or a refusal. */
export function imageId(image: string): string {
  const r = docker(["image", "inspect", "--format", "{{.Id}}", "--", image]);
  const id = String(r.stdout ?? "").trim();
  if (r.status !== 0 || !/^sha256:[0-9a-f]{64}$/.test(id))
    throw new Error(`cannot read the ID of the image ${image}`);
  return id;
}

export interface Bind {
  path: string;
  readonly?: boolean;
  file?: boolean;
}

/**
 * `--mount` arguments, each at the same path inside. A source that is a link (Docker follows
 * it), missing, not the expected kind, relative, or holds a character that the `--mount` syntax
 * reads (a comma, a quote, a line break) is refused, never quoted.
 */
export function mounts(binds: Bind[]): string[] {
  return binds.flatMap(({ path, readonly, file }) => {
    if (!isAbsolute(path) || /[,"'\n\r]/.test(path))
      throw new Error(`cannot mount ${JSON.stringify(path)}: not a plain absolute path`);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat || !(file ? stat.isFile() : stat.isDirectory()))
      throw new Error(
        `cannot mount ${path}: not a ${file ? "file" : "folder"} (a link is refused)`,
      );
    const ro = readonly ? ",readonly" : "";
    return ["--mount", `type=bind,source=${path},target=${path}${ro}`];
  });
}

export interface ContainerRun {
  name: string;
  /**
   * The network it joins (`none` for no network), with an alias there, and the DNS server its
   * embedded resolver forwards to; Docker's default network otherwise.
   */
  network?: { name: string; alias?: string; dns?: string };
  user: string;
  binds: Bind[];
  workdir: string;
  /** Values set by the harness, passed as `-e NAME=value`. */
  env: Record<string, string>;
  /** Names passed as `-e NAME`: docker reads the value from its own environment, so `ps` does not show it. */
  byName: string[];
  image: string;
  command: string[];
}

/** The `docker run` arguments of one container. */
export function runArgs(c: ContainerRun): string[] {
  return [
    "run",
    ...["--name", c.name, "--user", c.user],
    ...HARDENING,
    ...(c.network ? [`--network=${c.network.name}`] : []),
    ...(c.network?.alias ? [`--network-alias=${c.network.alias}`] : []),
    ...(c.network?.dns ? [`--dns=${c.network.dns}`] : []),
    ...mounts(c.binds),
    ...["--workdir", c.workdir],
    ...Object.entries(c.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    ...c.byName.flatMap((k) => ["-e", k]),
    c.image,
    ...c.command,
  ];
}

/** A container name of its own for each run. */
export const containerName = (what: string) =>
  `spl-bench-${randomBytes(6).toString("hex")}-${what}`;

export const killContainer = (name: string) => docker(["kill", name]);

/** The container that runs now and the process group of its docker client. */
let live: { name?: string; pgid?: number } = {};
export const track = (name: string, pgid?: number) => {
  live = { name, ...(pgid === undefined ? {} : { pgid }) };
};
const aborts: (() => void)[] = [];
/** Runs `undo` when a signal stops the runner. */
export const atAbort = (undo: () => void) => aborts.push(undo);

/** Removes the container (killing what still runs in it), or throws: nothing may outlive a run. */
export function removeContainer(name: string): void {
  const r = docker(["rm", "--force", name]);
  if (r.status !== 0) throw new Error(`cannot remove the container ${name}`);
  if (live.name === name) live = {};
}

/**
 * Yields, so that a signal already received is handled while no container runs. Twice: from a
 * poll-phase callback, one `setImmediate` resolves before libuv reads the signal (#130 R3-1).
 */
export const settleSignals = () => new Promise((done) => setImmediate(() => setImmediate(done)));

let stopping = false;
/**
 * On SIGINT, SIGTERM or SIGHUP: kills the docker client's process group (a container it has not
 * made yet is never made), kills and removes the container, undoes what `atAbort` names, and
 * exits with 128 + the signal's number. The handlers stay installed and ignore a repeat.
 */
export function guardSignals(): void {
  for (const [signal, n] of [
    ["SIGINT", 2],
    ["SIGTERM", 15],
    ["SIGHUP", 1],
  ] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      const { name, pgid } = live;
      try {
        if (pgid !== undefined) process.kill(-pgid, "SIGKILL");
      } catch {} // gone already
      if (name !== undefined) {
        docker(["kill", name]);
        docker(["rm", "--force", name]);
      }
      for (const undo of aborts) {
        try {
          undo();
        } catch {} // exit anyway
      }
      process.exit(128 + n);
    });
  }
}

/** Runs `c` to the end in a client of its own process group, and removes it; returns its exit. */
export async function runApart(c: ContainerRun): Promise<number | null> {
  const args = runArgs(c);
  await settleSignals();
  const child = spawn(dockerClient(), args, { cwd: "/", stdio: ["ignore", 2, 2], detached: true });
  track(c.name, child.pid);
  try {
    return await new Promise<number | null>((done) => {
      child.on("error", () => done(127));
      child.on("exit", (code) => done(code));
    });
  } finally {
    removeContainer(c.name);
  }
}

/** Runs `c` to the end and removes it; returns docker's result. Output goes to stderr unless kept. */
export function runOnce(c: ContainerRun, keep = false) {
  const args = runArgs(c);
  track(c.name);
  try {
    const stdio = ["ignore", keep ? "pipe" : 2, 2] as const;
    return spawnSync(...session(args), { cwd: "/", encoding: "utf8", stdio: [...stdio] });
  } finally {
    removeContainer(c.name);
  }
}

// ---------------------------------------------------------------------------------------------
// The network and the model API proxy (S-038, docs/bench/container.md "Network").

/** The one host the proxy forwards to, and the paths it allows there. */
export const API_UPSTREAM = "https://api.anthropic.com";
export const API_PATHS = ["/v1/messages", "/v1/messages/count_tokens"];
/** The proxy's name on the agent's network, and its port. */
export const PROXY_ALIAS = "spl-model-api";
export const PROXY_PORT = 8080;
/** The agent's key: fixed and worthless. The proxy replaces it with the real one. */
export const DUMMY_KEY = "sk-ant-dummy"; // short: no credential's shape for the secret scan
/** The proxy program, in the image. */
export const IMAGE_PROXY = "/usr/local/lib/node_modules/sprintloop/dist/bench/proxy.js";
/**
 * The DNS server named to the agent's resolver: an address of TEST-NET-1 (RFC 5737), which no
 * network routes. Docker before 26.0.0 forwarded the DNS queries of an internal network from the
 * host's namespace (CVE-2024-29018); with a server named, it forwards them from the container's,
 * where there is no route out. Docker 26.0.0 and later forward none.
 */
export const AGENT_DNS = "192.0.2.1";

/** The agent's variables under the proxy: the dummy key and the proxy's URL. */
export const agentApi = () => ({
  ANTHROPIC_API_KEY: DUMMY_KEY,
  ANTHROPIC_BASE_URL: `http://${PROXY_ALIAS}:${PROXY_PORT}`,
});

/** The proxy's configuration: one argument, never a file, and no secret in it. */
export const proxyConfig = (model: string) =>
  JSON.stringify({ listen: PROXY_PORT, upstream: API_UPSTREAM, paths: API_PATHS, model });

/** Makes a network of its own: internal (no route out) or open. Throws when docker cannot. */
export function makeNetwork(name: string, internal: boolean): void {
  const r = docker(["network", "create", ...(internal ? ["--internal"] : []), name]);
  if (r.status !== 0) throw new Error(`cannot make the network ${name}`);
}

/** Removes a network, or throws: nothing may outlive a run. */
export function removeNetwork(name: string): void {
  const r = docker(["network", "rm", name]);
  if (r.status !== 0) throw new Error(`cannot remove the network ${name}`);
}

export interface ApiProxy {
  name: string;
  internal: string;
  egress: string;
  /** Whether the proxy's docker client still runs. */
  running: () => boolean;
  /** Removes the proxy and both networks (once); throws when something is left. */
  stop: () => void;
}

/**
 * Makes the run's two networks and starts the proxy: on the internal network as `PROXY_ALIAS`,
 * then joined to the open one. The key reaches it by name only. Resolves once it listens; on any
 * failure removes what it made and throws, so no story starts. `stop`, and a signal, tear down in
 * S-030's order: the client's process group, `docker kill`, `docker rm --force`, then the networks.
 */
export async function startProxy(
  image: string,
  user: string,
  model: string,
  ms = 60_000,
): Promise<ApiProxy> {
  const name = containerName("proxy");
  const internal = `${name}-internal`;
  const egress = `${name}-egress`;
  const made = { container: false, internal: false, egress: false };
  let pgid: number | undefined;
  let exited = false;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      if (pgid !== undefined) process.kill(-pgid, "SIGKILL");
    } catch {} // gone already
    const left: string[] = [];
    if (made.container) {
      docker(["kill", name]);
      if (docker(["rm", "--force", name]).status !== 0) left.push(name);
    }
    for (const [net, was] of [
      [internal, made.internal],
      [egress, made.egress],
    ] as const) {
      if (was && docker(["network", "rm", net]).status !== 0) left.push(net);
    }
    if (left.length > 0) throw new Error(`cannot remove ${left.join(", ")}`);
  };
  atAbort(stop);
  try {
    makeNetwork(internal, true);
    made.internal = true;
    makeNetwork(egress, false);
    made.egress = true;
    const args = runArgs({
      ...{ name, user, binds: [], workdir: "/tmp", image },
      network: { name: internal, alias: PROXY_ALIAS },
      ...{
        env: {},
        byName: ["ANTHROPIC_API_KEY"],
        command: ["node", IMAGE_PROXY, proxyConfig(model)],
      },
    });
    await settleSignals();
    made.container = true;
    const child = spawn(dockerClient(), args, {
      cwd: "/",
      stdio: ["ignore", "pipe", 2],
      detached: true,
    });
    pgid = child.pid;
    const stdout = child.stdout as NodeJS.ReadableStream;
    await new Promise<void>((done, refuse) => {
      let out = "";
      const failed = () => refuse(new Error("the proxy did not start"));
      const timer = setTimeout(failed, ms);
      child.on("error", failed);
      child.on("exit", () => {
        exited = true;
        clearTimeout(timer);
        failed(); // ignored once it listens
      });
      stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        if (/^listening \d+$/m.test(out)) {
          clearTimeout(timer);
          done();
        }
      });
    });
    const r = docker(["network", "connect", egress, name]);
    if (r.status !== 0) throw new Error(`cannot join the proxy to ${egress}`);
    return { name, internal, egress, running: () => !exited && !stopped, stop };
  } catch (err) {
    try {
      stop();
    } catch {} // the first failure is the one to report
    throw err;
  }
}
