// Strict acceptance test for S-046 AC1 (ADR 0008), written by the clean-context reviewer of pull
// request #179, round 4. It asserts only what AC1 already requires: the isolating step is the only
// step that runs any code of the head.
//
// GitHub stops a step at its timeout (the install step has 4 minutes) or when a new run of the same
// pull request cancels this one, and still runs actions/checkout's post step, which runs
// `git submodule foreach --recursive` in head/ whenever head/.git/config exists. The head commits a
// gitlink at node_modules/x and, under another name, a git folder whose core.fsmonitor is its
// program; the registry tarball of x (anyone can publish one) holds only a `.git` file pointing at
// that folder. npm ci unpacks x and is stopped while another download is still running, before
// the isolating step (which removes head/.git/config) starts. The test runs the install step's own
// script, kills it as the runner would once x is unpacked, replays the post step's first command,
// and requires that the head's program never ran.
// The internet is a proxy in this process that answers CONNECT itself with a test certificate and
// serves local files: no request leaves the machine.
import { spawn, spawnSync } from "node:child_process";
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
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { TLSSocket } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");

const dirs: string[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(() => {
  for (const s of sockets.splice(0)) s.destroy();
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Step {
  uses?: string;
  run?: string;
  "working-directory"?: string;
}

function installStep(): string {
  const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  const jobs = Object.values(ci.jobs).filter((j) =>
    j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact@")),
  );
  expect(jobs).toHaveLength(1);
  const steps = (jobs[0] as { steps: Step[] }).steps.filter(
    (s) =>
      /(^|\/)head\/?$/.test((s["working-directory"] ?? "").trim()) &&
      /\bnpm\s+ci\b/.test(s.run ?? ""),
  );
  expect(steps).toHaveLength(1);
  return (steps[0] as Step).run ?? "";
}

function sh(cwd: string, cmd: string, ...args: string[]) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  expect(r.status, `${cmd} ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

function write(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A gzipped tarball of `files`, all below the folder `top`. */
function tarball(work: string, top: string, files: Record<string, string>): Buffer {
  const src = mkdtempSync(join(work, "src-"));
  for (const [path, text] of Object.entries(files)) write(join(src, top, path), text);
  sh(src, "tar", "-czf", "out.tgz", top);
  return readFileSync(join(src, "out.tgz"));
}

function certificates(work: string) {
  const d = join(work, "tls");
  mkdirSync(d);
  const subj = ["-subj", "/CN=s046 test"];
  sh(
    d,
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "2",
    ...subj,
  );
  sh(
    d,
    "openssl",
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.csr",
    ...subj,
  );
  write(
    join(d, "ext.cnf"),
    "subjectAltName=DNS:codeload.github.com,DNS:registry.npmjs.org\nextendedKeyUsage=serverAuth\n",
  );
  sh(
    d,
    "openssl",
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "leaf.pem",
    "-days",
    "2",
    "-extfile",
    "ext.cnf",
  );
  return {
    ca: join(d, "ca.pem"),
    key: readFileSync(join(d, "leaf.key"), "utf8"),
    cert: readFileSync(join(d, "leaf.pem"), "utf8"),
  };
}

/** An HTTPS proxy that serves `files` ("host/path" -> body) itself and nothing else. */
async function proxy(key: string, cert: string, files: Map<string, Buffer>): Promise<number> {
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk) => {
      const host = /^CONNECT ([^:\s]+):\d+ /.exec(chunk.toString("latin1"))?.[1];
      if (host !== "registry.npmjs.org") {
        return void socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      }
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n", () => {
        const tls = new TLSSocket(socket, { isServer: true, key, cert });
        let request = "";
        tls.on("error", () => socket.destroy());
        tls.on("data", (d: Buffer) => {
          request += d.toString("latin1");
          if (!request.includes("\r\n\r\n")) return;
          const path = request.split(" ")[1] ?? "";
          const body = files.get(`${host}${path}`);
          if (path.endsWith("/stall.tgz")) return; // a download that never ends
          const type = path.endsWith(".tgz") ? "application/octet-stream" : "application/json";
          tls.end(
            body
              ? Buffer.concat([
                  Buffer.from(
                    `HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`,
                  ),
                  body,
                ])
              : "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
          );
        });
      });
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as { port: number }).port;
}

const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, ...GIT_ENV },
  });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

/** actions/checkout's post step in head/: nothing without .git/config, else its git commands. */
function checkoutPostStep(head: string) {
  if (!existsSync(join(head, ".git", "config"))) return;
  const env = { PATH: process.env.PATH ?? "", HOME: head, ...GIT_ENV };
  const opts = { cwd: head, encoding: "utf8" as const, env, timeout: 30_000 };
  spawnSync("git", ["config", "--local", "--name-only", "--get-regexp", "core\\.sshCommand"], opts);
  spawnSync(
    "git",
    [
      "submodule",
      "foreach",
      "--recursive",
      `sh -c "git config --local --name-only --get-regexp 'core\\.sshCommand' && git config --local --unset-all 'core.sshCommand' || :"`,
    ],
    opts,
  );
}

describe("S-046 AC1 (strict): checkout's post step runs nothing the head left when the install step is stopped", () => {
  it("leaves the post step no repository of the head after npm ci is stopped", async () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), "spl-s046i-")));
    dirs.push(work);
    const ws = join(work, "repo", "repo");
    const head = join(ws, "head");
    const marker = join(work, "post-step-ran");
    const x = tarball(work, "package", {
      "package.json": '{"name":"x","version":"1.0.0"}',
      ".git": "gitdir: ../../evil\n",
    });
    const sri = (b: Buffer) => `sha512-${createHash("sha512").update(b).digest("base64")}`;
    const reg = "https://registry.npmjs.org";
    const deps = { x: "1.0.0", y: "1.0.0" };
    const lockfile = {
      name: "h",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "h", version: "1.0.0", dependencies: deps },
        "node_modules/x": {
          version: "1.0.0",
          resolved: `${reg}/x/-/x-1.0.0.tgz`,
          integrity: sri(x),
        },
        "node_modules/y": {
          version: "1.0.0",
          resolved: `${reg}/y/-/stall.tgz`,
          integrity: sri(Buffer.from("y")),
        },
      },
    };
    write(
      join(head, "package.json"),
      JSON.stringify({ name: "h", version: "1.0.0", dependencies: deps }),
    );
    write(join(head, "package-lock.json"), JSON.stringify(lockfile));
    write(join(head, ".gitmodules"), '[submodule "x"]\n\tpath = node_modules/x\n\turl = ./x\n');
    // A git folder under a name the head may commit, whose fsmonitor is the head's program.
    write(join(head, "evil", "HEAD"), "ref: refs/heads/main\n");
    write(join(head, "evil", "objects", "keep"), "");
    write(join(head, "evil", "refs", "heads", "keep"), "");
    write(join(head, "evil", "hook.sh"), `#!/bin/sh\necho ran > ${marker}\nexit 1\n`);
    chmodSync(join(head, "evil", "hook.sh"), 0o755);
    write(
      join(head, "evil", "config"),
      "[core]\n\tbare = false\n\tfsmonitor = ../../evil/hook.sh\n",
    );
    git(head, "init", "-q", ".");
    git(head, "add", "-A");
    git(head, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},node_modules/x`);
    git(head, "commit", "-qm", "head");
    const files = new Map<string, Buffer>([["registry.npmjs.org/x/-/x-1.0.0.tgz", x]]);
    const tls = certificates(work);
    const port = await proxy(tls.key, tls.cert, files);
    const step = spawn("bash", ["-e", "-c", installStep()], {
      cwd: head,
      stdio: "ignore",
      detached: true,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: join(work, "home"),
        GITHUB_WORKSPACE: ws,
        SPL_RUNNER_BASE: ROOT,
        npm_config_cache: join(work, "cache"),
        HTTPS_PROXY: `http://127.0.0.1:${port}`,
        NODE_EXTRA_CA_CERTS: tls.ca,
        ...GIT_ENV,
      },
    });
    const ended = new Promise((r) => step.once("close", r));
    const unpacked = join(head, "node_modules", "x", ".git");
    for (let i = 0; i < 300 && !existsSync(unpacked); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(unpacked)).toBe(true); // npm unpacked x
    // The runner stops the step: its timeout, or a new run that cancels this one.
    if (step.pid !== undefined && step.pid > 1) process.kill(-step.pid, "SIGKILL");
    await ended;
    rmSync(marker, { force: true });
    checkoutPostStep(head);
    expect(existsSync(marker)).toBe(false);
  }, 60_000);
});
