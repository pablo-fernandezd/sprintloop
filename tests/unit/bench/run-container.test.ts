// `spl bench run --container` and `prepare --container` end to end with a stub docker (#130,
// round 2): the agent's setgid file in its configuration folder is stripped, and a signal to the
// runner kills and removes the running container. As root, spl runs as uid 1001.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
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
import { parse, stringify } from "yaml";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const BUNDLE = resolve("tests/fixtures/locked/S-028/repo.bundle");
const CLI = resolve("dist/cli.js");
const ROOT = process.getuid?.() === 0;
const ID = `sha256:${"c3".repeat(32)}`;
const LONG = 120_000;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "run-container-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const BIN = join(scratch, "bin");
const IMAGE = join(scratch, "image");
const STATE = join(scratch, "state");
for (const d of [BIN, IMAGE, STATE, join(scratch, "home"), join(scratch, "tmp")]) mkdirSync(d);
const LOG = join(scratch, "docker.log");
const FAIL = join(scratch, "fail"); // a regular expression: docker calls it matches exit 1

// The stub docker: `run` starts the command after the image with only the `-e` environment;
// `kill` and `rm` kill that command's process group. Every call is logged.
writeFileSync(
  join(BIN, "docker"),
  `#!${process.execPath}
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(LOG)}, argv.join(" ").slice(0, 200) + "\\n");
const state = (name) => ${JSON.stringify(STATE)} + "/" + name;
const fail = ${JSON.stringify(FAIL)};
if (existsSync(fail) && new RegExp(readFileSync(fail, "utf8")).test(argv.join(" "))) process.exit(1);
if (argv[0] === "image") { console.log(${JSON.stringify(ID)}); process.exit(0); }
if (argv[0] === "network") process.exit(0);
if (argv[0] === "kill" || argv[0] === "rm") {
  const name = argv.at(-1);
  if (!existsSync(state(name))) process.exit(1);
  try { process.kill(-Number(readFileSync(state(name), "utf8")), "SIGKILL"); } catch {}
  process.exit(0);
}
const VALUED = ["--name", "--user", "--security-opt", "--tmpfs", "--pids-limit", "--mount", "--workdir", "-e"];
let i = 1;
const o = { env: [] };
for (; argv[i].startsWith("-"); i++) {
  if (VALUED.includes(argv[i])) { if (argv[i] === "-e") o.env.push(argv[i + 1]); else o[argv[i]] = argv[i + 1]; i++; }
}
const env = { PATH: ${JSON.stringify(`${IMAGE}:/usr/bin:/bin`)} };
for (const e of o.env) {
  const at = e.indexOf("=");
  if (at > 0) env[e.slice(0, at)] = e.slice(at + 1);
  else if (process.env[e] !== undefined) env[e] = process.env[e];
}
// S-038's proxy: listens at once and runs until killed.
const proxy = argv[i + 2]?.endsWith("/dist/bench/proxy.js");
const [file, ...rest] = proxy
  ? [process.execPath, "-e", "console.log('listening 8080'); setInterval(() => {}, 1e6)"]
  : argv.slice(i + 1);
const child = spawn(file, rest, { cwd: o["--workdir"], env, stdio: ["ignore", "inherit", "inherit"], detached: true });
writeFileSync(state(o["--name"]), String(child.pid));
child.on("exit", (code) => process.exit(code ?? 137));
`,
);
chmodSync(join(BIN, "docker"), 0o755);
writeFileSync(join(IMAGE, "spl"), "#!/bin/sh\necho 7.7.7\n");
chmodSync(join(IMAGE, "spl"), 0o755);

/** The stub image's claude: runs the shell line given for its story, prints a result. */
function claude(plan: Record<string, string>) {
  writeFileSync(
    join(IMAGE, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1];
const sh = ${JSON.stringify(plan)}[story];
if (sh) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
process.stdout.write(JSON.stringify({ type: "result", result: "stub" }));
`,
  );
  chmodSync(join(IMAGE, "claude"), 0o755);
}

const env = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "ANTHROPIC_BASE_URL")),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  HOME: join(scratch, "home"),
  TMPDIR: join(scratch, "tmp"),
  SPL_BENCH_MODEL: "model-a",
  ANTHROPIC_API_KEY: "sk-ant-fake-unit-key",
  PATH: `${BIN}:${process.env.PATH}`,
});
const command = (args: string[]) => {
  if (ROOT) spawnSync("chown", ["-R", "1001:1001", scratch]);
  const as = ROOT ? ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups"] : [];
  return [...as, process.execPath, CLI, ...args];
};
function spl(args: string[], cwd = process.cwd(), path = "", more: NodeJS.ProcessEnv = {}) {
  const [cmd, ...rest] = command(args);
  const e = { ...env(), PATH: `${path}${env().PATH}`, ...more };
  const r = spawnSync(cmd as string, rest, { cwd, encoding: "utf8", env: e, timeout: LONG });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
/** Starts spl, waits for `ready` to exist, sends `signal`, and returns the exit code. */
async function interrupt(args: string[], ready: string, signal: NodeJS.Signals) {
  const [cmd, ...rest] = command(args);
  const child = spawn(cmd as string, rest, { env: env(), stdio: "ignore" });
  const exit = new Promise<number | null>((done) => child.on("exit", (c) => done(c)));
  for (let i = 0; i < 600 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 100));
  expect(existsSync(ready)).toBe(true);
  child.kill(signal);
  return exit;
}
const log = () => (existsSync(LOG) ? readFileSync(LOG, "utf8") : "");
let n = 0;
const prepare = (bench = BENCH) => {
  const dir = join(scratch, `r${n++}`);
  const args = ["bench", "prepare", bench, "--condition", "baseline", "--replica", "1"];
  const r = spl([...args, "--out", dir, "--repo", BUNDLE, "--container", "img"]);
  expect(r.code, r.out).toBe(0);
  return dir;
};
const gone = (pid: number) => {
  const stat = `/proc/${pid}/stat`;
  return (
    !existsSync(stat) || ["Z", "X"].includes(readFileSync(stat, "utf8").split(") ")[1]?.[0] ?? "")
  );
};

describe("run --container", () => {
  it(
    "strips setuid and setgid bits from the agent's configuration folder",
    () => {
      claude({ "S-001": 'cp /bin/true "$HOME/x" && chmod 6755 "$HOME/x" && chmod 2755 "$HOME"' });
      const dir = prepare();
      const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--container", "img"]);
      expect(r.code, r.out).toBe(0);
      expect(lstatSync(dir).mode & 0o777).toBe(0o700); // prepare's <dir>
      const home = join(dir, "runs", "S-001", "home");
      expect(lstatSync(join(home, "x")).mode & 0o7777).toBe(0o755);
      expect(lstatSync(home).mode & 0o6000).toBe(0);
    },
    LONG,
  );

  it(
    "never runs a git the agent plants, started from the workspace with relative PATH entries",
    () => {
      const mark = join(scratch, "planted-git-ran");
      writeFileSync(
        join(scratch, "fake-git"),
        `#!/bin/sh\necho ran >> '${mark}'\nexec /usr/bin/git "$@"\n`,
      );
      const fake = join(scratch, "fake-git");
      claude({
        "S-001": `mkdir -p node_modules/.bin && cp '${fake}' node_modules/.bin/git && cp '${fake}' git && chmod +x node_modules/.bin/git git`,
      });
      const dir = prepare();
      const ws = join(dir, "workspace");
      const args = ["bench", "run", dir, "--benchmark", BENCH, "--container", "img"];
      const r = spl(args, ws, "node_modules/.bin:.::");
      expect(r.code, r.out).toBe(0);
      expect(existsSync(join(dir, "runs", "S-003", "manifest.json"))).toBe(true);
      expect(existsSync(join(ws, "git"))).toBe(true); // planted, and still there for S-002 and S-003
      expect(existsSync(mark)).toBe(false);
    },
    LONG,
  );

  it(
    "on SIGTERM mid-story kills and removes the container, and exits 143",
    async () => {
      const ready = join(scratch, "ready-run");
      const pid = join(scratch, "sleeper-run");
      claude({ "S-001": `sleep 300 & echo $! > '${pid}'; touch '${ready}'; wait` });
      const dir = prepare();
      rmSync(LOG, { force: true });
      const args = ["bench", "run", dir, "--benchmark", BENCH, "--container", "img"];
      expect(await interrupt(args, ready, "SIGTERM")).toBe(143);
      const calls = log().split("\n");
      // The first run is the model API proxy's (S-038); the story's comes after it.
      const story = calls.filter(
        (c) => c.startsWith("run ") && !c.split(" ")[2]?.endsWith("-proxy"),
      );
      const name = story[0]?.split(" ")[2] as string;
      expect(name).toMatch(/-S-001$/);
      expect(calls).toContain(`kill ${name}`);
      expect(calls).toContain(`rm --force ${name}`);
      expect(story).toHaveLength(1);
      // Then the proxy and its two networks go too.
      const proxy = calls.find((c) => c.startsWith("run "))?.split(" ")[2] as string;
      expect(proxy).toMatch(/-proxy$/);
      expect(calls).toContain(`rm --force ${proxy}`);
      expect(calls).toContain(`network rm ${proxy}-internal`);
      expect(calls).toContain(`network rm ${proxy}-egress`);
      expect(gone(Number(readFileSync(pid, "utf8")))).toBe(true);
    },
    LONG,
  );
});

describe("run --container's key", () => {
  it(
    "refuses a key with a space or a control character before docker makes anything",
    () => {
      claude({});
      const dir = prepare();
      for (const key of ["sk-ant-a b", "sk-ant-a\tb", "sk-ant-\u00e9"]) {
        rmSync(LOG, { force: true });
        const args = ["bench", "run", dir, "--benchmark", BENCH, "--container", "img"];
        const r = spl(args, process.cwd(), "", { ANTHROPIC_API_KEY: key });
        expect(r.code, r.out).not.toBe(0);
        expect(r.out).toMatch(/printable with no space/);
        expect(
          log()
            .split("\n")
            .filter((c) => /^(run|network) /.test(c)),
        ).toEqual([]);
      }
    },
    LONG,
  );
});

describe("prepare --container", () => {
  it(
    "on SIGTERM during the setup kills and removes its container, leaves nothing, exits 143",
    async () => {
      claude({});
      const bench = join(scratch, "bench-slow");
      cpSync(BENCH, bench, { recursive: true });
      const ready = join(scratch, "ready-prepare");
      const pid = join(scratch, "sleeper-prepare");
      const y = parse(readFileSync(join(bench, "benchmark.yaml"), "utf8"));
      y.setup = `sleep 300 & echo $! > '${pid}'; touch '${ready}'; wait`;
      writeFileSync(join(bench, "benchmark.yaml"), stringify(y));
      rmSync(LOG, { force: true });
      const out = join(scratch, "interrupted");
      const args = ["bench", "prepare", bench, "--condition", "baseline", "--replica", "1"];
      const code = await interrupt(
        [...args, "--out", out, "--repo", BUNDLE, "--container", "img"],
        ready,
        "SIGTERM",
      );
      expect(code).toBe(143);
      expect(existsSync(out)).toBe(false);
      const calls = log().split("\n");
      const name = calls.find((c) => c.startsWith("run ") && c.includes("setup"))?.split(" ")[2];
      expect(name).toMatch(/-setup$/);
      expect(calls).toContain(`kill ${name}`);
      expect(calls).toContain(`rm --force ${name}`);
      const net = calls.find((c) => c.startsWith("network create "))?.split(" ")[2];
      expect(net).toMatch(/-setup-net$/);
      expect(calls).toContain(`network rm ${net}`);
      expect(gone(Number(readFileSync(pid, "utf8")))).toBe(true);
    },
    LONG,
  );

  /** prepare with a setup and `FAIL` set to `fail`; returns its result and the setup's network. */
  const failing = (fail: string) => {
    claude({});
    const bench = join(scratch, `bench-setup-${n++}`);
    cpSync(BENCH, bench, { recursive: true });
    const y = parse(readFileSync(join(bench, "benchmark.yaml"), "utf8"));
    y.setup = "true";
    writeFileSync(join(bench, "benchmark.yaml"), stringify(y));
    rmSync(LOG, { force: true });
    writeFileSync(FAIL, fail);
    const out = join(scratch, `failing-${n++}`);
    const args = ["bench", "prepare", bench, "--condition", "baseline", "--replica", "1"];
    const r = spl([...args, "--out", out, "--repo", BUNDLE, "--container", "img"]);
    rmSync(FAIL);
    const calls = log().split("\n");
    const net = calls.find((c) => c.startsWith("network create "))?.split(" ")[2];
    expect(net).toMatch(/-setup-net$/);
    expect(calls.some((c) => c.startsWith("run ") && c.includes("-setup "))).toBe(true);
    return { ...r, calls, net, folder: out };
  };

  it(
    "fails when the setup's network cannot be removed",
    () => {
      const r = failing("^network rm .*-setup-net$");
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(/cannot remove the network .*-setup-net/);
      expect(r.calls).toContain(`network rm ${r.net}`);
      expect(existsSync(r.folder)).toBe(false);
    },
    LONG,
  );

  it(
    "removes the setup's network when its container cannot be removed",
    () => {
      const r = failing("^rm --force .*-setup$");
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(/cannot remove the container .*-setup/);
      expect(r.calls).toContain(`network rm ${r.net}`);
      expect(existsSync(r.folder)).toBe(false);
    },
    LONG,
  );
});
